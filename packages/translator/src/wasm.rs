use crate::providers::{Catalog, Config, Connection, Provider, TranslationPost};
use crate::{Batch, Engine, parse_reply};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{http_request as http, preferences, registration, runtime_tasks, secrets};
use rintawa_domain_operations::{Caller, Operations, guest_reply as replies};
use rintawa_execution_contracts::{self as x, guest_admission as admission};
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::{host, queries, runtime_context, transport};
use rintawa_inference_contracts::{execution::GenerationClass, guest_operation::Inference};
use serde::Deserialize;
use serde_json::{Value, json};
use std::cell::RefCell;

const CONTRACT: &str = "rintawa.translation";
const POINT: &str = "rintawa/translation/v1";
#[derive(Deserialize)]
#[serde(tag = "method", rename_all = "kebab-case", deny_unknown_fields)]
enum Request {
    Describe,
    SetModel {
        revision: String,
        choice: Option<rintawa_inference_contracts::ModelChoice>,
        #[serde(default)]
        primary: bool,
    },
    Save {
        revision: String,
        id: Option<String>,
        config: Config,
        primary: bool,
    },
    Remove {
        revision: String,
        id: String,
    },
    BeginTranslate {
        batch: Batch,
    },
    Status {
        operation: String,
    },
    Release {
        operation: String,
    },
}
fn load() -> Result<(Catalog, Option<String>), &'static str> {
    let raw = preferences::read_published_preference().map_err(|error| match error {
        preferences::PublishedError::PermissionDenied => "catalog-permission-required",
        preferences::PublishedError::MessageTooLarge => "limit-exceeded",
        _ => "catalog-unavailable",
    })?;
    let mut catalog: Catalog = raw
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| "invalid-configuration")?
        .unwrap_or_default();
    catalog.include_presets();
    catalog.validate()?;
    Ok((catalog, raw))
}
fn random_id() -> Result<String, &'static str> {
    Ok(host::random_bytes(16)
        .map_err(|_| "unavailable")?
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
fn change(request: Request) -> Result<Value, &'static str> {
    let (mut catalog, raw) = load()?;
    let id = match request {
        Request::SetModel {
            revision,
            choice,
            primary,
        } if revision == catalog.revision => {
            catalog.model_choice = choice;
            if primary {
                catalog.primary = "ai".into();
            }
            None
        }
        Request::Save {
            revision,
            id,
            config,
            primary,
        } if revision == catalog.revision => {
            config.validate()?;
            let id = if let Some(id) = id {
                let row = catalog
                    .connections
                    .iter_mut()
                    .find(|c| c.id == id)
                    .ok_or("configuration-changed")?;
                if row.config.provider != config.provider {
                    return Err("invalid-configuration");
                }
                if row.id == "local" || row.config.endpoint != config.endpoint {
                    row.id = random_id()?;
                    if catalog.primary == id {
                        catalog.primary = row.id.clone()
                    }
                }
                row.config = config;
                row.id.clone()
            } else {
                if config.provider.keyless() {
                    return Err("invalid-configuration");
                }
                let id = random_id()?;
                catalog.connections.push(Connection {
                    id: id.clone(),
                    config,
                });
                id
            };
            if primary || catalog.primary.is_empty() {
                catalog.primary = id.clone()
            }
            Some(id)
        }
        Request::Remove { revision, id } if revision == catalog.revision => {
            catalog.connections.retain(|c| c.id != id);
            catalog.include_presets();
            if catalog.primary == id {
                catalog.primary.clear()
            }
            None
        }
        _ => return Err("configuration-changed"),
    };
    catalog.revision = random_id()?;
    catalog.validate()?;
    let value = serde_json::to_string(&catalog).map_err(|_| "invalid-configuration")?;
    preferences::compare_exchange_published_preference(raw.as_deref(), Some(&value)).map_err(
        |e| match e {
            preferences::PublishedWriteError::Conflict => "configuration-changed",
            preferences::PublishedWriteError::PermissionDenied => "catalog-permission-required",
            preferences::PublishedWriteError::MessageTooLarge
            | preferences::PublishedWriteError::QuotaExceeded => "limit-exceeded",
            _ => "catalog-unavailable",
        },
    )?;
    Ok(json!({"catalog":catalog,"id":id}))
}
struct Http {
    provider: Provider,
    handle: Option<u64>,
    pending: std::vec::IntoIter<TranslationPost>,
    count: usize,
    body: Vec<u8>,
    translated: Vec<String>,
}
impl Http {
    fn start_next(&mut self) -> Result<(), &'static str> {
        let (post, count) = self.pending.next().ok_or("invalid-request")?;
        self.handle = Some(
            http::start_with_timeout(
                &http::Request {
                    method: "POST".into(),
                    url: post.url,
                    headers: post
                        .headers
                        .into_iter()
                        .map(|(name, value)| http::Header {
                            name: name.into(),
                            value,
                        })
                        .collect(),
                    body: post.body,
                    max_response_bytes: 131072,
                },
                if self.provider == Provider::GoogleWeb {
                    15000
                } else {
                    180000
                },
            )
            .map_err(|e| match e {
                http::Error::ForbiddenDestination | http::Error::PermissionDenied => {
                    "http-permission-required"
                }
                _ => "translation-unavailable",
            })?,
        );
        self.count = count;
        Ok(())
    }

    fn close(&mut self) {
        if let Some(handle) = self.handle.take() {
            let _ = http::close(handle);
        }
    }

    fn complete(&mut self) -> Result<Option<Vec<String>>, &'static str> {
        self.close();
        self.translated
            .extend(self.provider.parse(&self.body, self.count)?);
        self.body.clear();
        if self.translated.iter().map(String::len).sum::<usize>() > 24576 {
            return Err("invalid-translation");
        }
        if self.pending.len() == 0 {
            Ok(Some(std::mem::take(&mut self.translated)))
        } else {
            self.start_next()?;
            Ok(None)
        }
    }
}
impl Drop for Http {
    fn drop(&mut self) {
        self.close();
    }
}
enum Task {
    Ai(Box<Inference>),
    Service(Http),
}
struct Work {
    task: Task,
    count: usize,
    cancelled: bool,
}
impl Work {
    fn new(batch: Batch) -> Result<Self, &'static str> {
        batch.validate()?;
        let (catalog, _) = load()?;
        if batch.revision.as_ref() != Some(&catalog.revision) {
            return Err("configuration-changed");
        }
        let task = match batch.engine {
            Engine::Ai => Task::Ai(Box::new(
                Inference::with_limit(
                    batch.messages(),
                    24576,
                    Some(2048),
                    None,
                    GenerationClass::Interactive,
                )?
                .with_model_choice(catalog.model_choice),
            )),
            Engine::Connection => {
                let row = catalog.resolve(&batch)?;
                let key = if row.config.keyed {
                    secrets::read(&format!(
                        "shared.global.translation.connection_{}.api_key",
                        row.id
                    ))
                    .map_err(|e| match e {
                        secrets::Error::AccessDenied => "secret-read-permission-required",
                        _ => "credentials-required",
                    })?
                } else {
                    String::new()
                };
                let request_id = if row.config.provider == Provider::YandexWeb {
                    random_id()?
                } else {
                    String::new()
                };
                let mut call = Http {
                    provider: row.config.provider,
                    handle: None,
                    pending: row.config.requests(&batch, &key, &request_id)?.into_iter(),
                    count: 0,
                    body: vec![],
                    translated: vec![],
                };
                call.start_next()?;
                Task::Service(call)
            }
        };
        Ok(Self {
            task,
            count: batch.texts.len(),
            cancelled: false,
        })
    }
    fn tick(&mut self) -> Option<Result<Vec<String>, &'static str>> {
        Some(match &mut self.task {
            Task::Ai(model) => match model.poll(self.cancelled)? {
                Ok(text) => parse_reply(text.trim().as_bytes(), self.count),
                Err(e) if e.code == "access-denied" => Err("inference-denied"),
                Err(_) => Err("inference-unavailable"),
            },
            Task::Service(_) if self.cancelled => Err("cancelled"),
            Task::Service(call) => {
                match http::poll(call.handle.expect("active HTTP request"), 8192) {
                    Ok(http::Event::Pending) => return None,
                    Ok(http::Event::Response(h)) if (200..300).contains(&h.status) => return None,
                    Ok(http::Event::Response(h)) => Err(match h.status {
                        401 | 403 if !call.provider.keyless() => "credentials-required",
                        429 | 456 => "quota-exceeded",
                        400 | 422 => "translation-rejected",
                        404 => "invalid-endpoint",
                        _ => "translation-unavailable",
                    }),
                    Ok(http::Event::Data(bytes)) => {
                        call.body.extend(bytes);
                        return None;
                    }
                    Ok(http::Event::Completed) => match call.complete() {
                        Ok(None) => return None,
                        Ok(Some(texts)) => Ok(texts),
                        Err(code) => Err(code),
                    },
                    _ => Err("translation-unavailable"),
                }
            }
        })
    }
}
struct Terminal {
    value: Value,
    expires: u64,
}
#[derive(Default)]
struct State {
    task: Option<u64>,
    declaration: Option<u64>,
    creation: Option<u64>,
    replies: replies::Replies,
    operations: Operations<Work, Terminal>,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
impl State {
    // The shell folds saved loopback destinations into its existing World creation review.
    fn creation_access(&mut self) {
        if self.creation.is_none() {
            self.creation = transport::declare_polled("rintawa/world-creation/permissions/v1").ok();
        }
        let Some(handle) = self.creation else { return };
        for _ in 0..4 {
            if !self.replies.flush() {
                break;
            }
            let Ok(Some(q)) = transport::next_query(handle) else {
                break;
            };
            let allowed=runtime_context::selected_providers("rintawa.host.shell",1).is_ok_and(|owners|{
                matches!(owners.as_slice(),[owner] if owner.instance_id==q.caller.instance_id && owner.component_id==q.caller.component_id && owner.activation==q.caller.activation)
            });
            let reply = if allowed
                && x::decode::<Value>(&q.payload) == Ok(json!({"method":"describe"}))
            {
                load().ok().and_then(|(catalog,_)|{
                  let origins=catalog.local_origins();
                  // A valid empty reply lets the shell complete discovery even
                  // when Translator is the only permissions contributor.
                  x::encode(&json!({"componentId":"backend","label":"Translator","httpOrigins":origins,"secretRead":[]})).ok()
                })
            } else {
                None
            };
            if !self.replies.send(q.handle, reply.as_deref()) {
                break;
            }
        }
    }

    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        let who = Caller {
            instance_id: p.instance_id.clone(),
            component_id: p.component_id.clone(),
            activation: p.activation,
        };
        let ctx = runtime_context::current().map_err(|_| "unavailable")?;
        let settings = p.instance_id == ctx.principal.instance_id && p.component_id == "settings";
        let request: Request = x::decode(bytes)?;
        match request {
            Request::Save { .. } | Request::Remove { .. } | Request::SetModel { .. }
                if settings =>
            {
                change(request)
            }
            Request::Save { .. } | Request::Remove { .. } | Request::SetModel { .. } => {
                Err("access-denied")
            }
            Request::Describe => {
                if !settings && !admission::permits(CONTRACT, p, "begin-translate") {
                    return Err("access-denied");
                }
                let (catalog, _) = load()?;
                if settings {
                    return Ok(json!(catalog));
                }
                let rows = catalog
                    .connections
                    .iter()
                    .map(|c| json!({"id":c.id,"label":c.config.label,"endpoint":c.config.endpoint}))
                    .collect::<Vec<_>>();
                Ok(
                    json!({"revision":catalog.revision,"primary":catalog.primary,"connections":rows,"model":catalog.model_choice.and_then(|c|c.model)}),
                )
            }
            Request::BeginTranslate { batch } => {
                if !(settings && matches!(batch.engine, Engine::Connection)
                    || admission::permits(CONTRACT, p, "begin-translate"))
                {
                    return Err("access-denied");
                }
                if self.operations.len() >= 16 {
                    return Err("limit-exceeded");
                }
                let token =
                    URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                self.operations
                    .admit(token.clone(), who, Work::new(batch)?)
                    .map_err(|_| "limit-exceeded")?;
                Ok(json!({"status":"pending","operation":token}))
            }
            Request::Status { operation } => Ok(self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
                .map(|t| t.value.clone())
                .unwrap_or_else(|| json!({"status":"pending"}))),
            Request::Release { operation } => {
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(work) = self.operations.work_mut(&operation) {
                    work.cancelled = true;
                }
                Ok(json!({}))
            }
        }
    }
}
struct Component;
impl exports::rintawa::engine::guest::Guest for Component {
    fn register() {
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Single)
            .expect("translation contract");
        registration::provide_contract(CONTRACT, 1, &[]).expect("translation provider");
        admission::register(CONTRACT);
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(runtime_tasks::spawn_transport_pump(10).expect("translation pump"));
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Component {
    fn evaluate(command: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        (|| {
            let envelope: Value = x::decode(command.as_bytes())?;
            admission::evaluate(CONTRACT, &envelope)?
                .map(|v| v.to_string())
                .ok_or("unsupported-command")
        })()
        .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Component {
    fn on_task(task: u64) {
        if !queries::flush() {
            return;
        }
        let Ok(now) = host::monotonic_millis() else {
            return;
        };
        STATE.with_borrow_mut(|s| {
            if s.task != Some(task) {
                return;
            }
            if runtime_context::current().is_ok_and(|c| c.world_id.is_none()) {
                s.creation_access();
            }
            s.operations.retain_terminal(|t| t.expires > now);
            for token in s.operations.pending_ids() {
                let work = s.operations.work_mut(&token).unwrap();
                if let Some(result) = work.tick() {
                    let value = match result {
                        Ok(texts) => json!({"status":"committed","texts":texts}),
                        Err(code) => json!({"status":"failed","reason":code}),
                    };
                    let _ = s.operations.finish(
                        &token,
                        Terminal {
                            value,
                            expires: now.saturating_add(120000),
                        },
                    );
                }
            }
            let Some(d) = s.declaration else {
                s.declaration = transport::declare_polled(POINT).ok();
                return;
            };
            for _ in 0..4 {
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                let result = s.dispatch(&q.caller, &q.payload);
                let response = match result {
                    Ok(value) => json!({"ok":true,"value":value}),
                    Err(code) => json!({"ok":false,"error":{"code":code}}),
                };
                let bytes = x::encode(&response).unwrap_or_else(|_| {
                    br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec()
                });
                if !s.replies.send(q.handle, Some(&bytes)) {
                    break;
                }
            }
        });
    }
}
rintawa_guest_sdk::domain::export!(Component with_types_in rintawa_guest_sdk::domain);
