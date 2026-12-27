//! Host imports execute only from the owning component's ordinary/delegated task.
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
};

use crate::{
    descriptor::{Contribution, Descriptor},
    http,
    presentation::{WEB_TARGET, stored_views, view_icon},
    session::{AccessMode, Owner, Ready, ResourceKind as Kind, Resources, RestoreKey, Sessions},
    wire::{self, Call, Handle, Request, WebSettings},
};
wit_bindgen::generate!({path:"../../wit",world:"runtime-provider-task-plugin", with: {"rintawa:engine/host@0.0.2": rintawa_guest_sdk::host, "rintawa:engine/runtime-context@0.0.2": rintawa_guest_sdk::runtime_context, "rintawa:engine/transport@0.0.2": rintawa_guest_sdk::transport, "rintawa:engine/world-registration@0.0.2": rintawa_guest_sdk::world_registration}, generate_all});
use exports::rintawa::engine::target_provider::{ComponentDescriptor, Error as TargetError};
use rintawa::engine::{
    artifact_store, asset_store, composition, credentials, execution_targets, network, preferences,
    registration, runtime_policy, runtime_tasks, scoped_composition, secret_administration,
    secret_prompt, user_resources, websocket, world_sessions,
};
use rintawa_guest_sdk::{host, runtime_context, transport};
const TARGET: &str = WEB_TARGET;
const BUFFER_BYTES: usize = 4 * 1024 * 1024;
const HOST_SHELL_CONTRACT: &str = "rintawa.host.shell";
const CONTRIBUTION_RETRY_MS: u64 = 1_000;
struct Bound {
    owner: Owner,
    id: String,
    shell: bool,
    selected: Vec<bool>,
    publications: Vec<Publication>,
}
#[derive(Default)]
struct Publication {
    queryable: Option<u64>,
    reply: Option<u64>,
    retry_at: u64,
    failure: Option<String>,
    consecutive_failures: u32,
}

impl Publication {
    fn failed(&mut self, contribution: &Contribution, time: u64, error: transport::Error) {
        let error: Failure = error.into();
        let same = self.failure.as_deref() == Some(&error.code);
        self.consecutive_failures = if same {
            self.consecutive_failures.saturating_add(1)
        } else {
            1
        };
        if !same || (error.code == "unavailable" && self.consecutive_failures == 3) {
            let level = if error.code == "unavailable" && self.consecutive_failures < 3 {
                host::LogLevel::Debug
            } else {
                host::LogLevel::Warn
            };
            host::log(
                level,
                &format!(
                    "Cannot publish web contribution {}: {}",
                    contribution.point, error.code
                ),
            );
        }
        self.failure = Some(error.code);
        self.retry_at = time.saturating_add(CONTRIBUTION_RETRY_MS);
    }

    // Admit or handle one request per declaration per tick, within the owner's task.
    fn tick(&mut self, contribution: &Contribution, time: u64) {
        if time < self.retry_at {
            return;
        }
        let Some(queryable) = self.queryable else {
            match transport::declare_polled(&contribution.point) {
                Ok(handle) => self.queryable = Some(handle),
                Err(error) => self.failed(contribution, time, error),
            }
            return;
        };

        if self.reply.is_none() {
            match transport::next_query(queryable) {
                Ok(query) => {
                    self.failure = None;
                    self.consecutive_failures = 0;
                    self.reply = query.map(|query| query.handle);
                }
                Err(error) => {
                    match error {
                        transport::Error::InvalidHandle => self.queryable = None,
                        // Unavailable also reports lock contention. Confirm it
                        // persists before closing and retrying registration.
                        transport::Error::Unavailable
                            if self.failure.as_deref() == Some("unavailable") =>
                        {
                            if matches!(
                                transport::close_queryable(queryable),
                                Ok(()) | Err(transport::Error::InvalidHandle)
                            ) {
                                self.queryable = None;
                            }
                        }
                        _ => {}
                    }
                    self.failed(contribution, time, error);
                    return;
                }
            }
        }

        if let Some(handle) = self.reply {
            match transport::reply_query(handle, Some(contribution.payload.as_bytes())) {
                // Retry admission if the native transport is busy. Core expires
                // checked-out requests and owns all cleanup on activation stop.
                Err(transport::Error::Unavailable | transport::Error::LimitExceeded) => {}
                _ => self.reply = None,
            }
        }
    }
}
struct Bundle {
    descriptor: Descriptor,
    entry: String,
    directory: String,
    source: execution_targets::RetainedArtifact,
    icon: Option<Value>,
    task: Option<u64>,
    bound: Option<Bound>,
    cursor: usize,
}
struct StaticBody {
    bundle: u64,
    reader: execution_targets::ArtifactReader,
}
#[derive(Default)]
struct Socket {
    body: Option<StaticBody>,
    input: Vec<u8>,
    output: Vec<u8>,
    sent: usize,
    websocket: Option<u64>,
    messages: VecDeque<websocket::Message>,
    pending_bytes: usize,
    close_sent: bool,
    authenticated: bool,
    closing: bool,
    accepted: u64,
}
impl Socket {
    fn release(self, id: u64) {
        if let Some(handle) = self.websocket {
            let _ = websocket::close(handle);
        } else {
            let _ = network::close(id);
        }
    }
    fn buffered(&self) -> usize {
        self.output.len() - self.sent + self.pending_bytes
    }
    fn reply(&mut self, value: Value) {
        let mut text = value.to_string();
        if text.len() > wire::MAX_RESPONSE_BYTES {
            text = wire::failure(
                value["id"].as_str().unwrap_or("?"),
                value["channel"].as_str().unwrap_or("?"),
                "limit-exceeded",
                true,
            )
            .to_string();
        }
        self.pending_bytes += text.len();
        self.messages.push_back(websocket::Message::Text(text));
    }
    fn flush_messages(&mut self, handle: u64) -> bool {
        for _ in 0..8 {
            let Some(message) = self.messages.front() else {
                if self.closing && !self.close_sent {
                    match websocket::send(handle, &websocket::Message::Close(None)) {
                        Ok(()) => self.close_sent = true,
                        Err(websocket::Error::WouldBlock) => {}
                        Err(_) => return false,
                    }
                }
                return true;
            };
            match websocket::send(handle, message) {
                Ok(()) => {
                    if let websocket::Message::Text(text) = message {
                        self.pending_bytes -= text.len()
                    }
                    self.messages.pop_front();
                }
                Err(websocket::Error::WouldBlock) => return true,
                Err(_) => return false,
            }
        }
        true
    }
}
const WEB_SETTINGS_KEY: &str = "rintawa.web.settings.v1";

struct WebSettingsChange {
    request: Request,
    connection: u64,
    settings: WebSettings,
}

struct PromptLink {
    handle: u64,
    channel: String,
    shell: String,
    connection: u64,
}
#[derive(Default)]
struct State {
    prompts: HashMap<String, PromptLink>,
    bundles: HashMap<u64, Bundle>,
    next: u64,
    listener: Option<network::Listener>,
    access: AccessMode,
    configured_port: u16,
    auto_port_if_busy: bool,
    web_change: Option<WebSettingsChange>,
    root_task: Option<u64>,
    sockets: HashMap<u64, Socket>,
    sessions: Sessions,
    retired: HashMap<Owner, Resources>,
    desktop: http::DesktopColors,
    launched: Option<Owner>,
    cursor: usize,
}
thread_local! { static STATE:RefCell<State>=RefCell::new(State::default()); }
struct Runtime;
fn fresh() -> Result<String, &'static str> {
    host::random_bytes(32)
        .map(|v| URL_SAFE_NO_PAD.encode(v))
        .map_err(|_| "unavailable")
}
fn now() -> Result<u64, &'static str> {
    host::monotonic_millis().map_err(|_| "unavailable")
}
fn owner_context() -> Result<Owner, &'static str> {
    let current = runtime_context::current().map_err(|_| "access-not-active")?;
    Ok(Owner {
        key: RestoreKey {
            world_id: current.world_id,
            instance_id: current.principal.instance_id,
            component_id: current.principal.component_id,
        },
        activation: current.principal.activation,
    })
}
fn matches_owner(owner: &Owner, provider: &runtime_context::Principal) -> bool {
    provider.instance_id == owner.key.instance_id
        && provider.component_id == owner.key.component_id
        && provider.activation == owner.activation
}
fn selected_provider(owner: &Owner, id: &str, version: u32) -> bool {
    runtime_context::selected_providers(id, version).is_ok_and(|providers| {
        providers
            .iter()
            .any(|provider| matches_owner(owner, provider))
    })
}
fn selected_shell(owner: &Owner) -> bool {
    owner.key.world_id.is_none()
        && runtime_context::selected_providers(HOST_SHELL_CONTRACT, 1)
            .is_ok_and(|providers| matches!(providers.as_slice(), [provider] if matches_owner(owner, provider)))
}
fn principal_json(principal: &runtime_context::Principal) -> Value {
    json!({
        "instanceId": principal.instance_id,
        "componentId": principal.component_id,
        "activation": Handle(principal.activation),
    })
}
fn read_web_settings() -> WebSettings {
    if let Some(value) = preferences::get(WEB_SETTINGS_KEY).expect("read Web Runtime settings") {
        return serde_json::from_str(&value).expect("invalid Web Runtime settings");
    }
    let port = preferences::get(crate::WEB_PORT_KEY).expect("read Web Runtime port preference");
    let access =
        preferences::get("rintawa.web.access.v1").expect("read Web Runtime access preference");
    WebSettings {
        port: crate::web_port(port.as_deref()).expect("invalid Web Runtime port preference"),
        private_url: AccessMode::parse(access.as_deref())
            .expect("invalid Web Runtime access preference")
            == AccessMode::Private,
        auto_port_if_busy: true,
    }
}

