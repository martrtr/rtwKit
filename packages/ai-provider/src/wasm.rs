//! World-scoped bounded HTTP/SSE adapter. No World writes during generation.
use crate::model::{self, Catalog, Config, Connection, Template};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{
    http_request, preferences, registration, runtime_tasks, secrets, user_resources,
};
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
    decoder: ResponseDecoder,
    text: String,
    encoded_text_bytes: usize,
    model: String,
    ok: bool,
    started_at: Option<u64>,
    first_content_at: Option<u64>,
    context: Value,
}
const MAX_HTTP_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
enum ResponseDecoder {
    Stream(OpenAiStreamDecoder),
    Json(Vec<u8>),
}
impl ResponseDecoder {
    fn new(stream: bool) -> Self {
        if stream {
            Self::Stream(OpenAiStreamDecoder::default())
        } else {
            Self::Json(Vec::new())
        }
    }
    fn push(
        &mut self,
        bytes: &[u8],
    ) -> Result<Vec<InferenceChunk>, rintawa_ai_provider::ProviderError> {
        match self {
            Self::Stream(decoder) => decoder.push(bytes),
            Self::Json(buffer) => {
                if buffer.len().saturating_add(bytes.len()) > MAX_HTTP_RESPONSE_BYTES {
                    return Err(rintawa_ai_provider::ProviderError::LimitExceeded);
                }
                buffer.extend_from_slice(bytes);
                Ok(Vec::new())
            }
        }
    }
    fn reported_usage(&self) -> Option<rintawa_inference_contracts::InferenceUsage> {
        match self {
            Self::Stream(decoder) => decoder.reported_usage(),
            Self::Json(_) => None,
        }
    }
    fn finish(
        self,
        fallback: &str,
    ) -> Result<
        (
            rintawa_inference_contracts::InferenceCompleted,
            Option<String>,
        ),
        rintawa_ai_provider::ProviderError,
    > {
        match self {
            Self::Stream(decoder) => decoder.finish(fallback).map(|done| (done, None)),
            Self::Json(buffer) => rintawa_ai_provider::decode_chat_completion(&buffer, fallback)
                .map(|(done, text)| (done, Some(text))),
        }
    }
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
    cache: Option<model_cache::Target>,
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
#[path = "model_cache.rs"]
mod model_cache;
#[derive(Default)]
struct State {
    replies: replies::Replies,
    task: Option<u64>,
    declaration: Option<u64>,
    meter_declaration: Option<u64>,
    creation_declaration: Option<u64>,
    execution_declaration: Option<u64>,
    now: u64,
    rate_limits: crate::generation::RateLimits,
    schedule: crate::generation::Schedule,
    operations: Operations<Work, Terminal>,
    draft_models: model_cache::Drafts,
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
    ModelOptions {
        connection_id: Option<Uuid>,
        #[serde(default)]
        refresh: bool,
    },
    ActivePreset,
    GetPreset {
        id: Uuid,
    },
    ContextMeter,
    AddPreset {
        preset: crate::preset::Preset,
    },
    EditPreset {
        expected: crate::preset::SavedPreset,
        preset: crate::preset::Preset,
    },
    DeletePreset {
        expected: crate::preset::SavedPreset,
    },
    SetActivePreset {
        expected: Option<crate::preset::SavedPreset>,
        expected_active_preset_id: Option<Uuid>,
    },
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
    CachedModels {
        config: Config,
        expected: Connection,
    },
    CommitModelCache {
        expected: Connection,
    },
    BeginModels {
        config: Config,
        expected: Option<Connection>,
        api_key: Option<String>,
        draft_id: Option<Uuid>,
        draft_local_only: Option<bool>,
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
        .map(Catalog::decode_partition)
        .transpose()?
        .unwrap_or_default();
    if catalog.connections.iter().any(|c| c.local_only != local) {
        return Err("invalid-configuration");
    }
    if local
        && (!catalog.deleted_builtins.is_empty()
            || !catalog.presets.is_empty()
            || catalog.active_preset_id.is_some())
    {
        return Err("invalid-preset");
    }
    catalog.validate()?;
    Ok((catalog, value))
}
fn catalog() -> Result<Catalog, &'static str> {
    let merged = Catalog::visible(
        load_partition(false)?.0,
        load_partition(true)?.0,
        runtime_context::current()
            .map_err(|_| "unavailable")?
            .world_id
            .is_some(),
    );
    merged.validate_visible()?;
    Ok(merged)
}
fn context_meter(context: &runtime_context::Context) -> Result<Value, &'static str> {
    context_meter_for(context, &catalog()?, None)
}
fn context_meter_for(
    context: &runtime_context::Context,
    catalog: &Catalog,
    request_choice: Option<&Choice>,
) -> Result<Value, &'static str> {
    let choice = if context.world_id.is_some() {
        instance_policy::own_default(&context.principal)?.1
    } else {
        None
    };
    let connection = crate::generation::resolve(catalog, request_choice, choice.as_ref()).ok();
    let preset = catalog.active_preset().map(|v| &v.preset);
    Ok(json!({
        "contextTokens":preset.and_then(|v|v.context_tokens).unwrap_or(0),
        "responseTokens":preset.and_then(|v|v.response_tokens).or_else(||connection.as_ref().map(|c|c.config.max_output_tokens)).unwrap_or(0),
        "model":connection.as_ref().map(|c|&c.config.model)
    }))
}
fn preset_revision(preset: Option<&crate::preset::SavedPreset>) -> Option<String> {
    use sha2::{Digest, Sha256};
    preset.map(|p| {
        format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(p).expect("validated preset"))
        )
    })
}
fn prompt_resource_error(error: user_resources::Error) -> &'static str {
    match error {
        user_resources::Error::PermissionDenied => "user-resource-read-permission-required",
        user_resources::Error::AccessNotActive => "access-not-active",
        user_resources::Error::MessageTooLarge => "prompt-too-large",
        user_resources::Error::Unavailable => "unavailable",
        _ => "invalid-resource",
    }
}
fn read_prompt_resource(
    resource: crate::generation::PromptResource,
) -> Result<Vec<rintawa_inference_contracts::InferenceMessage>, &'static str> {
    let size = resource
        .size
        .parse::<u64>()
        .map_err(|_| "invalid-resource")?;
    if size == 0
        || size.to_string() != resource.size
        || size > rintawa_inference_contracts::MAX_PROMPT_RESOURCE_BYTES as u64
        || resource.media_type != "application/json"
        || resource.name.is_some()
    {
        return Err("invalid-resource");
    }
    let r = user_resources::ResourceRef {
        id: resource.id,
        size,
        media_type: resource.media_type,
        name: resource.name,
    };
    let owned = user_resources::take_resource(&r).map_err(prompt_resource_error)?;
    let bytes = user_resources::read_resource(&owned, size).map_err(prompt_resource_error);
    let release = user_resources::release_resource(&owned).map_err(prompt_resource_error);
    let bytes = bytes?;
    release?;
    if bytes.len() as u64 != size {
        return Err("invalid-resource");
    }
    serde_json::from_slice(&bytes).map_err(|_| "invalid-request")
}
fn save_catalog(
    local: bool,
    catalog: &Catalog,
    previous: Option<&str>,
) -> Result<(), &'static str> {
    catalog.validate()?;
    let value = catalog.encode_partition()?;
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
    read_api_key(&connection.secret_path())
}
fn read_api_key(path: &str) -> Result<String, &'static str> {
    let value = secrets::read(path).map_err(|error| match error {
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
                let (outcome, cooldown, foreground, context) = {
                    let work = s.operations.work_mut(&id).unwrap();
                    let outcome = poll(work);
                    if let Work::Models(probe) = &*work
                        && let Some(model_cache::Target::Draft(context)) = &probe.cache {
                        if let Some(ResultValue::Models { models, omitted }) = &outcome {
                            s.draft_models.remember(&probe.owner, context, models, *omitted);
                        } else if matches!(&outcome, Some(ResultValue::Failed {reason, ..}) if reason == "credentials-rejected") {
                            s.draft_models.forget(&probe.owner);
                        }
                    }
                    let cooldown = match (&outcome, &*work) {
                        (Some(_), Work::Http(h)) => h.rate_limit_delay.map(|delay| (h.connection_id, delay)),
                        _ => None,
                    };
                    let foreground = match (&outcome, &*work) {
                        (Some(_), Work::Http(h)) if h.class == GenerationClass::Interactive => Some((h.connection_id, now.saturating_sub(h.started_at.unwrap_or(now)))),
                        _ => None,
                    };
                    let context=match (&outcome,&*work) { (Some(_),Work::Http(h))=>Some(h.context.clone()), _=>None };
                    (outcome, cooldown, foreground, context)
                };
                if let Some((connection, elapsed)) = foreground { s.schedule.foreground_finished(connection, now, elapsed); }
                if let Some((connection, delay)) = cooldown {
                    s.rate_limits.note(connection, now, delay);
                }
                if let Some(result) = outcome {
                    if let ResultValue::Failed { reason, .. } = &result {
                        host::log(host::LogLevel::Warn, &format!("AI provider operation failed: {reason}"));
                    }
                    let mut terminal=Terminal::new(result,now);
                    terminal.context=context;
                    let _ = s.operations.finish(&id, terminal);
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
            if s.meter_declaration.is_none() {
                s.meter_declaration=transport::declare_polled("rintawa/inference/context/v1").ok();
            }
            if let Some(d)=s.meter_declaration {
                for _ in 0..4 {
                    if !s.replies.flush(){break}
                    let Ok(Some(q))=transport::next_query(d) else {break};
                    let response=answer(if serde_json::from_slice::<Value>(&q.payload).ok()==Some(json!({"method":"context-meter"})) {
                        context_meter(&context)
                    } else {Err("unsupported-method")});
                    if !s.replies.send(q.handle,Some(&response)){break}
                }
            }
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
    fn check_model_probe_limit(&mut self, who: &Caller) -> Result<(), &'static str> {
        if self.operations.len() >= 16 {
            return Err("limit-exceeded");
        }
        for id in self.operations.pending_ids() {
            if matches!(self.operations.work_mut(&id), Some(Work::Models(probe)) if &probe.owner == who)
            {
                return Err("probe-busy");
            }
        }
        Ok(())
    }

    fn begin_model_probe(
        &mut self,
        who: Caller,
        config: &Config,
        key: Option<String>,
        cache: Option<model_cache::Target>,
    ) -> Result<Value, &'static str> {
        let mut headers = vec![http_request::Header {
            name: "accept".into(),
            value: "application/json".into(),
        }];
        if let Some(key) = key {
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
                cache,
            }))
        })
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
            Call::ModelOptions {
                connection_id,
                refresh,
            } => {
                if context.world_id.is_some()
                    && !settings
                    && !instance_policy::permits(&context.principal, p, "model-options")
                {
                    return Err("access-denied");
                }
                // Only shared connections can be referenced across scopes. Never return
                // Config, credentials, private cache records or discovery input.
                let visible = catalog()?;
                let mut shared = visible.connections.iter().filter(|c| !c.local_only);
                if let Some(id) = connection_id {
                    let c = shared.find(|c| c.id == id).ok_or("unknown-connection")?;
                    if refresh {
                        self.check_model_probe_limit(&who)?;
                        let key = c.config.requires_api_key.then(|| api_key(c)).transpose()?;
                        let cache = model_cache::Context::new(c, key.as_deref())
                            .map(model_cache::Target::Saved);
                        return self.begin_model_probe(who, &c.config, key, cache);
                    }
                    let inventory = model_cache::read(&c.config, c)?;
                    return Ok(
                        json!({"models":inventory.get("models").cloned().unwrap_or(json!([]))}),
                    );
                }
                if refresh {
                    return Err("invalid-request");
                }
                Ok(
                    json!({"connections":shared.map(|c|json!({"connectionId":c.id,"label":c.label,"model":c.config.model})).collect::<Vec<_>>() }),
                )
            }
            Call::Describe => {
                let data = catalog();
                if settings && let Ok(catalog) = &data {
                    model_cache::reconcile(&catalog.connections);
                }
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
                    value["presets"] = json!(data.as_ref().map(Catalog::preset_summaries).ok());
                    value["activePresetId"] =
                        json!(data.as_ref().ok().and_then(|c| c.active_preset_id));
                    value["catalogError"] = json!(data.err());
                    if let Some((revision, model_choice)) = instance_default {
                        value["instanceDefault"] =
                            json!({"revision":revision,"modelChoice":model_choice});
                    }
                }
                Ok(value)
            }
            Call::GetPreset { id } => {
                if !settings {
                    return Err("access-denied");
                }
                let catalog = catalog()?;
                let saved = catalog.preset(id).ok_or("unknown-preset")?;
                Ok(json!(saved))
            }
            Call::ActivePreset => {
                if !settings && !instance_policy::permits(&context.principal, p, "generate") {
                    return Err("access-denied");
                }
                Ok(json!(catalog()?.active_preset()))
            }
            Call::ContextMeter => {
                if !settings && !instance_policy::permits(&context.principal, p, "generate") {
                    return Err("access-denied");
                }
                context_meter(context)
            }
            Call::AddPreset { preset } => {
                if !settings {
                    return Err("access-denied");
                }
                let (mut catalog, previous) = load_partition(false)?;
                let saved = crate::preset::SavedPreset {
                    id: new_connection_id()?,
                    preset,
                };
                catalog.presets.push(saved.clone());
                save_catalog(false, &catalog, previous.as_deref())?;
                Ok(json!(saved))
            }
            Call::EditPreset { expected, preset } => {
                if !settings {
                    return Err("access-denied");
                }
                let (mut catalog, previous) = load_partition(false)?;
                catalog.change_preset(&expected, Some(preset))?;
                let result = json!(catalog.preset(expected.id));
                save_catalog(false, &catalog, previous.as_deref())?;
                Ok(result)
            }
            Call::DeletePreset { expected } => {
                if !settings {
                    return Err("access-denied");
                }
                let (mut catalog, previous) = load_partition(false)?;
                catalog.change_preset(&expected, None)?;
                save_catalog(false, &catalog, previous.as_deref())?;
                Ok(Value::Null)
            }
            Call::SetActivePreset {
                expected,
                expected_active_preset_id,
            } => {
                if !settings {
                    return Err("access-denied");
                }
                let (mut catalog, previous) = load_partition(false)?;
                if catalog.active_preset_id != expected_active_preset_id
                    || expected
                        .as_ref()
                        .is_some_and(|p| catalog.preset(p.id) != Some(p))
                {
                    return Err("configuration-changed");
                }
                catalog.active_preset_id = expected.as_ref().map(|p| p.id);
                save_catalog(false, &catalog, previous.as_deref())?;
                Ok(json!(expected))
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
                if changed_destination
                    || connection.config.requires_api_key != expected.config.requires_api_key
                {
                    model_cache::forget(expected.id);
                }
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
                model_cache::forget(expected.id);
                Ok(Value::Null)
            }
            Call::SetDefault {
                expected,
                expected_default,
            } => {
                if !settings {
                    return Err("access-denied");
                }
                let (mut global, previous_global) = load_partition(false)?;
                let (mut local, previous_local) = load_partition(true)?;
                let visible =
                    Catalog::visible(global.clone(), local.clone(), context.world_id.is_some());
                visible.validate_visible()?;
                if visible.default_connection_id != expected_default
                    || !visible.connections.contains(&expected)
                {
                    return Err("configuration-changed");
                }
                if expected.local_only {
                    local.default_connection_id = Some(expected.id);
                    save_catalog(true, &local, previous_local.as_deref())?;
                } else {
                    global.default_connection_id = Some(expected.id);
                    save_catalog(false, &global, previous_global.as_deref())?;
                    if local.default_connection_id.take().is_some() {
                        save_catalog(true, &local, previous_local.as_deref())
                            .map_err(|_| "configuration-write-unknown")?;
                    }
                }
                Ok(json!(expected))
            }
            Call::CachedModels { config, expected } => {
                if !settings {
                    return Err("access-denied");
                }
                model_cache::read(&config, &expected)
            }
            Call::CommitModelCache { expected } => {
                if !settings {
                    return Err("access-denied");
                }
                if !catalog()?.connections.contains(&expected) {
                    return Err("configuration-changed");
                }
                self.draft_models.commit(&who, &expected);
                Ok(Value::Null)
            }
            Call::BeginModels {
                mut config,
                expected,
                api_key: draft_key,
                draft_id,
                draft_local_only,
            } => {
                if !settings {
                    return Err("access-denied");
                }
                self.check_model_probe_limit(&who)?;
                // Discovery needs a destination, not a model selection.
                config.model = "discovery".into();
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
                        return Err("configuration-changed");
                    }
                    Some(expected)
                } else {
                    None
                };
                let draft_context = |key: Option<&str>| {
                    let (Some(id), Some(local)) = (draft_id, draft_local_only) else {
                        return None;
                    };
                    if id.is_nil() {
                        return None;
                    }
                    model_cache::Context::for_config(id, local, &config, key)
                        .map(model_cache::Target::Draft)
                };
                let (key, cache) = if config.requires_api_key {
                    let is_bound = draft_key.is_none();
                    let key = match draft_key {
                        Some(key) => key,
                        None => {
                            if let Some(connection) = &saved {
                                api_key(connection)?
                            } else {
                                let (Some(id), Some(local_only)) = (draft_id, draft_local_only)
                                else {
                                    return Err("credentials-required");
                                };
                                if id.is_nil() || catalog()?.connections.iter().any(|c| c.id == id)
                                {
                                    return Err("credentials-required");
                                }
                                // Only the settings caller may discover through a
                                // native binding of an unsaved connection identity.
                                // The host still enforces the shared-secret grant.
                                read_api_key(&model::credential_slot(id, local_only))?
                            }
                        }
                    };
                    let cache = if is_bound && saved.is_some() {
                        saved
                            .as_ref()
                            .and_then(|connection| {
                                model_cache::Context::new(connection, Some(&key))
                            })
                            .map(model_cache::Target::Saved)
                    } else {
                        draft_context(Some(&key))
                    };
                    (Some(key), cache)
                } else {
                    let cache = saved
                        .as_ref()
                        .and_then(|connection| model_cache::Context::new(connection, None))
                        .map(model_cache::Target::Saved)
                        .or_else(|| draft_context(None));
                    (None, cache)
                };
                self.begin_model_probe(who, &config, key, cache)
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
            messages_resource,
            preset_revision: expected_preset_revision,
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
        if let Some(schema) = &response_schema {
            rintawa_inference_contracts::validate_response_schema(schema)
                .map_err(|_| "invalid-response-schema")?;
        }
        let (_, default_choice) = instance_policy::own_default(&context.principal)?;
        let catalog = catalog()?;
        if expected_preset_revision
            .is_some_and(|expected| expected != preset_revision(catalog.active_preset()))
        {
            return Err("configuration-changed");
        }
        let active_preset = catalog.active_preset().map(|p| &p.preset);
        let selected =
            crate::generation::resolve(&catalog, model_choice.as_ref(), default_choice.as_ref())?;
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
        let messages = match (messages, messages_resource) {
            (Some(messages), None) => messages,
            (None, Some(resource)) => read_prompt_resource(resource)?,
            _ => return Err("invalid-request"),
        };
        let config = selected.config.clone();
        let connection = config.connection();
        let response_tokens = crate::generation::effective_output_limit(
            active_preset
                .and_then(|p| p.response_tokens)
                .unwrap_or(config.max_output_tokens),
            max_output_tokens,
        )?;
        let input_estimate = messages
            .iter()
            .map(|m| rintawa_inference_contracts::estimated_tokens(&m.content) + 4)
            .sum::<usize>()
            + 3
            + response_schema.as_ref().map_or(0, |schema| {
                rintawa_inference_contracts::estimated_tokens(&schema.to_string())
            });
        let window = active_preset.and_then(|p| p.context_tokens);
        if window.is_some_and(|context| {
            context
                .checked_sub(response_tokens)
                .is_none_or(|available| (input_estimate as u64) > u64::from(available))
        }) {
            return Err("prompt-too-large");
        }
        let context = json!({"structured":response_schema.is_some(),"inputEstimate":input_estimate,"contextTokens":window.unwrap_or(0),"responseTokens":response_tokens,"model":config.model});
        let request = InferenceRequest::Generate {
            model: None,
            messages,
            max_output_tokens: Some(response_tokens),
            temperature: Some(config.temperature),
            response_schema,
        };
        let stream = active_preset.and_then(|p| p.stream).unwrap_or(true);
        let body = selected.generation_body_with_preset(&request, active_preset)?;
        if body.len() > rintawa_inference_contracts::MAX_PROMPT_RESOURCE_BYTES {
            return Err("prompt-too-large");
        }
        let mut headers = vec![
            http_request::Header {
                name: "content-type".into(),
                value: "application/json".into(),
            },
            http_request::Header {
                name: "accept".into(),
                value: if stream {
                    "text/event-stream"
                } else {
                    "application/json"
                }
                .into(),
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
                    max_response_bytes: MAX_HTTP_RESPONSE_BYTES as u32,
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
                decoder: ResponseDecoder::new(stream),
                text: String::new(),
                encoded_text_bytes: 2,
                model: config.model,
                ok: false,
                started_at: host::monotonic_millis().ok(),
                first_content_at: None,
                context,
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
                        Ok(catalog) => {
                            if let Some(model_cache::Target::Saved(cache)) = &probe.cache {
                                if !cache.still_current() {
                                    return Some(failed("configuration-changed"));
                                }
                                cache.persist(&catalog.models, catalog.omitted);
                            }
                            ResultValue::Models {
                                models: catalog.models,
                                omitted: catalog.omitted,
                            }
                        }
                        Err(error) => failed(match error {
                            ModelProbeError::Transport => "http-failed",
                            ModelProbeError::Timeout => "http-timeout",
                            ModelProbeError::Unauthorized => {
                                if let Some(model_cache::Target::Saved(cache)) = &probe.cache {
                                    cache.invalidate();
                                }
                                "credentials-rejected"
                            }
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
                                if let Err(code) = crate::generation::append_answer(
                                    &mut h.text,
                                    &mut h.encoded_text_bytes,
                                    &text,
                                ) {
                                    return Some(failed(code));
                                }
                            }
                        }
                        Ok(http_request::Event::Completed) => {
                            terminal_usage = h.decoder.reported_usage();
                            let incomplete = if matches!(&h.decoder, ResponseDecoder::Stream(_)) {
                                "incomplete-provider-stream"
                            } else {
                                "incomplete-provider-response"
                            };
                            let decoder = std::mem::replace(
                                &mut h.decoder,
                                ResponseDecoder::Json(Vec::new()),
                            );
                            let (finished, text) = match decoder.finish(&h.model) {
                                Ok(value) if h.ok => value,
                                Err(rintawa_ai_provider::ProviderError::LimitExceeded) => {
                                    return Some(failed("answer-too-large"));
                                }
                                _ => return Some(failed(incomplete)),
                            };
                            terminal_usage = finished.usage;
                            if let Some(text) = text {
                                if !text.is_empty() {
                                    h.first_content_at = host::monotonic_millis().ok();
                                }
                                if let Err(code) = crate::generation::append_answer(
                                    &mut h.text,
                                    &mut h.encoded_text_bytes,
                                    &text,
                                ) {
                                    return Some(failed(code));
                                }
                            }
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
