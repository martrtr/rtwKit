//! Local package policy; native Host owns bytes, capabilities and composition.
mod download;
mod extensions;
mod hub;
mod social;
mod updates;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet, VecDeque},
};
wit_bindgen::generate!({path:"../../wit",world:"task-runtime-plugin", with: {"rintawa:engine/host@0.0.2": rintawa_guest_sdk::host, "rintawa:engine/runtime-context@0.0.2": rintawa_guest_sdk::runtime_context, "rintawa:engine/transport@0.0.2": rintawa_guest_sdk::transport, "rintawa:engine/world-registration@0.0.2": rintawa_guest_sdk::world_registration}, generate_all});
use rintawa::engine::{
    artifact_store, asset_store, composition, preferences, registration, runtime_policy,
    runtime_tasks, scoped_composition, scoped_runtime_policy, world_sessions,
};
use rintawa_guest_sdk::{host, runtime_context, transport};
const APPLICATION_UPDATE: &str = "rintawa.application.replace";
const POINT: &str = "rintawa/packages/v1";
const CLEANUP_INTERVAL_MS: u64 = 30_000;
const INVENTORY_PAGE: u32 = 32;

fn settings_changed() {
    let _ = transport::publish(
        "rintawa/packages/update-changed/v1",
        br#"{"v":1,"resource":null}"#,
    );
}

