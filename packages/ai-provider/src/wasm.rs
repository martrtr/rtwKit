//! World-scoped bounded HTTP/SSE adapter. No World writes during generation.
use crate::model::{self, Catalog, Config, Connection, Template};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{http_request, preferences, registration, runtime_tasks, secrets};
use rintawa_ai_provider::{
    OpenAiStreamDecoder,
    model_catalog::{
        MAX_MODEL_CATALOG_BYTES, ModelProbe, ModelProbeError, ModelProbeEvent, ModelProbeStep,
    },
};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations};
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use rintawa_inference_contracts::{InferenceChunk, InferenceRequest};
use serde::Deserialize;
use serde_json::{Value, json};
use std::cell::RefCell;
use uuid::Uuid;
const CONTRACT: &str = "rintawa.inference.text";
const POINT: &str = "rintawa/ai-provider/v1";
struct Http {
    handle: u64,
    connection_id: Uuid,
    class: GenerationClass,
    rate_limit_delay: Option<u64>,
    decoder: OpenAiStreamDecoder,
    text: String,
    model: String,
    ok: bool,
    started_at: Option<u64>,
    first_content_at: Option<u64>,
}
impl Http {
    fn log_terminal(&self, result: &ResultValue) {
        let (label, code) = match result {
            ResultValue::Completed { .. } => ("completed", None),
            ResultValue::Failed { reason, .. } => ("failed", Some(reason.as_str())),
            _ => return,
        };
        host::log(
            host::LogLevel::Info,
            &format!(
                "Inference {label}: {}",
                json!({
                    "reason":code,"usage":result.usage(),"model":self.model,
                    "firstContentMillis":self.first_content_at.zip(self.started_at).map(|(end,start)|end.saturating_sub(start)),
                    "elapsedMillis":host::monotonic_millis().ok().zip(self.started_at).map(|(end,start)|end.saturating_sub(start))
                })
            ),
        );
    }
}
struct Probe {
    handle: u64,
    decoder: ModelProbe,
    owner: Caller,
}
enum Work {
    Unstarted,
    Http(Box<Http>),
    Models(Probe),
    World(u64),
}
use crate::generation::{Choice, ResultValue, Terminal};
use rintawa_inference_contracts::execution::GenerationClass;
#[path = "execution.rs"]
mod execution;
#[path = "instance_policy.rs"]
mod instance_policy;
#[derive(Default)]
struct State {
    replies: replies::Replies,
    task: Option<u64>,
    declaration: Option<u64>,
    creation_declaration: Option<u64>,
    execution_declaration: Option<u64>,
    now: u64,
    rate_limits: crate::generation::RateLimits,
    schedule: crate::generation::Schedule,
    operations: Operations<Work, Terminal>,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
struct Provider;
#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Call {
    Describe,
    AddConnection {
        id: Option<Uuid>,
        #[serde(default)]
        local_only: bool,
        label: String,
        template: Template,
        config: Config,
    },
    EditConnection {
        id: Option<Uuid>,
        expected: Connection,
        label: String,
        template: Template,
        config: Config,
    },
    DeleteConnection {
        expected: Connection,
    },
    SetDefault {
        expected: Connection,
        expected_default: Option<Uuid>,
    },
    BeginModels {
        config: Config,
        expected: Option<Connection>,
        api_key: Option<String>,
    },
    BeginSetInstanceDefault {
        #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
        expected_revision: Option<String>,
        #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
        model_choice: Option<Choice>,
    },
    Status {
        operation: String,
    },
    Cancel {
        operation: String,
    },
    Release {
        operation: String,
    },
}
fn same(a: &runtime_context::Principal, b: &runtime_context::Principal) -> bool {
    a.instance_id == b.instance_id
        && a.component_id == b.component_id
        && a.activation == b.activation
}
fn selected(contract: &str) -> Option<runtime_context::Principal> {
    let p = runtime_context::selected_providers(contract, 1).ok()?;
    if p.len() == 1 {
        p.into_iter().next()
    } else {
        None
    }
}
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn load_partition(local: bool) -> Result<(Catalog, Option<String>), &'static str> {
    let value = (if local {
        preferences::read_local_published_preference()
    } else {
        preferences::read_published_preference()
    })
    .map_err(|e| match e {
        preferences::PublishedError::PermissionDenied => "shared-connections-permission-required",
        _ => "shared-connections-unavailable",
    })?;
    let catalog = value
        .as_deref()
        .map(serde_json::from_str::<Catalog>)
        .transpose()
        .map_err(|_| "invalid-configuration")?
        .unwrap_or_default();
    if catalog.connections.iter().any(|c| c.local_only != local) {
        return Err("invalid-configuration");
    }
    catalog.validate()?;
    Ok((catalog, value))
}
fn catalog() -> Result<Catalog, &'static str> {
    let merged = Catalog::visible(load_partition(false)?.0, load_partition(true)?.0);
    merged.validate_visible()?;
    Ok(merged)
}
fn save_catalog(
    local: bool,
    catalog: &Catalog,
    previous: Option<&str>,
) -> Result<(), &'static str> {
    catalog.validate()?;
    let value = serde_json::to_string(catalog).map_err(|_| "invalid-configuration")?;
    (if local {
        preferences::compare_exchange_local_published_preference(previous, Some(&value))
    } else {
        preferences::compare_exchange_published_preference(previous, Some(&value))
    })
    .map_err(|error| match error {
        preferences::PublishedWriteError::Conflict => "configuration-changed",
        preferences::PublishedWriteError::PermissionDenied => {
            "shared-settings-write-permission-required"
        }
        preferences::PublishedWriteError::AccessNotActive => "access-not-active",
        preferences::PublishedWriteError::MessageTooLarge
        | preferences::PublishedWriteError::QuotaExceeded => "limit-exceeded",
        preferences::PublishedWriteError::Unavailable => "configuration-write-unknown",
    })?;
    // Publish only into this activation's transport scope after the canonical CAS.
    // Other Worlds discover this catalog change through authoritative reconciliation.
    let _ = transport::publish(
        "rintawa/ai/connections-changed/v1",
        br#"{"v":1,"resource":null}"#,
    );
    Ok(())
}
fn new_connection_id() -> Result<Uuid, &'static str> {
    let bytes: [u8; 16] = host::random_bytes(16)
        .map_err(|_| "unavailable")?
        .try_into()
        .map_err(|_| "unavailable")?;
    Ok(Uuid::from_bytes(bytes))
}
fn api_key(connection: &Connection) -> Result<String, &'static str> {
    let value = secrets::read(&connection.secret_path()).map_err(|error| match error {
        secrets::Error::AccessDenied => "secret-read-permission-required",
        secrets::Error::Unavailable => "credential-store-unavailable",
        _ => "credentials-required",
    })?;
    if !model::valid_key(&value) {
        return Err("credentials-required");
    }
    Ok(value)
}
fn answer(result: Result<Value, &str>) -> Vec<u8> {
    let value = match result {
        Ok(v) => json!({"ok":true,"value":v}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    };
    match serde_json::to_vec(&value) {
        Ok(b) if b.len() <= 64 * 1024 => b,
        _ => br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec(),
    }
}
fn failed(reason: &str) -> ResultValue {
    ResultValue::Failed {
        reason: reason.into(),
        text: None,
        usage: None,
    }
}
impl exports::rintawa::engine::guest::Guest for Provider {
    fn register() {
        instance_policy::register();
        registration::define_contract(
            CONTRACT,
            rintawa_inference_contracts::INFERENCE_CONTRACT_VERSION,
            registration::ResolutionPolicy::Single,
        )
        .expect("inference contract");
        registration::provide_contract(
            CONTRACT,
            rintawa_inference_contracts::INFERENCE_CONTRACT_VERSION,
            &[],
        )
        .expect("provider");
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(runtime_tasks::spawn_transport_pump(10).expect("background-task"));
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::task_handler::Guest for Provider {
    fn on_task(handle: u64) {
        let Ok(context) = runtime_context::current() else {
            return;
        };
        let Ok(now) = host::monotonic_millis() else {
            return;
        };
        STATE.with_borrow_mut(|s| {
            s.now=now;
            s.rate_limits.expire(now);
            s.operations.retain_terminal(|r|r.expires>now);
            if s.task != Some(handle) {
                return;
            }
            for id in s.operations.pending_ids() {
                let (outcome, cooldown, foreground) = {
                    let work = s.operations.work_mut(&id).unwrap();
                    let outcome = poll(work);
                    let cooldown = match (&outcome, &*work) {
                        (Some(_), Work::Http(h)) => h.rate_limit_delay.map(|delay| (h.connection_id, delay)),
                        _ => None,
                    };
                    let foreground = match (&outcome, &*work) {
                        (Some(_), Work::Http(h)) if h.class == GenerationClass::Interactive => Some((h.connection_id, now.saturating_sub(h.started_at.unwrap_or(now)))),
                        _ => None,
                    };
                    (outcome, cooldown, foreground)
                };
                if let Some((connection, elapsed)) = foreground { s.schedule.foreground_finished(connection, now, elapsed); }
                if let Some((connection, delay)) = cooldown {
                    s.rate_limits.note(connection, now, delay);
                }
                if let Some(result) = outcome {
                    if let ResultValue::Failed { reason, .. } = &result {
                        host::log(host::LogLevel::Warn, &format!("AI provider operation failed: {reason}"));
                    }
                    let _ = s.operations.finish(&id, Terminal::new(result,now));
                }
            }
            if context.world_id.is_none() {
                if s.creation_declaration.is_none() {
                    s.creation_declaration = transport::declare_polled("rintawa/world-creation/permissions/v1").ok();
                }
                if let Some(declaration) = s.creation_declaration {
                    for _ in 0..4 {
                        if !s.replies.flush(){break}
                        let Ok(Some(q)) = transport::next_query(declaration) else { break; };
                        let permitted = selected("rintawa.host.shell").is_some_and(|p| same(&p, &q.caller));
                        let describe = serde_json::from_slice::<Value>(&q.payload).ok() == Some(json!({"method":"describe"}));
                        let response = if permitted && describe {
                            load_partition(false).ok().and_then(|(catalog, _)| {
                                let mut origins = std::collections::BTreeSet::new();
                                for connection in &catalog.connections {
                                    let url = url::Url::parse(&connection.config.canonical_url().ok()?).ok()?;
                                    if url.scheme() == "http" { origins.insert(url.origin().ascii_serialization()); }
                                }
                                serde_json::to_vec(&json!({"componentId":"backend","label":"Ai Provider connections","httpOrigins":origins,"secretRead":[]})).ok()
                            })
                        } else { None };
                        if !s.replies.send(q.handle,response.as_deref()){break}
                    }
                }
            }
            s.execution_tick(&context);
            let declaration = match s.declaration {
                Some(d) => d,
                None => match transport::declare_polled(POINT) {
                    Ok(d) => {
                        s.declaration = Some(d);
                        d
                    }
                    Err(_) => return,
                },
            };
            for _ in 0..4 {
                if !s.replies.flush(){break}
                let q = match transport::next_query(declaration) {
                    Ok(Some(q)) => q,
                    _ => break,
                };
                let response = answer(s.dispatch(&context, &q.caller, &q.payload));
                if !s.replies.send(q.handle,Some(&response)){break}
            }
        });
    }
}
impl State {
    fn begin(
        &mut self,
        who: Caller,
        ids: Vec<String>,
        start: impl FnOnce() -> Result<Work, &'static str>,
    ) -> Result<Value, &'static str> {
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        self.operations
            .admit(token.clone(), who.clone(), Work::Unstarted)
            .map_err(|_| "limit-exceeded")?;
        match start() {
            Ok(work) => *self.operations.work_mut(&token).unwrap() = work,
            Err(error) => {
                let _ = self.operations.release(&token, &who);
                let _ = self
                    .operations
                    .finish(&token, Terminal::new(failed(error), self.now));
                return Err(error);
            }
        }
        Ok(json!({"status":"pending","operation":token,"itemIds":ids}))
    }
    fn dispatch(
        &mut self,
        context: &runtime_context::Context,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        if bytes.len() > 64 * 1024 {
            return Err("message-too-large");
        }
        let raw: Value = rintawa_execution_contracts::decode(bytes)?;
        if let Some(Value::String(id)) = raw.get("expected").and_then(|v| v.get("id"))
            && !Uuid::parse_str(id).is_ok_and(|p| p.to_string() == *id)
        {
            return Err("invalid-request");
        }
        let call: Call = rintawa_execution_contracts::decode(bytes)?;
        let who = caller(p);
        let settings =
            p.instance_id == context.principal.instance_id && p.component_id == "settings";
        match call {
            Call::Describe => {
                let data = catalog();
                let instance_default = context
                    .world_id
                    .is_some()
                    .then(|| instance_policy::own_default(&context.principal))
                    .transpose()?;
                let info = data.as_ref().map_err(|e| *e).and_then(|catalog| {
                    crate::generation::resolve(
                        catalog,
                        None,
                        instance_default
                            .as_ref()
                            .and_then(|(_, choice)| choice.as_ref()),
                    )
                });
                let mut value = json!({"ready":info.is_ok(),"reason":info.err()});
                if settings {
                    value["worldId"] = json!(context.world_id);
                    value["instanceId"] = json!(context.principal.instance_id);
                    value["connections"] = json!(data.as_ref().map(|c| &c.connections).ok());
                    value["defaultConnectionId"] =
                        json!(data.as_ref().ok().and_then(|c| c.default_connection_id));
                    value["catalogError"] = json!(data.err());
                    if let Some((revision, model_choice)) = instance_default {
                        value["instanceDefault"] =
                            json!({"revision":revision,"modelChoice":model_choice});
                    }
                }
                Ok(value)
            }
            Call::Status { operation } => match self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
            {
                None => Ok(match self.operations.work_mut(&operation) {
                    Some(Work::Http(work)) => json!({"status":"pending","text":work.text}),
                    _ => json!({"status":"pending"}),
                }),
                Some(v) => serde_json::to_value(&v.result).map_err(|_| "unavailable"),
            },
            Call::Cancel { operation } => {
                if let Some(result) = self
                    .operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?
                {
                    return serde_json::to_value(&result.result).map_err(|_| "unavailable");
                }
                match self.operations.work_mut(&operation) {
                    Some(Work::Http(work)) => {
                        let _ = http_request::close(work.handle);
                        if work.class == GenerationClass::Interactive {
                            self.schedule.foreground_finished(
                                work.connection_id,
                                self.now,
                                self.now.saturating_sub(work.started_at.unwrap_or(self.now)),
                            );
                        }
                    }
                    Some(Work::Models(work)) => {
                        let _ = http_request::close(work.handle);
                    }
                    Some(Work::World(_)) => return Ok(json!({"status":"pending"})),
                    _ => {}
                }
                // The native worker retains its global permit until its blocking
                // read retires. Releasing this observer cannot bypass that quota.
                self.operations
                    .finish(&operation, Terminal::new(failed("cancelled"), self.now))
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({"status":"failed","reason":"cancelled"}))
            }
            Call::Release { operation } => {
                // Diagnostics are read-only: explicit release can close them immediately.
                // Generation retains the existing accepted-work semantics.
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                let probe = if let Some(Work::Models(p)) = self.operations.work_mut(&operation) {
                    let _ = http_request::close(p.handle);
                    true
                } else {
                    false
                };
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if probe {
                    let _ = self.operations.finish(
                        &operation,
                        Terminal::new(failed("probe-released"), self.now),
                    );
                }
                Ok(Value::Null)
            }
            Call::AddConnection {
                id,
                local_only,
                label,
                template,
                config,
            } => {
                if !settings {
                    return Err("access-denied");
                }
                let (mut c, previous) = load_partition(local_only)?;
                if c.connections.len() >= 16 {
                    return Err("limit-exceeded");
                }
                let connection = Connection {
                    id: match id {
                        Some(id) if !id.is_nil() => id,
                        Some(_) => return Err("invalid-configuration"),
                        None => new_connection_id()?,
                    },
                    local_only,
                    label,
                    template,
                    config,
                };
                if catalog()?.connections.iter().any(|v| v.id == connection.id) {
                    return Err("unavailable");
                }
                if c.connections.is_empty()
                    && (!local_only || catalog()?.default_connection_id.is_none())
                {
                    c.default_connection_id = Some(connection.id);
                }
                c.connections.push(connection.clone());
                save_catalog(local_only, &c, previous.as_deref())?;
                Ok(json!(connection))
            }
            Call::EditConnection {
                id: requested_id,
                expected,
                label,
                template,
                config,
            } => {
                if !settings {
                    return Err("access-denied");
                }
                let local_only = expected.local_only;
                let (mut c, previous) = load_partition(local_only)?;
                let index = c
                    .connections
                    .iter()
                    .position(|v| v == &expected)
                    .ok_or("configuration-changed")?;
                // Authentication is optional within one provider. Keep its identity
                // and saved-key collection when enabling or clearing the key; only
                // a different destination needs a new credential namespace.
                let changed_destination =
                    config.canonical_url()? != expected.config.canonical_url()?;
                let id = if changed_destination {
                    match requested_id {
                        Some(id) if !id.is_nil() && id != expected.id => id,
                        Some(_) => return Err("invalid-configuration"),
                        None => new_connection_id()?,
                    }
                } else {
                    expected.id
                };
                if changed_destination && catalog()?.connections.iter().any(|v| v.id == id) {
                    return Err("unavailable");
                }
                let connection = Connection {
                    id,
                    local_only,
                    label,
                    template,
                    config,
                };
                if c.default_connection_id == Some(expected.id) {
                    c.default_connection_id = Some(connection.id);
                }
                c.connections[index] = connection.clone();
                save_catalog(local_only, &c, previous.as_deref())?;
                Ok(json!(connection))
            }
            Call::DeleteConnection { expected } => {
                if !settings {
                    return Err("access-denied");
                }
                let local_only = expected.local_only;
                let (mut c, previous) = load_partition(local_only)?;
                let index = c
                    .connections
                    .iter()
                    .position(|v| v == &expected)
                    .ok_or("configuration-changed")?;
                c.connections.remove(index);
                if c.default_connection_id == Some(expected.id) {
                    c.default_connection_id = None;
                }
                save_catalog(local_only, &c, previous.as_deref())?;
                Ok(Value::Null)
            }
            Call::SetDefault {
                expected,
                expected_default,
            } => {
                if !settings {
                    return Err("access-denied");
                }
                let visible = catalog()?;
                if visible.default_connection_id != expected_default
                    || !visible.connections.contains(&expected)
                {
                    return Err("configuration-changed");
                }
                let local =
                    expected.local_only || load_partition(true)?.0.default_connection_id.is_some();
                let (mut c, previous) = load_partition(local)?;
                c.default_connection_id = Some(expected.id);
                save_catalog(local, &c, previous.as_deref())?;
                Ok(json!(expected))
            }
            Call::BeginModels {
                mut config,
                expected,
                api_key: draft_key,
            } => {
                if !settings {
                    return Err("access-denied");
                }
                if self.operations.len() >= 16 {
                    return Err("limit-exceeded");
                }
                for id in self.operations.pending_ids() {
                    if matches!(self.operations.work_mut(&id), Some(Work::Models(probe)) if probe.owner == who)
                    {
                        return Err("probe-busy");
                    }
                }
                // Discovery needs a destination, not a model selection.
                if config.model.trim().is_empty() {
                    config.model = "discovery".into();
                }
                config.validate()?;
                if let Some(key) = &draft_key
                    && (!config.requires_api_key || !model::valid_key(key))
                {
                    return Err("invalid-api-key");
                }
                let saved = if let Some(expected) = expected {
                    if !catalog()?.connections.contains(&expected) {
                        return Err("configuration-changed");
                    }
                    if draft_key.is_none()
                        && (config.canonical_url()? != expected.config.canonical_url()?
                            || config.requires_api_key != expected.config.requires_api_key)
                    {
                        return Err("save-connection-first");
                    }
                    Some(expected)
                } else {
                    if config.requires_api_key && draft_key.is_none() {
                        return Err("save-connection-first");
                    }
                    None
                };
                let mut headers = vec![http_request::Header {
                    name: "accept".into(),
                    value: "application/json".into(),
                }];
                if config.requires_api_key {
                    let key = match draft_key {
                        Some(key) => key,
                        None => api_key(saved.as_ref().ok_or("save-connection-first")?)?,
                    };
                    headers.push(http_request::Header {
                        name: "authorization".into(),
                        value: format!("Bearer {key}"),
                    });
                }
                let owner = who.clone();
                self.begin(who, vec![], || {
                    let handle = http_request::start(&http_request::Request {
                        method: "GET".into(),
                        url: config
                            .connection()
                            .model_catalog_url()
                            .map_err(|_| "invalid-configuration")?,
                        headers,
                        body: vec![],
                        max_response_bytes: MAX_MODEL_CATALOG_BYTES as u32,
                    })
                    .map_err(|e| match e {
                        http_request::Error::PermissionDenied
                        | http_request::Error::ForbiddenDestination => "http-permission-required",
                        _ => "http-unavailable",
                    })?;
                    Ok(Work::Models(Probe {
                        handle,
                        decoder: ModelProbe::new(),
                        owner,
                    }))
                })
            }
            Call::BeginSetInstanceDefault {
                expected_revision,
                model_choice,
            } => {
                if !settings || context.world_id.is_none() {
                    return Err("access-denied");
                }
                if model_choice.as_ref().is_some_and(|choice| !choice.valid()) {
                    return Err("invalid-defaults");
                }
                if let Some(choice) = model_choice.as_ref() {
                    let _ = crate::generation::resolve(&catalog()?, Some(choice), None)?;
                }
                self.begin(who, vec![], || {
                    let payload =
                        json!({"expectedRevision":expected_revision,"modelChoice":model_choice});
                    world_data::submit(instance_policy::SET_DEFAULT, &payload.to_string())
                        .map(Work::World)
                        .map_err(|_| "world-unavailable")
                })
            }
        }
    }
}
impl State {
    fn begin_generation(
        &mut self,
        context: &runtime_context::Context,
        p: &runtime_context::Principal,
        class: GenerationClass,
        input: crate::generation::GenerationInput,
    ) -> Result<Value, &'static str> {
        let crate::generation::GenerationInput {
            messages,
            model_choice,
            max_output_tokens,
            response_schema,
        } = input;
        let operation = class.operation();
        if context.world_id.is_none() || !instance_policy::permits(&context.principal, p, operation)
        {
            return Err("access-denied");
        }
        if class == GenerationClass::Background && self.operations.len() >= 15 {
            return Err("background-deferred");
        }
        if self.operations.len() >= 16 {
            return Err("limit-exceeded");
        }
        model::validate_messages(&messages)?;
        if let Some(schema) = &response_schema {
            rintawa_inference_contracts::validate_response_schema(schema)
                .map_err(|_| "invalid-response-schema")?;
        }
        let (_, default_choice) = instance_policy::own_default(&context.principal)?;
        let selected = crate::generation::resolve(
            &catalog()?,
            model_choice.as_ref(),
            default_choice.as_ref(),
        )?;
        if self.rate_limits.blocked(selected.id, self.now) {
            // Explicitly not submitted: no queued HTTP request, no secret
            // read and no automatic replay of the previous generation.
            return Err("provider-cooldown");
        }
        let connection_id = selected.id;
        if class == GenerationClass::Background {
            let active = self.operations.pending_ids().into_iter().any(|token| matches!(self.operations.work_mut(&token), Some(Work::Http(h)) if h.connection_id == connection_id));
            if !self
                .schedule
                .background_ready(connection_id, self.now, active)
            {
                return Err("background-deferred");
            }
        }
        let config = selected.config.clone();
        let connection = config.connection();
        let request = InferenceRequest::Generate {
            model: None,
            messages,
            max_output_tokens: Some(crate::generation::effective_output_limit(
                config.max_output_tokens,
                max_output_tokens,
            )?),
            temperature: Some(config.temperature),
            response_schema,
        };
        let body = selected.generation_body(&request)?;
        if body.len() > 60 * 1024 {
            return Err("prompt-too-large");
        }
        let mut headers = vec![
            http_request::Header {
                name: "content-type".into(),
                value: "application/json".into(),
            },
            http_request::Header {
                name: "accept".into(),
                value: "text/event-stream".into(),
            },
        ];
        if config.requires_api_key {
            let key = api_key(&selected)?;
            headers.push(http_request::Header {
                name: "authorization".into(),
                value: format!("Bearer {key}"),
            });
        }
        let result = self.begin(caller(p), vec![], || {
            let handle = http_request::start_with_timeout(
                &http_request::Request {
                    method: "POST".into(),
                    url: connection
                        .chat_completions_url()
                        .map_err(|_| "invalid-configuration")?,
                    headers,
                    body,
                    max_response_bytes: 256 * 1024,
                },
                config.request_timeout_seconds * 1000,
            )
            .map_err(|e| match e {
                http_request::Error::PermissionDenied
                | http_request::Error::ForbiddenDestination => "http-permission-required",
                _ => "http-unavailable",
            })?;
            Ok(Work::Http(Box::new(Http {
                handle,
                connection_id,
                class,
                rate_limit_delay: None,
                decoder: OpenAiStreamDecoder::default(),
                text: String::new(),
                model: config.model,
                ok: false,
                started_at: host::monotonic_millis().ok(),
                first_content_at: None,
            })))
        });
        if result.is_ok() && class == GenerationClass::Background {
            self.schedule.background_admitted(connection_id);
        }
        result
    }
}
fn poll(work: &mut Work) -> Option<ResultValue> {
    match work {
        Work::Unstarted => Some(failed("unavailable")),
        Work::World(ticket) => match world_data::poll(*ticket) {
            Ok(world_data::TicketStatus::Pending) => None,
            Ok(world_data::TicketStatus::Committed) => {
                let _ = world_data::close(*ticket);
                Some(ResultValue::Saved { item_ids: vec![] })
            }
            Ok(world_data::TicketStatus::Failed(reason)) => {
                let _ = world_data::close(*ticket);
                Some(failed(&reason))
            }
            Err(_) => {
                let _ = world_data::close(*ticket);
                Some(ResultValue::Unknown { item_ids: vec![] })
            }
        },
        Work::Models(probe) => {
            for _ in 0..4 {
                let step = match http_request::poll(probe.handle, 8192) {
                    Ok(http_request::Event::Pending) => return None,
                    Ok(http_request::Event::Response(head)) => probe
                        .decoder
                        .advance(ModelProbeEvent::Response(head.status)),
                    Ok(http_request::Event::Data(bytes)) => {
                        probe.decoder.advance(ModelProbeEvent::Data(&bytes))
                    }
                    Ok(http_request::Event::Completed) => {
                        probe.decoder.advance(ModelProbeEvent::Completed)
                    }
                    Ok(http_request::Event::Failed(http_request::Error::Timeout)) => {
                        probe.decoder.timeout()
                    }
                    Ok(http_request::Event::Failed(http_request::Error::ResponseTooLarge)) => {
                        let _ = http_request::close(probe.handle);
                        return Some(failed("model-list-too-large"));
                    }
                    Ok(http_request::Event::Failed(_)) | Err(_) => {
                        probe.decoder.advance(ModelProbeEvent::Failed)
                    }
                };
                if let ModelProbeStep::Finished(result) = step {
                    let _ = http_request::close(probe.handle);
                    return Some(match result {
                        Ok(catalog) => ResultValue::Models {
                            models: catalog.models,
                            omitted: catalog.omitted,
                        },
                        Err(error) => failed(match error {
                            ModelProbeError::Transport => "http-failed",
                            ModelProbeError::Timeout => "http-timeout",
                            ModelProbeError::Unauthorized => "credentials-rejected",
                            ModelProbeError::Unavailable => "http-unavailable",
                            ModelProbeError::RateLimited => "rate-limited",
                            ModelProbeError::HttpStatus => "model-http-status",
                            ModelProbeError::InvalidResponse => "invalid-model-list",
                            ModelProbeError::LimitExceeded => "model-list-too-large",
                        }),
                    });
                }
            }
            None
        }
        Work::Http(h) => {
            let mut terminal_usage = None;
            let result = (|| {
                for _ in 0..4 {
                    match http_request::poll(h.handle, 8192) {
                        Ok(http_request::Event::Pending) => return None,
                        Ok(http_request::Event::Response(head)) => {
                            if head.status != 200 {
                                if head.status == 429 {
                                    h.rate_limit_delay =
                                        Some(crate::generation::retry_after_millis(
                                            head.headers.iter().map(|header| {
                                                (header.name.as_str(), header.value.as_str())
                                            }),
                                        ));
                                }
                                return Some(failed(&format!("http-status-{}", head.status)));
                            }
                            h.ok = true;
                        }
                        Ok(http_request::Event::Data(bytes)) => {
                            if !h.ok {
                                return Some(failed("invalid-provider-stream"));
                            }
                            let chunks = match h.decoder.push(&bytes) {
                                Ok(v) => v,
                                Err(_) => return Some(failed("invalid-provider-stream")),
                            };
                            for InferenceChunk::TextDelta { text } in chunks {
                                if h.first_content_at.is_none() && !text.is_empty() {
                                    h.first_content_at = host::monotonic_millis().ok();
                                }
                                if h.text.len() + text.len() > 16 * 1024 {
                                    return Some(failed("answer-too-large"));
                                }
                                h.text.push_str(&text);
                            }
                            if serde_json::to_vec(
                                &json!({"ok":true,"value":{"status":"pending","text":h.text}}),
                            )
                            .map_or(true, |bytes| bytes.len() > 60 * 1024)
                            {
                                return Some(failed("answer-too-large"));
                            }
                        }
                        Ok(http_request::Event::Completed) => {
                            terminal_usage = h.decoder.reported_usage();
                            let finished = std::mem::take(&mut h.decoder).finish(&h.model);
                            let finished = match finished {
                                Ok(value) if h.ok => value,
                                _ => return Some(failed("incomplete-provider-stream")),
                            };
                            h.model = finished.model.clone();
                            if let Err(code) =
                                crate::generation::validate_finish(&finished.finish_reason)
                            {
                                return Some(failed(code));
                            }
                            if h.text.trim().is_empty() {
                                return Some(failed("empty-answer"));
                            }
                            let value = ResultValue::Completed {
                                text: std::mem::take(&mut h.text),
                                usage: finished.usage,
                            };
                            if serde_json::to_vec(&value).map_or(true, |b| b.len() > 60 * 1024) {
                                return Some(failed("answer-too-large"));
                            }
                            return Some(value);
                        }
                        Ok(http_request::Event::Failed(http_request::Error::Timeout)) => {
                            return Some(failed("http-timeout"));
                        }
                        Ok(http_request::Event::Failed(_)) | Err(_) => {
                            return Some(failed("http-failed"));
                        }
                    }
                }
                None
            })();
            let result = result.map(|value| {
                if let ResultValue::Failed { reason, .. } = value {
                    let usage = terminal_usage.or_else(|| h.decoder.reported_usage());
                    let retained = ResultValue::Failed {
                        reason: reason.clone(),
                        text: (h.ok && !h.text.trim().is_empty())
                            .then(|| std::mem::take(&mut h.text)),
                        usage,
                    };
                    if serde_json::to_vec(&json!({"ok":true,"value":&retained}))
                        .is_ok_and(|bytes| bytes.len() <= 60 * 1024)
                    {
                        retained
                    } else {
                        ResultValue::Failed {
                            reason,
                            text: None,
                            usage,
                        }
                    }
                } else {
                    value
                }
            });
            if let Some(result) = &result {
                h.log_terminal(result);
                let _ = http_request::close(h.handle);
            }
            result
        }
    }
}
rintawa_guest_sdk::domain::export!(Provider with_types_in rintawa_guest_sdk::domain);