fn bind_web_listener(settings: WebSettings) -> Result<network::Listener, network::Error> {
    match network::listen_loopback(settings.port) {
        Err(network::Error::Unavailable) if settings.auto_port_if_busy && settings.port != 0 => {
            network::listen_loopback(0)
        }
        result => result,
    }
}
impl exports::rintawa::engine::guest::Guest for Runtime {
    fn register() {}
    fn start() {
        execution_targets::register_target(TARGET).expect("publish web target");
        let settings = read_web_settings();
        let listener = bind_web_listener(settings).unwrap_or_else(|error| {
            host::log(host::LogLevel::Error, &format!("Cannot listen on 127.0.0.1:{}: {error:?}. Check port availability or configure another Web Runtime port.", settings.port));
            panic!("Web Runtime listener unavailable");
        });
        host::log(
            host::LogLevel::Info,
            &format!(
                "Rintawa Web UI listening on http://127.0.0.1:{}/",
                listener.port
            ),
        );
        let task =
            runtime_tasks::spawn_transport_pump(10).expect("web runtime needs background-task");
        STATE.with_borrow_mut(|state| {
            state.listener = Some(listener);
            state.access = if settings.private_url {
                AccessMode::Private
            } else {
                AccessMode::Local
            };
            state.configured_port = settings.port;
            state.auto_port_if_busy = settings.auto_port_if_busy;
            state.root_task = Some(task);
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|state| {
            state.listener = None;
            state.root_task = None;
            state.web_change = None;
            state.sockets.clear();
            state.sessions = Sessions::default();
            state.retired.clear();
            state.launched = None;
            for bundle in state.bundles.values_mut() {
                bundle.task = None;
                bundle.bound = None;
            }
        });
    }
}
impl exports::rintawa::engine::target_provider::Guest for Runtime {
    fn load_component(
        target: String,
        component: ComponentDescriptor,
        source: &execution_targets::ArtifactSource,
    ) -> Result<u64, TargetError> {
        if target != TARGET || component.target != TARGET {
            return Err(TargetError::InvalidDescriptor);
        }
        let path = source
            .resolve_component_entry(
                component
                    .entry
                    .as_deref()
                    .ok_or(TargetError::InvalidDescriptor)?,
            )
            .map_err(|_| TargetError::InvalidDescriptor)?;
        let bytes = source.read(&path).map_err(|_| TargetError::Unavailable)?;
        let mut descriptor =
            Descriptor::parse(&bytes).map_err(|_| TargetError::InvalidDescriptor)?;
        match source.read(&format!("{path}.offers.toml")) {
            Ok(data) if descriptor.load_offers(&data).is_ok() => {}
            Err(execution_targets::ArtifactError::NotFound) => {}
            _ => host::log(
                host::LogLevel::Warn,
                "Cannot load optional web view catalog",
            ),
        }
        // Optional bounded inert package presentation. A missing or invalid icon never
        // prevents activation, and a bundle cannot name a foreign artifact.
        let icon = view_icon(&descriptor, |name, limit| {
            let bytes = source.read(name).ok()?;
            (bytes.len() <= limit as usize).then_some(bytes)
        });
        let entry = source
            .resolve_relative(&path, &descriptor.entry)
            .map_err(|_| TargetError::InvalidDescriptor)?;
        if !entry.ends_with(".html") {
            return Err(TargetError::InvalidDescriptor);
        }
        let directory = entry
            .rsplit_once('/')
            .map(|(dir, _)| format!("{dir}/"))
            .unwrap_or_default();
        let local_entry = entry.strip_prefix(&directory).unwrap().to_owned();
        // Verify that the entry exists, without enumerating or inflating the bundle.
        let source = source.retain().map_err(|_| TargetError::Unavailable)?;
        drop(
            source
                .open(&entry)
                .map_err(|_| TargetError::InvalidDescriptor)?,
        );
        STATE.with_borrow_mut(|state| {
            state.next = state.next.checked_add(1).ok_or(TargetError::Unavailable)?;
            let handle = state.next;
            state.bundles.insert(
                handle,
                Bundle {
                    descriptor,
                    entry: local_entry,
                    directory,
                    source,
                    icon,
                    task: None,
                    bound: None,
                    cursor: 0,
                },
            );
            Ok(handle)
        })
    }
    fn register_component(handle: u64) -> Result<(), TargetError> {
        STATE.with_borrow(|state| {
            let bundle = state
                .bundles
                .get(&handle)
                .ok_or(TargetError::UnknownComponent)?;
            for contract in &bundle.descriptor.provides {
                registration::define_contract(
                    &contract.id,
                    contract.version,
                    registration::ResolutionPolicy::Single,
                )
                .map_err(|_| TargetError::Rejected)?;
                registration::provide_contract(&contract.id, contract.version, &[])
                    .map_err(|_| TargetError::Rejected)?;
            }
            if bundle.descriptor.host_shell {
                registration::provide_contract(HOST_SHELL_CONTRACT, 1, &[])
                    .map_err(|_| TargetError::Rejected)?;
            }
            Ok(())
        })
    }
    fn start_component(handle: u64) -> Result<(), TargetError> {
        let task = runtime_tasks::spawn_transport_pump(10).map_err(|_| TargetError::Rejected)?;
        STATE.with_borrow_mut(|state| {
            let bundle = state
                .bundles
                .get_mut(&handle)
                .ok_or(TargetError::UnknownComponent)?;
            bundle.task = Some(task);
            bundle.bound = None;
            Ok(())
        })
    }
    fn stop_component(handle: u64) -> Result<(), TargetError> {
        STATE.with_borrow_mut(|state| state.stop_bundle(handle))
    }
    fn drop_component(handle: u64) -> Result<(), TargetError> {
        STATE.with_borrow_mut(|state| {
            state.stop_bundle(handle)?;
            state.bundles.remove(&handle);
            Ok(())
        })
    }
}
impl exports::rintawa::engine::task_handler::Guest for Runtime {
    fn on_task(task: u64) {
        let Ok(time) = now() else {
            return;
        };
        STATE.with_borrow_mut(|state| {
            if state.root_task == Some(task) {
                state.tick(time);
                return;
            }
            let Some(handle) = state
                .bundles
                .iter()
                .find(|(_, b)| b.task == Some(task))
                .map(|(id, _)| *id)
            else {
                return;
            };
            let Ok(owner) = owner_context() else {
                return;
            };
            let bundle = state.bundles.get_mut(&handle).unwrap();
            if bundle.descriptor.world_only && owner.key.world_id.is_none() {
                let _ = runtime_tasks::cancel(task);
                bundle.task = None;
                return;
            }
            let is_shell = bundle.descriptor.host_shell && selected_shell(&owner);
            if bundle
                .bound
                .as_ref()
                .is_none_or(|bound| bound.owner != owner)
            {
                let Ok(id) = fresh() else {
                    return;
                };
                bundle.bound = Some(Bound {
                    owner: owner.clone(),
                    id,
                    shell: is_shell,
                    selected: Vec::with_capacity(bundle.descriptor.provides.len()),
                    publications: bundle
                        .descriptor
                        .contributions
                        .iter()
                        .map(|_| Publication::default())
                        .collect(),
                });
            }
            let bound = bundle.bound.as_mut().unwrap();
            bound.shell = is_shell;
            bound.selected.clear();
            bound.selected.extend(
                bundle
                    .descriptor
                    .provides
                    .iter()
                    .map(|contract| selected_provider(&owner, &contract.id, contract.version)),
            );
            for (publication, contribution) in bound
                .publications
                .iter_mut()
                .zip(&bundle.descriptor.contributions)
            {
                publication.tick(contribution, time);
            }
            state.reconcile_prompts();
            state.cleanup(&owner);
            let mut channels: Vec<_> = state
                .sessions
                .channels
                .iter()
                .filter(|(_, channel)| channel.owner == owner)
                .map(|(id, _)| id.clone())
                .collect();
            channels.sort();
            if !channels.is_empty() {
                let bundle = state.bundles.get_mut(&handle).unwrap();
                let start = bundle.cursor % channels.len();
                bundle.cursor = bundle.cursor.wrapping_add(8);
                channels.rotate_left(start);
            }
            for channel in channels.into_iter().take(8) {
                let Ok(time) = now() else {
                    return;
                };
                let Some(request) = state.sessions.take(&channel, &owner, time) else {
                    continue;
                };
                let connection = state.sessions.channels[&channel].connection;
                if let Call::SetWebSettings(settings) = request.call {
                    if is_shell && state.web_change.is_none() {
                        // Listener handles and preferences belong to the runtime, not the delegated shell task.
                        state.web_change = Some(WebSettingsChange {
                            request,
                            connection,
                            settings,
                        });
                    } else {
                        let code = if is_shell {
                            "limit-exceeded"
                        } else {
                            "channel-closed"
                        };
                        state.sessions.complete(&channel, &request.id);
                        state.send(
                            connection,
                            wire::failure(&request.id, &channel, code, false),
                        );
                    }
                    continue;
                }

                let mut resources = std::mem::take(
                    &mut state.sessions.channels.get_mut(&channel).unwrap().resources,
                );
                resources.expire_incoming(time);
                let result = if request.call.shell_only() && !is_shell {
                    Err(Failure::reject("channel-closed"))
                } else {
                    state.dispatch(&request, &owner, time, &mut resources)
                };
                if let Some(channel) = state.sessions.channels.get_mut(&channel) {
                    channel.resources = resources;
                } else {
                    state.retire(owner.clone(), resources);
                }
                state.sessions.complete(&channel, &request.id);
                let reply = match result {
                    Ok(value) => wire::success(&request.id, &request.channel, value),
                    Err(error) => {
                        wire::failure(&request.id, &request.channel, &error.code, error.invoked)
                    }
                };
                state.send(connection, reply);
            }
        });
    }
}
struct Failure {
    code: String,
    invoked: bool,
}
impl Failure {
    fn reject(code: &str) -> Self {
        Self {
            code: code.into(),
            invoked: false,
        }
    }
}
// Wire codes are public WIT cases, never a binding generator's Debug output.
macro_rules! host_errors {
    ($kind:path, { $($variant:ident => $code:literal),+ $(,)? }) => {
        impl From<$kind> for Failure {
            fn from(error: $kind) -> Self {
                use $kind as Error;
                Self { code: match error { $(Error::$variant => $code),+ }.into(), invoked: true }
            }
        }
    };
}
host_errors!(secret_administration::Error, {Denied=>"permission-denied",Unavailable=>"unavailable",InvalidRequest=>"invalid-request",NotFound=>"not-found",Busy=>"busy",MessageTooLarge=>"message-too-large"});
host_errors!(transport::Error, {
    AccessNotActive => "access-not-active", InvalidName => "invalid-name",
    Duplicate => "duplicate", LimitExceeded => "limit-exceeded", Unavailable => "unavailable",
    UnknownSubscription => "unknown-subscription", InvalidHandle => "invalid-handle", NotSelected => "not-selected",
});
host_errors!(composition::Error, {
    AccessNotActive => "access-not-active", PermissionDenied => "permission-denied",
    InvalidDigest => "invalid-digest", NotFound => "not-found", UnsupportedContent => "unsupported-content",
    Rejected => "rejected", Unavailable => "unavailable",
});
host_errors!(asset_store::Error, {
    AccessNotActive => "access-not-active", PermissionDenied => "permission-denied",
    MessageTooLarge => "message-too-large", InvalidAsset => "invalid-asset",
    Rejected => "rejected", Unavailable => "unavailable",
});
host_errors!(user_resources::Error, {
    AccessNotActive => "access-not-active", PermissionDenied => "permission-denied",
    InvalidResource => "invalid-resource", NotFound => "not-found", QueueFull => "queue-full",
    MessageTooLarge => "message-too-large", Rejected => "rejected", Unavailable => "unavailable",
});
host_errors!(world_sessions::Error, {
    AccessNotActive => "access-not-active", PermissionDenied => "permission-denied",
    InvalidWorldId => "invalid-world-id", NotFound => "not-found", QueueFull => "queue-full",
    LimitExceeded => "limit-exceeded", MessageTooLarge => "message-too-large",
    Rejected => "rejected", Unavailable => "unavailable",
});
host_errors!(runtime_context::Error, {
    AccessNotActive => "access-not-active", Unavailable => "unavailable", Rejected => "rejected",
});
host_errors!(runtime_policy::Error, {
    AccessNotActive => "access-not-active", PermissionDenied => "permission-denied",
    InvalidPermission => "invalid-permission", NotFound => "not-found",
    MessageTooLarge => "message-too-large", Rejected => "rejected", Unavailable => "unavailable",
});
host_errors!(preferences::Error, {
    AccessNotActive => "access-not-active", InvalidPreference => "invalid-preference",
    MessageTooLarge => "message-too-large", QuotaExceeded => "quota-exceeded",
    Unavailable => "unavailable", Rejected => "rejected",
});
fn host_result<T, E: Into<Failure>>(value: Result<T, E>) -> Result<T, Failure> {
    value.map_err(Into::into)
}
// Transport begin errors dispatch nothing (engine.wit). Only these errors
// can certify that a query request has not started.
fn query_admission(value: Result<u64, transport::Error>) -> Result<u64, Failure> {
    value.map_err(|error| {
        let mut failure: Failure = error.into();
        failure.invoked = false;
        failure
    })
}
fn require(resources: &Resources, kind: Kind, handle: Handle) -> Result<u64, Failure> {
    if resources.owns(kind, handle.0) {
        Ok(handle.0)
    } else {
        Err(Failure::reject(match kind {
            Kind::Query | Kind::Queryable | Kind::Incoming => "invalid-handle",
            Kind::Subscription => "unknown-subscription",
            Kind::Upload => "invalid-resource",
            Kind::Reader | Kind::AssetUpload => "invalid-asset",
            Kind::Package => "not-found",
            Kind::SecretOperation | Kind::SecretPrompt | Kind::Credentials | Kind::WorldCommand => {
                "invalid-handle"
            }
        }))
    }
}
fn package_handle(resources: &mut Resources, handle: Handle, time: u64) -> Result<u64, Failure> {
    let id = require(resources, Kind::Package, handle)?;
    resources.package(id, time);
    Ok(id)
}
fn wire_asset(asset: asset_store::AssetRef) -> Value {
    json!({"digest":asset.digest,"size":Handle(asset.size),"mediaType":asset.media_type})
}
fn asset(value: wire::AssetRef) -> asset_store::AssetRef {
    asset_store::AssetRef {
        digest: value.digest,
        size: value.size.0,
        media_type: value.media_type,
    }
}
fn summary(value: world_sessions::Summary) -> Value {
    json!({"worldId":value.world_id,"title":value.title,"description":value.description,"cover":value.cover.map(wire_asset),"active":value.active,"pendingActive":value.pending_active,"lastError":value.last_error})
}
impl State {
    fn stop_bundle(&mut self, handle: u64) -> Result<(), TargetError> {
        let bundle = self
            .bundles
            .get_mut(&handle)
            .ok_or(TargetError::UnknownComponent)?;
        // Core's target stop revokes the dependent activation and closes its
        // polled declarations and queued requests. The stop callback itself
        // has no admitted transport context for the dependent.
        let owner = bundle.bound.take().map(|b| b.owner);
        bundle.task = None;
        for socket in self.sockets.values_mut() {
            if socket
                .body
                .as_ref()
                .is_some_and(|body| body.bundle == handle)
            {
                socket.body = None;
                socket.output.clear();
                socket.sent = 0;
                socket.closing = true;
            }
        }
        if let Some(owner) = owner {
            if self.launched.as_ref() == Some(&owner) {
                let channels: Vec<_> = self.sessions.channels.keys().cloned().collect();
                for channel in channels {
                    if let Some((other, resources)) = self.sessions.close_channel(&channel)
                        && other != owner
                    {
                        self.retire(other, resources);
                    }
                }
                self.sessions = Sessions::default();
                self.launched = None;
                for socket in self.sockets.values_mut() {
                    socket.closing = true;
                }
            }
            let channels: Vec<_> = self
                .sessions
                .channels
                .iter()
                .filter(|(_, c)| c.owner == owner)
                .map(|(id, _)| id.clone())
                .collect();
            for channel in channels {
                self.sessions.close_channel(&channel);
            }
            self.retired.remove(&owner); // Core already revokes this activation's resources.
        }
        Ok(())
    }
    fn reconcile_prompts(&mut self) {
        let dead: Vec<_> = self
            .prompts
            .iter()
            .filter(|(_, link)| {
                !self.sessions.channels.contains_key(&link.channel)
                    || !self.sessions.channels.contains_key(&link.shell)
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in dead {
            self.dismiss_prompt(&id);
        }
    }
    fn dismiss_prompt(&mut self, id: &str) {
        if let Some(link) = self.prompts.remove(id) {
            self.send(
                link.connection,
                json!({"v":1,"type":"secret-prompt-closed","channel":link.shell,"reference":id}),
            );
            if let Some(channel) = self.sessions.channels.get_mut(&link.channel) {
                channel.resources.remove(Kind::SecretPrompt, link.handle);
                let owner = channel.owner.clone();
                let mut resources = Resources::default();
                resources.insert(Kind::SecretPrompt, link.handle, None);
                self.retire(owner, resources);
            }
        }
    }
    fn secret_call(
        &mut self,
        request: &Request,
        method: &str,
        args: &Value,
        resources: &mut Resources,
        connection: u64,
    ) -> Result<Value, Failure> {
        self.reconcile_prompts();
        let credential = method.starts_with("credentials.");
        let prompt = method.starts_with("secret-prompt.") || credential;
        let action = method.rsplit('.').next().unwrap_or("");
        if action == "dismiss" {
            let id = args
                .get("reference")
                .and_then(Value::as_str)
                .ok_or_else(|| Failure::reject("invalid-request"))?;
            if args.as_object().is_none_or(|a| a.len() != 1)
                || !self.prompts.get(id).is_some_and(|link| {
                    link.shell == request.channel && link.connection == connection
                })
            {
                return Err(Failure::reject("invalid-handle"));
            }
            self.dismiss_prompt(id);
            return Ok(Value::Null);
        }
        if action == "begin" {
            if prompt {
                if credential {
                    if args.get("credential").is_none() {
                        return Err(Failure::reject("invalid-request"));
                    }
                    let text = serde_json::to_string(args)
                        .map_err(|_| Failure::reject("invalid-request"))?;
                    let h = host_result(credentials::begin(&text))?;
                    resources.insert(Kind::Credentials, h, None);
                    return Ok(json!(Handle(h)));
                }
                let shell = self
                    .sessions
                    .channels
                    .iter()
                    .find(|(_, c)| c.connection == connection && c.shell)
                    .map(|(id, _)| id.clone())
                    .ok_or_else(|| Failure::reject("channel-closed"))?;
                let text =
                    serde_json::to_string(args).map_err(|_| Failure::reject("invalid-request"))?;
                let reference = fresh().map_err(Failure::reject)?;
                let h = host_result(secret_prompt::begin(&text))?;
                resources.insert(Kind::SecretPrompt, h, None);
                self.prompts.insert(
                    reference.clone(),
                    PromptLink {
                        handle: h,
                        channel: request.channel.clone(),
                        shell: shell.clone(),
                        connection,
                    },
                );
                self.send(
                    connection,
                    json!({"v":1,"type":"secret-prompt","channel":shell,"reference":reference}),
                );
                return Ok(json!({"reference":reference}));
            }
            let mut args = args.clone();
            if matches!(
                args.get("operation").and_then(Value::as_str),
                Some("inspect-prompt" | "bind-prompt")
            ) {
                let reference = args
                    .get("prompt")
                    .and_then(Value::as_str)
                    .ok_or_else(|| Failure::reject("invalid-request"))?;
                let link = self
                    .prompts
                    .get(reference)
                    .filter(|link| {
                        link.shell == request.channel
                            && link.connection == connection
                            && self.sessions.channels.contains_key(&link.channel)
                    })
                    .ok_or_else(|| Failure::reject("invalid-handle"))?;
                args["prompt"] = json!(link.handle.to_string());
            }
            let text =
                serde_json::to_string(&args).map_err(|_| Failure::reject("invalid-request"))?;
            let h = host_result(secret_administration::begin(&text))?;
            resources.insert(Kind::SecretOperation, h, None);
            return Ok(json!(Handle(h)));
        }
        let (h, reference) = if prompt && !credential {
            let id = args
                .get("reference")
                .and_then(Value::as_str)
                .ok_or_else(|| Failure::reject("invalid-request"))?;
            let link = self
                .prompts
                .get(id)
                .filter(|link| link.channel == request.channel && link.connection == connection)
                .ok_or_else(|| Failure::reject("invalid-handle"))?;
            (link.handle, Some(id.to_string()))
        } else {
            let h: Handle = serde_json::from_value(
                args.get("handle")
                    .cloned()
                    .ok_or_else(|| Failure::reject("invalid-request"))?,
            )
            .map_err(|_| Failure::reject("invalid-request"))?;
            (h.0, None)
        };
        if args.as_object().is_none_or(|a| a.len() != 1) {
            return Err(Failure::reject("invalid-request"));
        }
        let kind = if credential {
            Kind::Credentials
        } else if prompt {
            Kind::SecretPrompt
        } else {
            Kind::SecretOperation
        };
        require(resources, kind, Handle(h))?;
        match action {
            "status" => {
                let result = if credential {
                    host_result(credentials::status(h))?
                } else if prompt {
                    host_result(secret_prompt::status(h))?
                } else {
                    host_result(secret_administration::status(h))?
                };
                serde_json::from_str(&result).map_err(|_| Failure::reject("protocol-error"))
            }
            "cancel" => {
                if credential {
                    host_result(credentials::cancel(h))?
                } else if prompt {
                    host_result(secret_prompt::cancel(h))?
                } else {
                    host_result(secret_administration::cancel(h))?
                };
                Ok(Value::Null)
            }
            "release" => {
                if credential {
                    host_result(credentials::release(h))?
                } else if prompt {
                    host_result(secret_prompt::release(h))?
                } else {
                    host_result(secret_administration::release(h))?
                };
                resources.remove(kind, h);
                if let Some(id) = reference
                    && let Some(link) = self.prompts.remove(&id)
                {
                    self.send(link.connection,json!({"v":1,"type":"secret-prompt-closed","channel":link.shell,"reference":id}));
                }
                Ok(Value::Null)
            }
            _ => Err(Failure::reject("invalid-request")),
        }
    }
    fn retire(&mut self, owner: Owner, resources: Resources) {
        if !resources.0.is_empty() {
            self.retired.entry(owner).or_default().append(resources);
        }
    }
    fn cleanup(&mut self, owner: &Owner) {
        let Some(resources) = self.retired.remove(owner) else {
            return;
        };
        let mut entries: Vec<_> = resources.0.into_iter().collect();
        entries.sort_by_key(|((kind, _), _)| if *kind == Kind::Queryable { 0 } else { 1 });
        let mut remaining = Resources::default();
        for ((kind, handle), tracked) in entries {
            let result = match kind {
                Kind::SecretOperation => {
                    let _ = secret_administration::cancel(handle);
                    host_result(secret_administration::release(handle))
                }
                Kind::SecretPrompt => {
                    let _ = secret_prompt::cancel(handle);
                    host_result(secret_prompt::release(handle))
                }
                Kind::Credentials => {
                    let _ = credentials::cancel(handle);
                    host_result(credentials::release(handle))
                }
                Kind::Query => host_result(transport::close_query(handle)),
                Kind::Queryable => host_result(transport::close_queryable(handle)),
                Kind::Incoming => host_result(transport::reply_query(handle, None)),
                Kind::Subscription => host_result(transport::unsubscribe(handle)),
                Kind::Upload => host_result(user_resources::cancel_upload(handle)),
                Kind::Reader => host_result(asset_store::close_asset(handle)),
                Kind::AssetUpload => host_result(asset_store::cancel_upload(handle)),
                Kind::Package => host_result(world_sessions::close_package_transfer(handle)),
                Kind::WorldCommand => host_result(world_sessions::close_command(handle)),
            };
            if result.err().is_some_and(|error| {
                matches!(error.code.as_str(), "unavailable" | "limit-exceeded")
            }) {
                remaining.0.insert((kind, handle), tracked);
            }
        }
        self.retire(owner.clone(), remaining);
    }
    fn dispatch(
        &mut self,
        request: &Request,
        owner: &Owner,
        time: u64,
        resources: &mut Resources,
    ) -> Result<Value, Failure> {
        let connection = self
            .sessions
            .channels
            .get(&request.channel)
            .ok_or_else(|| Failure::reject("channel-closed"))?
            .connection;
        self.sessions
            .check(&request.channel, connection, time)
            .map_err(Failure::reject)?;
        let value=match &request.call {
            Call::BeginWorldCommand{world_id,owner,schema,payload}=>{
                let target=runtime_context::Principal {instance_id:owner.instance_id.clone(),component_id:owner.component_id.clone(),activation:owner.activation.0};
                let h=host_result(world_sessions::begin_command(world_id,&target,schema,payload))?;
                resources.insert(Kind::WorldCommand,h,None);json!(Handle(h))
            }
            Call::PollWorldCommand(handle)=>{
                let h=require(resources,Kind::WorldCommand,*handle)?;
                let status=match host_result(world_sessions::poll_command(h)){
                    Ok(status)=>status,
                    Err(error)=>{let _=world_sessions::close_command(h);resources.remove(Kind::WorldCommand,h);return Err(error)}
                };
                match status {
                    world_sessions::TicketStatus::Pending=>json!({"status":"pending"}),
                    world_sessions::TicketStatus::Committed=>{resources.remove(Kind::WorldCommand,h);json!({"status":"committed"})},
                    world_sessions::TicketStatus::Failed(reason)=>{resources.remove(Kind::WorldCommand,h);json!({"status":"failed","reason":reason})},
                }
            }
            Call::CloseWorldCommand(handle)=>{let h=require(resources,Kind::WorldCommand,*handle)?;host_result(world_sessions::close_command(h))?;resources.remove(Kind::WorldCommand,h);Value::Null}
            Call::Secret{method,args}=>self.secret_call(request,method,args,resources,connection)?,
            Call::BeginQuery {point,payload}=>{let h=query_admission(transport::begin_query(point,payload))?;resources.insert(Kind::Query,h,None);json!(Handle(h))}
            Call::BeginQueryTo {point,payload,expected} | Call::BeginQueryPeer {point,payload,expected}=>{
                let target=runtime_context::Principal {
                    instance_id:expected.instance_id.clone(),
                    component_id:expected.component_id.clone(),
                    activation:expected.activation.0,
                };
                let h=query_admission(if matches!(request.call, Call::BeginQueryPeer {..}) { transport::begin_query_peer(point,payload,&target) } else { transport::begin_query_to(point,payload,&target) })?;
                resources.insert(Kind::Query,h,None);
                json!(Handle(h))
            }
            Call::PollQuery(h)=> {
                let h=require(resources,Kind::Query,*h)?;
                let result=host_result(transport::poll_query(h));
                if !matches!(result,Ok(None)) {resources.remove(Kind::Query,h);}
                match result? {None=>Value::Null,Some(values)=>json!(values.iter().map(|b|wire::encode_bytes(b)).collect::<Vec<_>>())}
            }
            Call::PollQuerySourced(h)=> {
                let h=require(resources,Kind::Query,*h)?;
                let result=host_result(transport::poll_query_sourced(h));
                if !matches!(result,Ok(None)) {resources.remove(Kind::Query,h);}
                match result? {
                    None=>Value::Null,
                    Some(replies)=>json!(replies.iter().map(|reply| json!({
                        "provider": principal_json(&reply.provider),
                        "payload": wire::encode_bytes(&reply.payload),
                    })).collect::<Vec<_>>()),
                }
            }
            Call::CurrentContext=> {
                let current=host_result(runtime_context::current())?;
                json!({"scopeId":current.scope_id,"worldId":current.world_id,"principal":principal_json(&current.principal)})
            }
            Call::SelectedProviders{id,version}=>json!(host_result(runtime_context::selected_providers(id,*version))?.iter().map(principal_json).collect::<Vec<_>>()),
            Call::ResolveProvider{id,version,instance_id,component_id}=>json!(host_result(runtime_context::resolve_provider(id,*version,instance_id,component_id))?.as_ref().map(principal_json)),
            Call::CloseQuery(h)=>{let h=require(resources,Kind::Query,*h)?;host_result(transport::close_query(h))?;resources.remove(Kind::Query,h);Value::Null}
            Call::DeclarePolled(point)=>{let h=host_result(transport::declare_polled(point))?;resources.insert(Kind::Queryable,h,None);json!(Handle(h))}
            Call::NextQuery(queryable)=> {
                let queryable=require(resources,Kind::Queryable,*queryable)?;
                if let Some(query)=host_result(transport::next_query(queryable))? {
                    let observed=match now() {Ok(time)=>time,Err(_)=> {
                        let mut orphan=Resources::default();orphan.insert(Kind::Incoming,query.handle,Some(queryable));self.retire(owner.clone(),orphan);
                        return Err(Failure {code:"unavailable".into(),invoked:true});
                    }};
                    resources.incoming(query.handle,queryable,observed);
                    json!({"handle":Handle(query.handle),"caller":{"instanceId":query.caller.instance_id,"componentId":query.caller.component_id,"activation":Handle(query.caller.activation)},"payload":wire::encode_bytes(&query.payload)})
                }else {Value::Null}
            }
            Call::ReplyQuery {handle,payload}=> {
                let h=require(resources,Kind::Incoming,*handle)?;
                let result=host_result(transport::reply_query(h,payload.as_deref()));
                if result.is_ok() || result.as_ref().err().is_some_and(|e|e.code=="invalid-handle") {resources.remove(Kind::Incoming,h);}
                result?;Value::Null
            }
            Call::CloseQueryable(h)=>{let h=require(resources,Kind::Queryable,*h)?;host_result(transport::close_queryable(h))?;resources.remove(Kind::Queryable,h);Value::Null}
            Call::Publish {point,payload}=> {host_result(transport::publish(point,payload))?;Value::Null}
            Call::Subscribe(point)=> {let h=host_result(transport::subscribe(point))?;resources.insert(Kind::Subscription,h,None);json!(Handle(h))}
            Call::Poll(h)=>{let h=require(resources,Kind::Subscription,*h)?;json!(host_result(transport::poll(h))?.iter().map(|b|wire::encode_bytes(b)).collect::<Vec<_>>())}
            Call::Unsubscribe(h)=>{let h=require(resources,Kind::Subscription,*h)?;host_result(transport::unsubscribe(h))?;resources.remove(Kind::Subscription,h);Value::Null}
            Call::BeginUpload {media_type,name,expected_size}=> {let h=host_result(user_resources::begin_upload(media_type,name.as_deref(),*expected_size))?;resources.insert(Kind::Upload,h,None);json!(Handle(h))}
            Call::AppendUpload {handle,bytes}=>{let h=require(resources,Kind::Upload,*handle)?;host_result(user_resources::append_upload(h,bytes))?;Value::Null}
            Call::FinishUpload(h)=> {
                let h=require(resources,Kind::Upload,*h)?;let reference=host_result(user_resources::finish_upload(h))?;resources.remove(Kind::Upload,h);
                json!({"id":reference.id,"size":Handle(reference.size),"mediaType":reference.media_type,"name":reference.name})
            }
            Call::CancelUpload(h)=>{let h=require(resources,Kind::Upload,*h)?;host_result(user_resources::cancel_upload(h))?;resources.remove(Kind::Upload,h);Value::Null}
            Call::BeginAssetUpload{media_type,expected_size}=>{let h=host_result(asset_store::begin_upload(media_type,*expected_size))?;resources.insert(Kind::AssetUpload,h,None);json!(Handle(h))}
            Call::AppendAssetUpload{handle,bytes}=>{let h=require(resources,Kind::AssetUpload,*handle)?;host_result(asset_store::append_upload(h,bytes))?;Value::Null}
            Call::FinishAssetUpload(handle)=>{let h=require(resources,Kind::AssetUpload,*handle)?;let reference=host_result(asset_store::finish_upload(h))?;resources.remove(Kind::AssetUpload,h);json!({"digest":reference.digest,"size":reference.size.to_string(),"mediaType":reference.media_type})}
            Call::CancelAssetUpload(handle)=>{let h=require(resources,Kind::AssetUpload,*handle)?;host_result(asset_store::cancel_upload(h))?;resources.remove(Kind::AssetUpload,h);Value::Null}
            Call::OpenAsset(reference)=> {let h=host_result(asset_store::open_asset(&asset(reference.clone())))?;resources.insert(Kind::Reader,h,None);json!(Handle(h))}
            Call::ReadAsset {handle,maximum_bytes}=>{
                let h=require(resources,Kind::Reader,*handle)?;
                let mut bytes=Vec::with_capacity(*maximum_bytes as usize);
                while bytes.len()<*maximum_bytes as usize {
                    let remaining=(*maximum_bytes as usize-bytes.len()).min(64*1024);
                    let chunk=host_result(asset_store::read_asset(h,remaining as u32))?;
                    if chunk.is_empty(){break;}
                    bytes.extend_from_slice(&chunk);
                }
                json!(wire::encode_bytes(&bytes))
            }
            Call::CloseAsset(h)=>{let h=require(resources,Kind::Reader,*h)?;host_result(asset_store::close_asset(h))?;resources.remove(Kind::Reader,h);Value::Null}
            Call::BeginPackageUpload(size)=>{let h=host_result(world_sessions::begin_package_upload(*size))?;resources.package(h,time);json!(Handle(h))}
            Call::AppendPackageUpload {handle,offset,bytes}=>{let h=package_handle(resources,*handle,time)?;json!(Handle(host_result(world_sessions::append_package_upload(h,*offset,bytes))?))}
            Call::FinishPackageUpload(handle)=>{let h=package_handle(resources,*handle,time)?;host_result(world_sessions::finish_package_upload(h))?;Value::Null}
            Call::BeginExport(world)=>{let h=host_result(world_sessions::begin_world_export(world))?;resources.package(h,time);json!(Handle(h))}
            Call::PackageStatus(handle)=>{let h=package_handle(resources,*handle,time)?;match host_result(world_sessions::poll_package_transfer(h))? {
                world_sessions::TransferStatus::Uploading(written)=>json!({"status":"uploading","written":Handle(written)}),
                world_sessions::TransferStatus::Pending=>json!({"status":"pending"}),
                world_sessions::TransferStatus::Installed(digest)=>json!({"status":"installed","digest":digest}),
                world_sessions::TransferStatus::Download(size)=>json!({"status":"download","size":Handle(size)}),
                world_sessions::TransferStatus::Failed(reason)=>json!({"status":"failed","reason":reason}),
            }}
            Call::ReadPackage {handle,offset,maximum_bytes}=>{let h=package_handle(resources,*handle,time)?;json!(wire::encode_bytes(&host_result(world_sessions::read_package_transfer(h,*offset,*maximum_bytes))?))}
            Call::ClosePackage(handle)=>{let h=package_handle(resources,*handle,time)?;let result=host_result(world_sessions::close_package_transfer(h));if result.is_ok()||result.as_ref().err().is_some_and(|e|e.code=="not-found"){resources.remove(Kind::Package,h);}result?;Value::Null}
            Call::ListWorlds=>json!(host_result(world_sessions::list_worlds())?.into_iter().map(summary).collect::<Vec<_>>()),
            Call::CreateWorld=>summary(host_result(world_sessions::create())?),
            Call::BeginTemplateMetadata(digest) => {
                let source = match digest {
                    Some(digest) => world_sessions::TemplateMetadata::Review(digest.clone()),
                    None => world_sessions::TemplateMetadata::Catalog,
                };
                let h = host_result(world_sessions::begin_template_metadata(&source))?;
                resources.package(h,time);
                json!(Handle(h))
            }
            Call::CreateFromTemplate {digest,title,approve_runtime_permissions}=>summary(host_result(world_sessions::create_from_template(digest,title,*approve_runtime_permissions))?),
            Call::CreateFromTemplateWithPermissions(request)=>summary(host_result(world_sessions::create_from_template_with_permissions(request))?),
            Call::WorldEntry(id)=>host_result(world_sessions::entry(id))?.map(|entry|json!({"instanceId":entry.instance_id,"componentId":entry.component_id})).unwrap_or(Value::Null),
            Call::GetViewState=>match host_result(preferences::get("rintawa.ui.state.v1"))? {
                Some(text) if text.len() <= 1024=>serde_json::from_str::<Value>(&text).map_err(|_|Failure::reject("invalid-stored-data"))?,
                Some(_)=>return Err(Failure::reject("invalid-stored-data")), None=>json!({}),
            },
            Call::SetViewState(state)=>{let text=serde_json::to_string(state).map_err(|_|Failure::reject("invalid-request"))?;host_result(preferences::set("rintawa.ui.state.v1",&text))?;Value::Null},
            Call::SetMetadata {world_id,title,description,cover}=>summary(host_result(world_sessions::set_metadata(world_id,title,description.as_deref(),cover.clone().map(asset).as_ref()))?),
            Call::DeleteWorld(id)=>{host_result(world_sessions::delete(id))?;Value::Null}
            Call::SetActive {world_id,active}=>{host_result(world_sessions::set_active(world_id,*active))?;Value::Null}
            Call::LivePolicy{scope_id,instance_id,component_id}=>serde_json::from_str(&host_result(runtime_policy::live_component_policy(scope_id,instance_id,component_id))?).map_err(|_|Failure::reject("invalid-stored-data"))?,
            Call::BeginSelection(change)=>json!(Handle(host_result(runtime_policy::begin_selection(change))?)),
            Call::PollSelection(handle)=>json!(host_result(runtime_policy::poll_selection(handle.0))?),
            Call::ApplyLivePolicy(change)=>{host_result(runtime_policy::apply_live_change(change))?;Value::Null}
            Call::GrantHttpOrigin {scope_id,instance_id,component_id,origin}=>{host_result(runtime_policy::grant_http_origin(scope_id,instance_id,component_id,origin))?;Value::Null}
            Call::WebSettings => self.web_settings()?,
            Call::SetWebSettings(_) => return Err(Failure::reject("invalid-request")),
            Call::DesktopColors=>json!(self.desktop.current(time)),
            Call::LauncherSettings=>match host_result(runtime_policy::launcher_settings())?{
                None=>Value::Null,
                Some(options)=>json!({"selected":options.selected,"approved":options.approved,"stale":options.stale}),
            },
            Call::SelectLauncher(entry,restart)=>{host_result(runtime_policy::select_launcher(entry,*restart))?;Value::Null}
            Call::StopLauncher=>{host_result(runtime_policy::stop_launcher())?;Value::Null}
            Call::WebAccess(digest, scope)=>{
                let views=stored_views(|path,limit|artifact_store::read_rtw_file(digest,path,limit).ok(),64).map_err(Failure::reject)?;
                let requests=views.into_iter().filter_map(|v|v.permissions.map(|payload|json!({"componentId":v.component_id,"payload":payload}))).collect::<Vec<_>>();
                let instances=if let Some(scope)=scope {
                    host_result(scoped_composition::list_activations(scope))?.into_iter()
                        .filter(|a|a.digest==*digest)
                        .map(|a|json!({"instanceId":a.instance_id,"slot":a.slot})).collect::<Vec<_>>()
                } else { Vec::new() };
                json!({"requests":requests,"instances":instances})
            }
            Call::ListUi=>{
                let mut active: Vec<_> = self.bundles.values().filter_map(|bundle| bundle.bound.as_ref().map(|bound|(bundle,bound))).collect();
                active.sort_by(|(a,ab),(b,bb)| (&ab.owner.key.world_id,&a.descriptor.title,&ab.owner.key.instance_id,&ab.owner.key.component_id).cmp(&(&bb.owner.key.world_id,&b.descriptor.title,&bb.owner.key.instance_id,&bb.owner.key.component_id)));
                let mut icon_budget=64*1024;
                json!(active.into_iter().map(|(bundle,bound)| {
                let mut provides: Vec<_> = bundle.descriptor.provides.iter().zip(&bound.selected)
                    .map(|(contract, selected)| json!({"id":contract.id,"version":contract.version,"selected":selected}))
                    .collect();
                if bundle.descriptor.host_shell {
                    provides.push(json!({"id": HOST_SHELL_CONTRACT, "version":1, "selected":bound.shell}));
                }
                let icon=bundle.icon.as_ref().filter(|_|bundle.descriptor.launchable&&!bundle.descriptor.host_shell).filter(|icon| {
                    let size=icon["bytes"].as_str().map_or(usize::MAX, str::len);
                    if size<=icon_budget {icon_budget-=size;true}else{false}
                });
                // World-scoped transports cannot be queried from General.
                let navigation = bound.owner.key.world_id.as_ref().and_then(|_| bundle.descriptor.offers.iter()
                    .find(|c| c.point == "rintawa/ui/navigation/v1" && c.payload.len() <= 1024)
                    .map(|c| &c.payload));
                json!({
                    "navigation": navigation,
                    "hasOffers": !bundle.descriptor.offers.is_empty(),
                    "id": bound.id,
                    "icon": icon,
                    "title": bundle.descriptor.title,
                    "activation": Handle(bound.owner.activation),
                    "launchable": bundle.descriptor.launchable && !bundle.descriptor.host_shell,
                    "provides": provides,
                    "worldId": bound.owner.key.world_id,
                    "restoreKey": bound.owner.key,
                })
            }).collect::<Vec<_>>())},
            Call::Offers(ids)=>{
                let wanted: std::collections::HashSet<_> = ids.iter().collect();
                json!(self.bundles.values().filter_map(|bundle| {
                    let bound = bundle.bound.as_ref()?;
                    wanted.contains(&bound.id).then(||json!({
                        "id": bound.id, "activation": Handle(bound.owner.activation),
                        "offers": &bundle.descriptor.offers,
                    }))
                }).collect::<Vec<_>>())
            }
            Call::Mount(id)=> {
                let bundle=self.bundles.values().find(|b|!b.descriptor.host_shell && b.bound.as_ref().is_some_and(|bound|bound.id==*id)).ok_or_else(||Failure::reject("unavailable"))?;
                let bound=bundle.bound.as_ref().unwrap();let bound_owner=bound.owner.clone();
                let url=format!("/bundle/{}/{entry}",bound.id,entry=url_path(&bundle.entry));
                let channel=fresh().map_err(Failure::reject)?;
                self.sessions.mount(&request.channel,connection,time,channel.clone(),bound_owner).map_err(Failure::reject)?;
                json!({"channel":channel,"url":url})
            }
            Call::Unmount(channel)=> {
                if !self.sessions.may_unmount(&request.channel,channel,connection,time) {return Err(Failure::reject("channel-closed"));}
                if let Some((owner,resources))=self.sessions.close_channel(channel) {self.retire(owner,resources);}
                Value::Null
            }
            Call::CloseSession=> {
                let connections=self.sessions.session_connections(&request.channel,connection,time).map_err(Failure::reject)?;
                let released=self.sessions.logout(&request.channel,connection,time).map_err(Failure::reject)?;
                for (owner,resources) in released {self.retire(owner,resources);}
                for id in connections {if let Some(socket)=self.sockets.get_mut(&id) {socket.closing=true;}}
                Value::Null
            }
        };
        Ok(value)
    }
    fn send(&mut self, connection: u64, value: Value) {
        if let Some(socket) = self.sockets.get_mut(&connection) {
            socket.reply(value);
            if self.sockets.values().map(Socket::buffered).sum::<usize>() > BUFFER_BYTES {
                self.close_socket(connection)
            }
        }
    }
    fn close_socket(&mut self, id: u64) {
        if let Some(socket) = self.sockets.remove(&id) {
            socket.release(id);
        }
        let released = match now() {
            Ok(time) => self.sessions.disconnect(id, time),
            Err(_) => self.sessions.disconnect_without_clock(id),
        };
        for (owner, resources) in released {
            self.retire(owner, resources);
        }
    }
    fn shell(&self) -> Option<(&Bundle, &Bound)> {
        let mut candidates = self.bundles.values().filter_map(|b| {
            b.bound
                .as_ref()
                .filter(|bound| bound.shell)
                .map(|bound| (b, bound))
        });
        let first = candidates.next()?;
        candidates.next().is_none().then_some(first)
    }
    fn web_settings(&self) -> Result<Value, Failure> {
        let listener = self
            .listener
            .as_ref()
            .ok_or_else(|| Failure::reject("unavailable"))?;
        Ok(json!({
            "port": self.configured_port,
            "actualPort": listener.port,
            "privateUrl": self.access == AccessMode::Private,
            "autoPortIfBusy": self.auto_port_if_busy,
        }))
    }

    fn apply_web_settings(
        &mut self,
        change: &WebSettingsChange,
        time: u64,
    ) -> Result<Value, Failure> {
        let channel = self
            .sessions
            .check(&change.request.channel, change.connection, time)
            .map_err(Failure::reject)?;
        if !channel.shell || !selected_shell(&channel.owner) {
            return Err(Failure::reject("channel-closed"));
        }
        let listener_port = self
            .listener
            .as_ref()
            .ok_or_else(|| Failure::reject("unavailable"))?
            .port;
        let port = change.settings.port;
        let access = if change.settings.private_url {
            AccessMode::Private
        } else {
            AccessMode::Local
        };
        let auto_port_if_busy = change.settings.auto_port_if_busy;
        if port == self.configured_port
            && access == self.access
            && auto_port_if_busy == self.auto_port_if_busy
        {
            return Ok(json!({ "changed": false }));
        }

        let rebind = port != listener_port
            && (port != self.configured_port
                || (port != 0 && self.auto_port_if_busy && !auto_port_if_busy));
        let reconnect = rebind || access != self.access;
        let bootstrap = if reconnect && access == AccessMode::Private {
            Some(fresh().map_err(Failure::reject)?)
        } else {
            None
        };
        let stored = serde_json::to_string(&change.settings)
            .map_err(|_| Failure::reject("invalid-request"))?;
        let mut replacement = None;
        if rebind {
            replacement = Some(bind_web_listener(change.settings).map_err(
                |error| match error {
                    network::Error::PermissionDenied => Failure::reject("permission-denied"),
                    _ => Failure::reject("web-port-unavailable"),
                },
            )?);
        }
        if let Err(error) = preferences::set(WEB_SETTINGS_KEY, &stored) {
            if let Some(listener) = replacement {
                let _ = network::close(listener.handle);
            }
            return Err(error.into());
        }
        if let Some(listener) = replacement
            && let Some(old) = self.listener.replace(listener)
        {
            let _ = network::close(old.handle);
        }
        self.configured_port = port;
        self.auto_port_if_busy = auto_port_if_busy;
        self.access = access;
        if reconnect {
            for channel in std::mem::take(&mut self.sessions).channels.into_values() {
                self.retire(channel.owner, channel.resources);
            }
            if let Some(token) = &bootstrap {
                self.sessions.bootstrap(token.clone(), time);
            }
            let previous: Vec<_> = self
                .sockets
                .keys()
                .copied()
                .filter(|id| *id != change.connection)
                .collect();
            for id in previous {
                self.close_socket(id);
            }
            // The response is flushed on this socket, but its session cannot make more requests.
            if let Some(socket) = self.sockets.get_mut(&change.connection) {
                socket.closing = true;
            }
        }
        Ok(json!({
            "changed": reconnect,
            "actualPort": self.listener.as_ref().map(|listener| listener.port),
            "bootstrap": bootstrap,
        }))
    }

    fn tick(&mut self, time: u64) {
        if let Some(change) = self.web_change.take() {
            let reply = match self.apply_web_settings(&change, time) {
                Ok(value) => wire::success(&change.request.id, &change.request.channel, value),
                Err(error) => wire::failure(
                    &change.request.id,
                    &change.request.channel,
                    &error.code,
                    error.invoked,
                ),
            };
            self.sessions
                .complete(&change.request.channel, &change.request.id);
            self.send(change.connection, reply);
        }
        let Some(listener) = self.listener.as_ref() else {
            return;
        };
        let listener_handle = listener.handle;
        let port = listener.port;
        let selected = self.shell().map(|(_, bound)| bound.owner.clone());
        let reopen = selected.is_some() && network::take_launch_request();
        let changed = self.launched != selected;
        if changed {
            let sockets: Vec<_> = self.sockets.keys().copied().collect();
            for socket in sockets {
                self.close_socket(socket);
            }
            self.sessions = Sessions::default();
            self.launched = selected.clone();
        }
        if (changed || reopen) && selected.is_some() && self.access == AccessMode::Local {
            let _ = network::launch_ready(listener_handle, None);
            host::log(
                host::LogLevel::Info,
                &format!("Rintawa browser ready: http://127.0.0.1:{port}/"),
            );
        }
        self.sessions.expire(time);
        // One current operator bootstrap, renewed only after consumption/expiry.
        // Reauthentication keeps the session token; fresh bootstraps allow up to four sessions.
        if self.access == AccessMode::Private
            && selected.is_some()
            && (reopen || self.sessions.needs_bootstrap())
        {
            let Ok(token) = fresh() else {
                return;
            };
            self.sessions.bootstrap(token.clone(), time);
            if matches!(
                network::launch_ready(listener_handle, Some(&token)),
                Ok(false)
            ) {
                host::log(
                    host::LogLevel::Info,
                    &format!(
                        "Rintawa browser launch (private; do not share): http://127.0.0.1:{port}/#{token}"
                    ),
                );
            }
        }
        for _ in 0..4 {
            match network::accept(listener_handle) {
                Ok(Some(id)) => {
                    self.sockets.insert(
                        id,
                        Socket {
                            accepted: time,
                            ..Socket::default()
                        },
                    );
                }
                _ => break,
            }
        }
        let mut sockets: Vec<_> = self.sockets.keys().copied().collect();
        sockets.sort_unstable();
        if sockets.is_empty() {
            return;
        }
        let len = sockets.len();
        let start = self.cursor % len;
        self.cursor = self.cursor.wrapping_add(8);
        sockets.rotate_left(start);
        for id in sockets.into_iter().take(8) {
            let Some(mut socket) = self.sockets.remove(&id) else {
                continue;
            };
            let alive = self.pump_socket(id, &mut socket, time, port);
            if alive {
                self.sockets.insert(id, socket);
            } else {
                socket.release(id);
                for (owner, resources) in self.sessions.disconnect(id, time) {
                    self.retire(owner, resources);
                }
            }
        }
    }
    fn pump_socket(&mut self, id: u64, socket: &mut Socket, time: u64, port: u16) -> bool {
        if socket.websocket.is_some() {
            return self.pump_bridge(id, socket, time);
        }
        if !socket.closing {
            let read_limit = http::MAX_HTTP_BYTES as u32;
            match network::read(id, read_limit) {
                Ok(read) => {
                    if read.eof {
                        return false;
                    }
                    let buffered: usize = self.sockets.values().map(|s| s.input.len()).sum();
                    if buffered + socket.input.len() + read.data.len() > BUFFER_BYTES {
                        return false;
                    }
                    socket.input.extend(read.data);
                }
                Err(network::Error::WouldBlock) => {}
                Err(_) => return false,
            }
            match http::parse_head(&socket.input, port) {
                Ok(Some((head, length))) if head.websocket && length == socket.input.len() => {
                    let response = websocket::Server {
                        request: std::mem::take(&mut socket.input),
                        protocol: None,
                        headers: vec![],
                    };
                    let limits = websocket::Options {
                        handshake_timeout_ms: 5000,
                        max_message_bytes: wire::MAX_RESPONSE_BYTES as u32,
                    };
                    match websocket::upgrade(id, &response, limits) {
                        Ok(handle) => {
                            socket.websocket = Some(handle);
                            socket.accepted = time;
                            return true;
                        }
                        Err(_) => socket.output = http::rejected(),
                    }
                    socket.closing = true;
                }
                Ok(Some((head, _))) if !head.websocket => {
                    socket.output = if let Some(request) = head.desktop {
                        self.desktop.respond(request, time)
                    } else {
                        self.static_file(&head.path, port, socket)
                            .unwrap_or_else(http::rejected)
                    };
                    socket.closing = true;
                }
                Ok(None) => {}
                _ => {
                    socket.output = http::rejected();
                    socket.closing = true;
                }
            }
            if !socket.authenticated
                && time.saturating_sub(socket.accepted) >= 5000
                && !socket.closing
            {
                return false;
            }
        }
        let queued: usize = self.sockets.values().map(Socket::buffered).sum();
        if queued + socket.output.len() - socket.sent > BUFFER_BYTES {
            return false;
        }
        for _ in 0..8 {
            if socket.sent == socket.output.len() {
                let Some(body) = &socket.body else {
                    return !socket.closing;
                };
                let available = BUFFER_BYTES.saturating_sub(queued).min(64 * 1024);
                if available == 0 {
                    return true;
                }
                socket.output = match body.reader.read(available as u32) {
                    Ok(bytes) if !bytes.is_empty() => bytes,
                    _ => return false,
                };
                socket.sent = 0;
            }
            let end = (socket.sent + 64 * 1024).min(socket.output.len());
            match network::write(id, &socket.output[socket.sent..end]) {
                Ok(count) => {
                    socket.sent += count as usize;
                    if socket.sent < end {
                        break;
                    }
                }
                Err(network::Error::WouldBlock) => break,
                Err(_) => return false,
            }
        }
        socket.sent < socket.output.len() || socket.body.is_some() || !socket.closing
    }
    fn pump_bridge(&mut self, id: u64, socket: &mut Socket, time: u64) -> bool {
        use websocket::{Event, Message};
        let handle = socket.websocket.unwrap();
        if !socket.authenticated && time.saturating_sub(socket.accepted) >= 5000 {
            return false;
        }
        for _ in 0..8 {
            let text = match websocket::poll(handle) {
                Ok(Event::Pending) => break,
                Ok(Event::Opened(_) | Event::Received(Message::Ping(_) | Message::Pong(_))) => {
                    continue;
                }
                Ok(Event::Received(Message::Text(text)))
                    if text.len() <= wire::MAX_REQUEST_BYTES =>
                {
                    text
                }
                _ => return false,
            };
            if socket.closing {
                continue;
            }
            if !socket.authenticated {
                let Ok(auth) = serde_json::from_str::<Auth>(&text) else {
                    return false;
                };
                if auth.v != 1 || auth.r#type != "auth" {
                    return false;
                }
                let Some(owner) = self.shell().map(|(_, bound)| bound.owner.clone()) else {
                    return false;
                };
                let (Ok(token), Ok(channel)) = (fresh(), fresh()) else {
                    return false;
                };
                match self.sessions.authenticate(
                    self.access,
                    &auth.token,
                    id,
                    time,
                    &owner,
                    Ready { token, channel },
                ) {
                    Ok(ready) => {
                        socket.authenticated = true;
                        socket.reply(json!({"v":1,"type":"ready","token":ready.token,"channel":ready.channel,"access":self.access.label()}));
                    }
                    Err(_) => {
                        let code = if self.access == AccessMode::Private {
                            "authentication-required"
                        } else {
                            "session-unavailable"
                        };
                        socket.reply(json!({"v":1,"type":"denied","code":code}));
                        socket.closing = true;
                        break;
                    }
                }
                continue;
            }
            let Ok(request) = Request::decode(text.as_bytes()) else {
                let parsed = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
                let field = |k: &str| {
                    parsed[k]
                        .as_str()
                        .filter(|s| wire::ascii_id(s))
                        .unwrap_or("?")
                };
                socket.reply(wire::failure(
                    field("id"),
                    field("channel"),
                    "invalid-request",
                    false,
                ));
                continue;
            };
            let correlation = request.id.clone();
            let channel = request.channel.clone();
            if let Err(error) =
                now().and_then(|current| self.sessions.admit(request, id, current, text.len()))
            {
                socket.reply(wire::failure(&correlation, &channel, error, false));
                if error == "protocol-error" {
                    socket.closing = true;
                    break;
                }
            }
        }
        self.sockets.values().map(Socket::buffered).sum::<usize>() + socket.buffered()
            <= BUFFER_BYTES
            && socket.flush_messages(handle)
    }
    fn static_file(&self, path: &str, port: u16, socket: &mut Socket) -> Option<Vec<u8>> {
        if path == "/" {
            let (bundle, bound) = self.shell()?;
            return Some(http::shell_redirect(&bound.id, &url_path(&bundle.entry)));
        }
        let (shell, tail) = if let Some(tail) = path.strip_prefix("/shell/") {
            (true, tail)
        } else {
            (false, path.strip_prefix("/bundle/")?)
        };
        let (id, path) = tail.split_once('/')?;
        let path = http::artifact_path(path).ok()?;
        let (&handle, bundle) = self.bundles.iter().find(|(_, bundle)| {
            bundle
                .bound
                .as_ref()
                .is_some_and(|bound| bound.id == id && (!shell || bound.shell))
        })?;
        let (reader, size) = bundle
            .source
            .open(&format!("{}{path}", bundle.directory))
            .ok()?;
        socket.body = Some(StaticBody {
            bundle: handle,
            reader,
        });
        let base = format!("/{}/{id}/", if shell { "shell" } else { "bundle" });
        Some(http::static_headers(port, &base, &path, size, shell))
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Auth {
    v: u8,
    r#type: String,
    token: String,
}
fn url_path(path: &str) -> String {
    let mut result = String::new();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~/".contains(&byte) {
            result.push(byte as char);
        } else {
            result.push_str(&format!("%{byte:02X}"));
        }
    }
    result
}
export!(Runtime);