struct Transfer {
    owner: runtime_context::Principal,
    handle: u64,
    touched: u64,
}
#[derive(Default)]
struct State {
    task: Option<u64>,
    declaration: Option<u64>,
    transfers: BTreeMap<String, Transfer>,
    // Immutable manifest facts only. Live role ownership is resolved on every read.
    declared_roles: BTreeMap<String, BTreeSet<String>>,
    application_update: Option<(u64, Option<Value>)>,
    updates: Option<updates::Updates>,
    extensions: extensions::Extensions,
    social: social::Social,
    hub: hub::Hub,
    policy_check: u64,
    cleanup_at: u64,
    cleanup_cursor: Option<String>,
    cleanup_seen: BTreeSet<(String, Option<String>)>,
    cleanup_pending: VecDeque<String>,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
struct Manager;
#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Call {
    Describe,
    CheckHub,
    HubStatus,
    HubPage {
        sequence: String,
        after: Option<String>,
    },
    HubPreview {
        offset: usize,
        id: String,
        digest: String,
    },
    Contracts {
        digest: String,
    },
    DeleteArchive {
        digest: String,
    },
    HubMetrics {
        ids: Vec<String>,
    },
    DownloadHub {
        id: String,
        digest: String,
        #[serde(default)]
        historical: bool,
    },
    ExtensionUpdates,
    CheckExtensions,
    DownloadExtensions {
        scope_id: String,
        digests: Vec<String>,
    },
    DownloadRecommended {
        digests: Vec<String>,
    },
    ApplicationBadge {
        #[serde(default)]
        builtin_actions: Vec<String>,
    },
    CheckApplicationUpdate {
        channel: Option<String>,
    },
    InstallApplicationUpdate {
        digest: String,
    },
    DismissApplicationUpdate {
        digest: String,
    },
    UpdateApplication {
        digest: String,
    },
    PollApplicationUpdate {
        ticket: String,
    },
    ConfirmBaselineRestart {
        token: String,
    },
    Settings,
    SetHubStatistics {
        enabled: bool,
    },
    RetryHubSync,
    SetHubLike {
        id: String,
        enabled: bool,
    },
    SetAutoCleanup {
        enabled: bool,
    },
    ReadmeImage {
        digest: String,
        path: String,
    },
    Presentation {
        digest: String,
    },
    Details {
        digest: String,
    },
    Inventory {
        after: Option<String>,
    },
    Selections {
        scope_id: String,
    },
    ExecutionRequirements {
        scope_id: String,
    },
    Inspect {
        digest: String,
    },
    BeginTemplateReview {
        digest: String,
    },
    BeginTemplateDescriptor {
        digest: String,
    },
    Read {
        handle: String,
        offset: String,
        maximum_bytes: u32,
    },
    RuntimeGrants {
        scope_id: String,
    },
    SetEnabled {
        scope_id: String,
        subject: String,
        slot: Option<String>,
        enabled: bool,
    },
    Remove {
        scope_id: String,
        subject: String,
        slot: Option<String>,
    },
    BeginUpload {
        size: String,
    },
    AppendUpload {
        handle: String,
        offset: String,
        bytes: String,
    },
    FinishUpload {
        handle: String,
    },
    Status {
        handle: String,
    },
    Close {
        handle: String,
    },
}
fn same(a: &runtime_context::Principal, b: &runtime_context::Principal) -> bool {
    a.instance_id == b.instance_id
        && a.component_id == b.component_id
        && a.activation == b.activation
}
fn error<E: std::fmt::Debug>(error: E) -> String {
    format!("{error:?}")
}
fn selection(a: scoped_composition::Activation) -> Value {
    json!({"subject":a.subject,"slot":a.slot,"name":a.name,"version":a.version,"digest":a.digest,"instanceId":a.instance_id,"scopeId":a.scope_id,"enabled":a.enabled})
}
fn selected_host_roles() -> BTreeMap<String, Vec<&'static str>> {
    let mut roles = BTreeMap::<String, Vec<&'static str>>::new();
    for (contract, label) in crate::important::LIVE_ROLES {
        if let Ok(providers) = runtime_context::selected_providers(contract, 1) {
            for provider in providers {
                let labels = roles.entry(provider.instance_id).or_default();
                if !labels.contains(&label) {
                    labels.push(label);
                }
            }
        }
    }
    roles
}
fn counter(value: &str) -> Result<u64, String> {
    value
        .parse::<u64>()
        .ok()
        .filter(|n| n.to_string() == value)
        .ok_or_else(|| "invalid-request".into())
}
fn world_rows() -> Result<Vec<Value>, String> {
    Ok(world_sessions::list_worlds().map_err(error)?.into_iter().map(|w|json!({"worldId":w.world_id,"title":w.title,"cover":w.cover.map(|a|json!({"digest":a.digest,"size":a.size.to_string(),"mediaType":a.media_type})),"active":w.active,"pendingActive":w.pending_active})).collect())
}
fn check_scope(scope: &str, mutation: bool) -> Result<(), String> {
    let context = runtime_context::current().map_err(error)?;
    if context.world_id.is_some() {
        if scope != context.scope_id {
            return Err("access-denied".into());
        }
        return if mutation {
            Err("Stop the World before changing its packages.".into())
        } else {
            Ok(())
        };
    }
    if scope == "host" {
        return Ok(());
    }
    let world = scope.strip_prefix("world:").ok_or("invalid-scope")?;
    if !mutation {
        return Ok(());
    }
    let worlds = world_sessions::list_worlds().map_err(error)?;
    let row = worlds
        .iter()
        .find(|w| w.world_id == world)
        .ok_or("world-not-found")?;
    if row.active || row.pending_active.is_some() {
        return Err("Stop the World before changing its packages.".into());
    }
    Ok(())
}
fn answer(result: Result<Value, String>) -> Vec<u8> {
    let envelope = match result {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    };
    let bytes = serde_json::to_vec(&envelope).unwrap_or_default();
    if bytes.len() > 60 * 1024 {
        br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec()
    } else {
        bytes
    }
}
impl exports::rintawa::engine::guest::Guest for Manager {
    fn register() {
        registration::define_contract(
            "rintawa.packages",
            1,
            registration::ResolutionPolicy::Single,
        )
        .expect("packages contract");
        registration::provide_contract("rintawa.packages", 1, &[]).expect("packages provider");
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.cleanup_at = host::monotonic_millis()
                .unwrap_or_default()
                .saturating_add(CLEANUP_INTERVAL_MS);
            s.task = Some(runtime_tasks::spawn_transport_pump(20).expect("background-task"));
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| {
            for transfer in s.transfers.values() {
                let _ = world_sessions::close_package_transfer(transfer.handle);
            }
            *s = State::default();
        });
    }
}
impl exports::rintawa::engine::task_handler::Guest for Manager {
    fn on_task(handle: u64) {
        let Ok(context) = runtime_context::current() else {
            return;
        };
        if !runtime_context::selected_providers("rintawa.packages", 1)
            .is_ok_and(|v| v.len() == 1 && same(&v[0], &context.principal))
        {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task != Some(handle) {
                return;
            }
            // Collect the outcome even if the panel closed after confirmation.
            if let Some((ticket, response)) = &mut s.application_update
                && response.is_none()
            {
                *response = match runtime_policy::poll_native_action(*ticket) {
                    Ok(None) => None,
                    Ok(Some(data)) => Some(
                        serde_json::from_str(&data).unwrap_or_else(|_| json!({"error":"invalid"})),
                    ),
                    Err(_) => Some(json!({"error":"unavailable"})),
                };
            }
            // Clock contention says nothing about the age of an upload.
            let Ok(now) = host::monotonic_millis() else {
                return;
            };
            if context.world_id.is_none() {
                if s.updates.is_none() && now >= s.policy_check {
                    s.policy_check = now.saturating_add(15_000);
                    if runtime_policy::native_action_available(APPLICATION_UPDATE) {
                        s.updates = updates::configured();
                    }
                }
                if let Some(updates) = &mut s.updates {
                    updates.tick(now);
                }
                s.extensions.tick();
                s.hub.tick(&mut s.social);
                s.social.tick(now);
            }
            s.transfers.retain(|_, u| {
                if now.saturating_sub(u.touched) >= 120_000 {
                    let _ = world_sessions::close_package_transfer(u.handle);
                    false
                } else {
                    true
                }
            });
            let declaration = match s.declaration {
                Some(d) => d,
                None => match transport::declare_polled(POINT) {
                    Ok(d) => {
                        s.declaration = Some(d);
                        if context.world_id.is_none() {
                            // A replacement may start before the shell finishes
                            // transferring its grants. Refresh this provider now.
                            settings_changed();
                        }
                        d
                    }
                    Err(_) => return,
                },
            };
            for _ in 0..4 {
                let query = match transport::next_query(declaration) {
                    Ok(Some(q)) => q,
                    _ => break,
                };
                let result = s.dispatch(&query.caller, &query.payload, now);
                let _ = transport::reply_query(query.handle, Some(&answer(result)));
            }
            if context.world_id.is_none()
                && s.transfers.is_empty()
                && s.extensions.idle()
                && s.hub.idle()
                && now >= s.cleanup_at
            {
                s.cleanup_step(now);
            }
        });
    }
}
impl State {
    fn cleanup_step(&mut self, now: u64) {
        // One bounded inventory page or one deletion per cooperative interval.
        self.cleanup_at = now.saturating_add(250);
        if !preferences::get("auto-cleanup").is_ok_and(|v| v.as_deref() != Some("false")) {
            self.cleanup_cursor = None;
            self.cleanup_seen.clear();
            self.cleanup_pending.clear();
            self.cleanup_at = now.saturating_add(CLEANUP_INTERVAL_MS);
            return;
        }
        if let Some(digest) = self.cleanup_pending.pop_front() {
            let _ = artifact_store::delete_artifact(&digest);
            self.cleanup_at = now.saturating_add(2_000);
            if self.cleanup_cursor.is_none() && self.cleanup_pending.is_empty() {
                self.cleanup_at = now.saturating_add(CLEANUP_INTERVAL_MS);
            }
            return;
        }
        let Ok(rows) = artifact_store::list_rtw(self.cleanup_cursor.as_deref(), 16) else {
            self.cleanup_cursor = None;
            self.cleanup_seen.clear();
            self.cleanup_at = now.saturating_add(CLEANUP_INTERVAL_MS);
            return;
        };
        let next = (rows.len() == 16).then(|| rows.last().unwrap().key.clone());
        // A local test build must not evict the latest verified Hub version.
        let Ok(origins) = hub::receipts() else { return };
        for row in rows {
            if row.error.is_none()
                && row.content.as_deref() == Some("rintawa.extension@1")
                && let (Some(subject), Some(digest)) = (row.subject, row.digest)
                && !self
                    .cleanup_seen
                    .insert((subject, origins.get(&digest).cloned()))
            {
                self.cleanup_pending.push_back(digest);
            }
        }
        self.cleanup_cursor = next;
        if self.cleanup_cursor.is_none() {
            self.cleanup_seen.clear();
            if self.cleanup_pending.is_empty() {
                self.cleanup_at = now.saturating_add(CLEANUP_INTERVAL_MS);
            }
        }
    }

    fn begin_transfer(
        &mut self,
        owner: &runtime_context::Principal,
        begin: impl FnOnce() -> Result<u64, String>,
    ) -> Result<Value, String> {
        if self.transfers.len() >= 2 {
            return Err("limit-exceeded".into());
        }
        let touched = host::monotonic_millis().map_err(error)?;
        let handle = begin()?;
        let token = handle.to_string();
        self.transfers.insert(
            token.clone(),
            Transfer {
                owner: owner.clone(),
                handle,
                touched,
            },
        );
        Ok(json!(token))
    }

    fn transfer(&mut self, token: &str, owner: &runtime_context::Principal) -> Result<u64, String> {
        let transfer = self
            .transfers
            .get_mut(token)
            .filter(|u| same(&u.owner, owner))
            .ok_or("invalid-transfer")?;
        transfer.touched = host::monotonic_millis().map_err(error)?;
        Ok(transfer.handle)
    }
    fn dispatch(
        &mut self,
        owner: &runtime_context::Principal,
        bytes: &[u8],
        now: u64,
    ) -> Result<Value, String> {
        if bytes.len() > 60 * 1024 {
            return Err("message-too-large".into());
        }
        let call: Call = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        let context = runtime_context::current().map_err(error)?;
        let settings_call = matches!(
            call,
            Call::Settings
                | Call::SetHubStatistics { .. }
                | Call::RetryHubSync
                | Call::SetAutoCleanup { .. }
                | Call::CheckApplicationUpdate { .. }
                | Call::InstallApplicationUpdate { .. }
                | Call::DismissApplicationUpdate { .. }
        );
        let sibling = owner.instance_id == context.principal.instance_id;
        let allowed = match &call {
            Call::Presentation { .. } if !sibling => {
                context.world_id.is_none() && runtime_context::selected_providers("rintawa.development",1)
                    .is_ok_and(|providers| matches!(providers.as_slice(), [p] if p.instance_id==owner.instance_id))
            }
            Call::ApplicationBadge { .. } => {
                context.world_id.is_none()
                    && runtime_context::selected_providers("rintawa.host.shell", 1)
                        .is_ok_and(|v| v.len() == 1 && same(&v[0], owner))
            }
            Call::BeginTemplateDescriptor { .. } => sibling && owner.component_id == "storage",
            _ if sibling && owner.component_id == "storage" => matches!(
                call,
                Call::Describe
                    | Call::Inventory { .. }
                    | Call::Selections { .. }
                    | Call::ExecutionRequirements { .. }
                    | Call::Read { .. }
                    | Call::Status { .. }
                    | Call::Close { .. }
                    | Call::DeleteArchive { .. }
                    | Call::Settings
                    | Call::SetAutoCleanup { .. }
            ),
            _ if sibling && owner.component_id == "hub" => matches!(
                call,
                Call::Describe
                    | Call::Inventory { .. }
                    | Call::Selections { .. }
                    | Call::ExecutionRequirements { .. }
                    | Call::Presentation { .. }
                    | Call::CheckHub
                    | Call::HubStatus
                    | Call::HubPage { .. }
                    | Call::HubPreview { .. }
                    | Call::HubMetrics { .. }
                    | Call::DownloadHub { .. }
                    | Call::DeleteArchive { .. }
                    | Call::Settings
                    | Call::RetryHubSync
                    | Call::SetHubLike { .. }
                    | Call::Contracts { .. }
                    | Call::Inspect { .. }
                    | Call::BeginTemplateReview { .. }
                    | Call::Read { .. }
                    | Call::Status { .. }
                    | Call::Close { .. }
                    | Call::RuntimeGrants { .. }
            ),
            _ if settings_call => {
                sibling && matches!(owner.component_id.as_str(), "settings" | "ui")
            }
            _ => sibling && owner.component_id == "ui",
        };
        if !allowed {
            return Err("access-denied".into());
        }
        if context.world_id.is_some()
            && !matches!(
                call,
                Call::Describe
                    | Call::Selections { .. }
                    | Call::Settings
                    | Call::SetAutoCleanup { .. }
            )
        {
            return Err("access-denied".into());
        }
        // Keep slow reference checks out of a burst of interactive reads.
        // Periodic badge and progress requests must not starve cleanup.
        if matches!(
            call,
            Call::Describe
                | Call::Inventory { .. }
                | Call::Selections { .. }
                | Call::DeleteArchive { .. }
        ) {
            self.cleanup_at = self.cleanup_at.max(now.saturating_add(1_000));
        }
        match call {
            Call::CheckHub => {
                self.hub.check(None)?;
                Ok(self.hub.status())
            }
            Call::HubStatus => Ok(self.hub.status()),
            Call::HubPage { sequence, after } => Ok(self.hub.page(&sequence, after)?),
            Call::Contracts { digest } => {
                match artifact_store::read_rtw_file(&digest, "contracts.json", 8192) {
                    Ok(bytes) => serde_json::from_slice::<crate::hub::Contracts>(&bytes)
                        .map(|value| json!(value))
                        .map_err(|_| "invalid-contracts".into()),
                    Err(artifact_store::FileError::NotFound) => Ok(json!({})),
                    Err(artifact_store::FileError::Unavailable) => Err("unavailable".into()),
                    Err(_) => Err("invalid-contracts".into()),
                }
            }
            Call::DeleteArchive { digest } => match artifact_store::delete_artifact(&digest) {
                Ok(()) | Err(artifact_store::DeleteError::NotFound) => {
                    self.social.changed();
                    Ok(Value::Null)
                }
                Err(artifact_store::DeleteError::InUse) => Err("archive-in-use".into()),
                Err(e) => Err(error(e)),
            },
            Call::HubMetrics { ids } => Ok(self.hub.metrics(ids, &mut self.social)?),
            Call::HubPreview { id, digest, offset } => {
                Ok(self.hub.preview(&id, &digest, offset)?)
            }
            Call::DownloadHub {
                id,
                digest,
                historical,
            } => {
                self.hub.check(Some(crate::hub::Selection {
                    id,
                    digest,
                    historical,
                }))?;
                Ok(self.hub.status())
            }
            Call::ExtensionUpdates => Ok(self.extensions.status()),
            Call::CheckExtensions => {
                self.extensions.check()?;
                Ok(self.extensions.status())
            }
            Call::DownloadExtensions { scope_id, digests } => {
                check_scope(&scope_id, false)?;
                self.extensions.download(&scope_id, &digests, false)?;
                Ok(self.extensions.status())
            }
            Call::DownloadRecommended { digests } => {
                check_scope("host", false)?;
                self.extensions.download("host", &digests, true)?;
                Ok(self.extensions.status())
            }
            Call::ApplicationBadge { builtin_actions } => {
                // Only the selected Host shell can report supervisor support.
                // This permits checking the feed, never installing a release.
                if self.updates.is_none() && builtin_actions.iter().any(|a| a == APPLICATION_UPDATE)
                {
                    self.updates = updates::configured();
                }
                Ok(self
                    .updates
                    .as_ref()
                    .map_or(Value::Null, updates::Updates::badge))
            }
            Call::CheckApplicationUpdate { channel } => {
                if let Some(updates) = &mut self.updates {
                    updates.check(channel, host::monotonic_millis().map_err(error)?)?;
                } else {
                    updates::save_channel(&channel.ok_or("unavailable")?)?;
                }
                Ok(Value::Null)
            }
            Call::InstallApplicationUpdate { ref digest }
            | Call::DismissApplicationUpdate { ref digest } => {
                let install = matches!(call, Call::InstallApplicationUpdate { .. });
                if install && !runtime_policy::native_action_available(APPLICATION_UPDATE) {
                    return Err("access-denied".into());
                }
                self.updates
                    .as_mut()
                    .ok_or("unavailable")?
                    .choose(digest, install)?;
                Ok(Value::Null)
            }
            Call::UpdateApplication { digest } => {
                if self.updates.as_ref().is_some_and(|s| !s.idle()) {
                    return Err("busy".into());
                }
                let ticket = runtime_policy::begin_native_action(
                    APPLICATION_UPDATE,
                    &json!(digest).to_string(),
                )
                .map_err(error)?;
                self.application_update = Some((ticket, None));
                Ok(json!(ticket.to_string()))
            }
            Call::PollApplicationUpdate { ticket } => {
                let id = counter(&ticket)?;
                let (_, response) = self
                    .application_update
                    .as_ref()
                    .filter(|(t, _)| *t == id)
                    .ok_or("invalid-request")?;
                Ok(response.clone().unwrap_or(Value::Null))
            }
            Call::Settings => {
                let value = preferences::get("auto-cleanup").map_err(error)?;
                let host_scope = context.world_id.is_none();
                let hub_statistics = host_scope && social::enabled();
                let hub_missing_access = if hub_statistics {
                    scoped_runtime_policy::list_components("host")
                        .unwrap_or_default()
                        .into_iter()
                        .find(|policy| {
                            policy.instance_id == context.principal.instance_id
                                && policy.component_id == context.principal.component_id
                        })
                        .map(|policy| {
                            ["websocket-connect", "component-secret"]
                                .into_iter()
                                .filter(|permission| {
                                    !policy.granted.iter().any(|grant| grant == *permission)
                                })
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default()
                } else {
                    vec![]
                };
                Ok(json!({
                    "channel":updates::selected_channel(),
                    "updates":self.updates.as_ref().map(updates::Updates::status),
                    "autoCleanup":value.as_deref()!=Some("false"),
                    "cleanupAvailable":host_scope,
                    "hubStatistics":hub_statistics,
                    "hubMissingAccess":hub_missing_access
                }))
            }
            Call::SetHubStatistics { enabled } => {
                self.social.set_enabled(enabled)?;
                Ok(Value::Null)
            }
            Call::RetryHubSync => {
                if social::enabled() {
                    self.social.retry();
                }
                Ok(Value::Null)
            }
            Call::SetHubLike { id, enabled } => {
                if !self.hub.contains(&id) {
                    return Err("stale-release".into());
                }
                self.social.like(id, enabled)?;
                Ok(Value::Null)
            }
            Call::SetAutoCleanup { enabled } => {
                preferences::set("auto-cleanup", if enabled { "true" } else { "false" })
                    .map_err(error)?;
                self.cleanup_cursor = None;
                self.cleanup_seen.clear();
                self.cleanup_pending.clear();
                self.cleanup_at = 0;
                Ok(Value::Null)
            }
            Call::ReadmeImage { digest, path } => {
                let descriptor =
                    artifact_store::read_rtw_file(&digest, "package-presentation.json", 16 * 1024)
                        .map_err(error)?;
                let Some(readme) =
                    rintawa_package_manager::presentation::readme_descriptor(&descriptor)
                else {
                    return Ok(Value::Null);
                };
                let Some(path) = crate::presentation::readme_image_path(&readme, &path) else {
                    return Ok(Value::Null);
                };
                let bytes = match artifact_store::read_rtw_file(&digest, &path, 256 * 1024) {
                    Ok(bytes) => bytes,
                    Err(artifact_store::FileError::Unavailable) => return Err("unavailable".into()),
                    Err(_) => return Ok(Value::Null),
                };
                let Some(media) = crate::presentation::image_type(&bytes) else {
                    return Ok(Value::Null);
                };
                let asset = asset_store::import_asset(&bytes, media).map_err(error)?;
                Ok(
                    json!({"digest":asset.digest,"size":asset.size.to_string(),"mediaType":asset.media_type}),
                )
            }

            Call::Presentation { digest } => {
                let presentation = (|| {
                    let bytes = artifact_store::read_rtw_file(
                        &digest,
                        "package-presentation.json",
                        16 * 1024,
                    )
                    .ok()?;
                    let (path, rendering) = crate::presentation::icon_descriptor(&bytes)?;
                    let bytes = artifact_store::read_rtw_file(&digest, &path, 256 * 1024).ok()?;
                    let media = crate::presentation::image_type(&bytes)?;
                    let asset = asset_store::import_asset(&bytes, media).ok()?;
                    Some(
                        json!({"reference":{"digest":asset.digest,"size":asset.size.to_string(),"mediaType":asset.media_type},"rendering":rendering}),
                    )
                })();
                Ok(presentation.unwrap_or(Value::Null))
            }
            Call::Details { digest } => {
                let descriptor = match artifact_store::read_rtw_file(
                    &digest,
                    "package-presentation.json",
                    16 * 1024,
                ) {
                    Ok(bytes) => bytes,
                    Err(artifact_store::FileError::Unavailable) => return Err("unavailable".into()),
                    Err(_) => return Ok(Value::Null),
                };
                let metadata = serde_json::from_slice::<Value>(&descriptor)
                    .ok()
                    .and_then(|v| v.get("metadata").cloned())
                    .unwrap_or(Value::Null);
                let readme =
                    match rintawa_package_manager::presentation::readme_descriptor(&descriptor) {
                        Some(path) => {
                            match artifact_store::read_rtw_file(&digest, &path, 32 * 1024) {
                                Ok(bytes) => String::from_utf8(bytes).ok(),
                                Err(artifact_store::FileError::Unavailable) => {
                                    return Err("unavailable".into());
                                }
                                Err(_) => None,
                            }
                        }
                        None => None,
                    };
                let mut value = json!({"metadata":metadata,"readme":readme});
                if serde_json::to_vec(&value).map_err(error)?.len() > 56 * 1024 {
                    value["readme"] = Value::Null;
                }
                Ok(value)
            }

            Call::Describe => {
                if context.world_id.is_some() {
                    return Ok(
                        json!({"worlds":[],"baselineStatus":null,"ownScope":context.scope_id}),
                    );
                }
                let status = composition::baseline_status().map_err(error)?;
                Ok(
                    json!({"channel":updates::selected_channel(),"applicationUpdate":runtime_policy::native_action_available(APPLICATION_UPDATE),"worlds":world_rows()?,"baselineStatus":status.map(|change| json!({"message":change.message,"restartToken":change.restart_token}))}),
                )
            }
            Call::ConfirmBaselineRestart { token } => {
                composition::confirm_baseline_restart(&token).map_err(error)?;
                Ok(Value::Null)
            }
            Call::Inventory { after } => {
                let rows =
                    artifact_store::list_rtw(after.as_deref(), INVENTORY_PAGE).map_err(error)?;
                let next = if rows.len() == INVENTORY_PAGE as usize {
                    rows.last().map(|r| r.key.clone())
                } else {
                    None
                };
                let receipts = hub::receipts()?;
                let items=rows.into_iter().map(|row| json!({"hubId":row.digest.as_ref().and_then(|d|receipts.get(d)),"digest":row.digest.unwrap_or(row.key),"content":row.content,"name":row.name.or_else(||row.content.clone()).unwrap_or_else(||"Invalid archive".into()),"version":row.version,"subject":row.subject,"error":row.error})).collect::<Vec<_>>();
                Ok(json!({"items":items,"next":next}))
            }
            Call::ExecutionRequirements { scope_id } => {
                check_scope(&scope_id, false)?;
                let requirements =
                    scoped_composition::list_execution_requirements(&scope_id).map_err(error)?;
                Ok(Value::Array(
                    requirements
                        .into_iter()
                        .map(|r| {
                            json!({
                                "artifact":r.artifact,"componentId":r.component_id,"target":r.target
                            })
                        })
                        .collect(),
                ))
            }
            Call::Selections { scope_id } => {
                check_scope(&scope_id, false)?;
                let activations = scoped_composition::list_activations(&scope_id).map_err(error)?;
                let roles = if scope_id == "host" {
                    selected_host_roles()
                } else {
                    BTreeMap::new()
                };
                if scope_id == "host" {
                    let active: BTreeSet<_> =
                        activations.iter().map(|a| a.digest.as_str()).collect();
                    self.declared_roles
                        .retain(|digest, _| active.contains(digest.as_str()));
                }
                let rows = activations
                    .into_iter()
                    .map(|activation| {
                        let important = if scope_id == "host" {
                            let digest = &activation.digest;
                            let mut retry = false;
                            let declared = self
                                .declared_roles
                                .entry(digest.clone())
                                .or_insert_with(|| {
                                    crate::important::declared_roles(|path, limit| {
                                        match artifact_store::read_rtw_file(digest, path, limit) {
                                            Ok(bytes) => Some(bytes),
                                            Err(artifact_store::FileError::NotFound) => None,
                                            Err(_) => {
                                                retry = true;
                                                None
                                            }
                                        }
                                    })
                                });
                            let labels = crate::important::important_roles(
                                declared,
                                roles
                                    .get(&activation.instance_id)
                                    .map(Vec::as_slice)
                                    .unwrap_or_default(),
                            );
                            if retry {
                                self.declared_roles.remove(digest);
                            }
                            labels
                        } else {
                            Vec::new()
                        };
                        let mut row = selection(activation);
                        row["important"] = json!(important);
                        row
                    })
                    .collect::<Vec<_>>();
                Ok(json!(rows))
            }
            Call::Inspect { digest } => {
                let info = runtime_policy::inspect_artifact(&digest).map_err(error)?;
                Ok(
                    json!({"subject":info.subject,"name":info.name,"version":info.version,"components":info.components.into_iter().map(|c|json!({"componentId":c.component_id,"requested":c.requested})).collect::<Vec<_>>()}),
                )
            }
            Call::RuntimeGrants { scope_id } => {
                // General can preview grants before the shell stops running Worlds.
                check_scope(
                    &scope_id,
                    runtime_context::current()
                        .map_err(error)?
                        .world_id
                        .is_some(),
                )?;
                let rows = scoped_runtime_policy::list_components(&scope_id).map_err(error)?;
                Ok(Value::Array(rows.into_iter().filter(|c| !c.granted.is_empty()).map(|c|
                    json!({"instanceId":c.instance_id,"componentId":c.component_id,"granted":c.granted})
                ).collect()))
            }
            Call::SetEnabled {
                scope_id,
                subject,
                slot,
                enabled,
            } => {
                check_scope(&scope_id, true)?;
                scoped_composition::set_enabled(&scope_id, &subject, slot.as_deref(), enabled)
                    .map_err(error)?;
                Ok(Value::Null)
            }
            Call::Remove {
                scope_id,
                subject,
                slot,
            } => {
                check_scope(&scope_id, true)?;
                scoped_composition::remove_activation(&scope_id, &subject, slot.as_deref())
                    .map_err(error)?;
                Ok(Value::Null)
            }
            Call::BeginUpload { size } => self.begin_transfer(owner, || {
                world_sessions::begin_package_upload(counter(&size)?).map_err(error)
            }),
            Call::BeginTemplateReview { digest } => self.begin_transfer(owner, || {
                world_sessions::begin_template_metadata(&world_sessions::TemplateMetadata::Review(
                    digest,
                ))
                .map_err(error)
            }),
            Call::BeginTemplateDescriptor { digest } => self.begin_transfer(owner, || {
                world_sessions::begin_template_metadata(
                    &world_sessions::TemplateMetadata::Descriptor(digest),
                )
                .map_err(error)
            }),
            Call::Read {
                handle,
                offset,
                maximum_bytes,
            } => {
                let h = self.transfer(&handle, owner)?;
                let bytes =
                    world_sessions::read_package_transfer(h, counter(&offset)?, maximum_bytes)
                        .map_err(error)?;
                Ok(json!(STANDARD.encode(bytes)))
            }
            Call::AppendUpload {
                handle,
                offset,
                bytes,
            } => {
                let h = self.transfer(&handle, owner)?;
                let bytes = STANDARD.decode(bytes).map_err(|_| "invalid-request")?;
                if bytes.len() > 32768 {
                    return Err("message-too-large".into());
                }
                Ok(json!(
                    world_sessions::append_package_upload(h, counter(&offset)?, &bytes)
                        .map_err(error)?
                        .to_string()
                ))
            }
            Call::FinishUpload { handle } => {
                let h = self.transfer(&handle, owner)?;
                world_sessions::finish_package_upload(h).map_err(error)?;
                Ok(Value::Null)
            }
            Call::Status { handle } => {
                let h = self.transfer(&handle, owner)?;
                Ok(
                    match world_sessions::poll_package_transfer(h).map_err(error)? {
                        world_sessions::TransferStatus::Uploading(written) => {
                            json!({"status":"uploading","written":written.to_string()})
                        }
                        world_sessions::TransferStatus::Pending => json!({"status":"pending"}),
                        world_sessions::TransferStatus::Installed(digest) => {
                            json!({"status":"installed","digest":digest})
                        }
                        world_sessions::TransferStatus::Failed(reason) => {
                            json!({"status":"failed","reason":reason})
                        }
                        world_sessions::TransferStatus::Download(size) => {
                            json!({"status":"download","size":size.to_string()})
                        }
                    },
                )
            }
            Call::Close { handle } => {
                let h = self.transfer(&handle, owner)?;
                world_sessions::close_package_transfer(h).map_err(error)?;
                self.transfers.remove(&handle);
                Ok(Value::Null)
            }
        }
    }
}
export!(Manager);
