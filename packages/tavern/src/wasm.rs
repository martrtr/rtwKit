//! Bounded one-time source decode; no World storage is owned by this package.
use crate::model::{self, Upload};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{asset_store, registration, runtime_tasks, user_resources};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations};
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::{host, runtime_context, transport};
use rintawa_tavern_format::{TavernCardError, import_tavern_card_with_artwork};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{cell::RefCell, collections::VecDeque};

const POINT: &str = "rintawa/world-setup/sources/v1";
const CONTRACT: &str = "rintawa.world-setup.source";
const MAX_JSON: u64 = 4 * 1024 * 1024;
const MAX_PNG: u64 = 16 * 1024 * 1024;
const MAX_WIRE: usize = 65536;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Resource {
    id: String,
    size: String,
    media_type: String,
    name: Option<String>,
}
impl Resource {
    fn native(self) -> Result<user_resources::ResourceRef, &'static str> {
        let size = self.size.parse::<u64>().map_err(|_| "invalid-resource")?;
        if size == 0
            || size.to_string() != self.size
            || !matches!(self.media_type.as_str(), "image/png" | "application/json")
        {
            return Err("invalid-resource");
        }
        if size > MAX_PNG || (self.media_type == "application/json" && size > MAX_JSON) {
            return Err("source-too-large");
        }
        Ok(user_resources::ResourceRef {
            id: self.id,
            size,
            media_type: self.media_type,
            name: self.name,
        })
    }
}
#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Describe,
    BeginDecode { resource: Resource },
    Status { operation: String },
    Release { operation: String },
}
struct Work {
    resource: Option<user_resources::ResourceRef>,
    stage: u8,
    draft: Value,
    uploads: VecDeque<Upload>,
    current: Option<Upload>,
    handle: Option<u64>,
    offset: usize,
    failed: Option<&'static str>,
    deadline: u64,
}
impl Work {
    fn new(resource: user_resources::ResourceRef, now: u64) -> Self {
        Self {
            resource: Some(resource),
            stage: 0,
            draft: Value::Null,
            uploads: VecDeque::new(),
            current: None,
            handle: None,
            offset: 0,
            failed: None,
            deadline: now.saturating_add(120000),
        }
    }
    fn cleanup(&mut self) -> bool {
        if let Some(r) = self.resource.as_ref() {
            if matches!(
                user_resources::release_resource(r),
                Err(user_resources::Error::Unavailable)
            ) {
                return false;
            }
            self.resource = None;
        }
        if let Some(h) = self.handle {
            if matches!(
                asset_store::cancel_upload(h),
                Err(asset_store::Error::Unavailable)
            ) {
                return false;
            }
            self.handle = None;
        }
        true
    }
    fn tick(&mut self) -> Result<Option<Value>, &'static str> {
        if let Some(reason) = self.failed {
            return if self.cleanup() {
                Err(reason)
            } else {
                Ok(None)
            };
        }
        if self.stage == 0 {
            let r = self.resource.as_ref().ok_or("invalid-resource")?;
            let bytes = user_resources::read_resource(r, MAX_PNG).map_err(resource_error)?;
            if bytes.len() as u64 != r.size {
                return Err("invalid-resource");
            }
            let png = bytes.starts_with(b"\x89PNG\r\n\x1a\n");
            if (png && r.media_type != "image/png") || (!png && r.media_type != "application/json")
            {
                return Err("invalid-resource");
            }
            if !png && bytes.len() as u64 > MAX_JSON {
                return Err("source-too-large");
            }
            let imported =
                import_tavern_card_with_artwork(&bytes).map_err(|error| match error {
                    TavernCardError::InputTooLarge => "source-too-large",
                    TavernCardError::UnsupportedSpec(_)
                    | TavernCardError::UnsupportedVersion(_) => "unsupported-card-version",
                    TavernCardError::MissingPngCardPayload => "missing-card-metadata",
                    TavernCardError::InvalidPng(_) => "invalid-card-image",
                    _ => "invalid-card",
                })?;
            let prepared = model::prepare(imported, bytes)?;
            self.draft = prepared.draft;
            self.uploads = prepared.uploads.into();
            self.stage = 4;
        }
        if self.stage == 4 {
            if !self.cleanup() {
                return Ok(None);
            }
            self.stage = 1;
        }
        if self.stage == 1 {
            if self.current.is_none() {
                self.current = self.uploads.pop_front();
                self.offset = 0;
            }
            if let Some(upload) = self.current.as_ref() {
                let reference = upload_chunk(
                    &mut self.handle,
                    &mut self.offset,
                    &upload.bytes,
                    upload.media_type,
                )?;
                if let Some(reference) = reference {
                    model::set_path(
                        &mut self.draft,
                        &upload.path,
                        json!({"digest":reference.digest,"size":reference.size.to_string(),"mediaType":reference.media_type}),
                    )?;
                    self.current = None;
                }
                return Ok(None);
            }
            let bytes = serde_json::to_vec(&self.draft).map_err(|_| "invalid-draft")?;
            if bytes.len() as u64 > MAX_JSON {
                return Err("draft-too-large");
            }
            self.current = Some(Upload {
                path: vec![],
                bytes,
                media_type: "application/json",
            });
            self.stage = 2;
        }
        if self.stage == 2 {
            let upload = self.current.as_ref().ok_or("invalid-draft")?;
            let reference = upload_chunk(
                &mut self.handle,
                &mut self.offset,
                &upload.bytes,
                upload.media_type,
            )?;
            if let Some(reference) = reference {
                return Ok(Some(
                    json!({"status":"committed","draft":{"digest":reference.digest,"size":reference.size.to_string(),"mediaType":reference.media_type}}),
                ));
            }
        }
        Ok(None)
    }
}
fn upload_chunk(
    handle: &mut Option<u64>,
    offset: &mut usize,
    bytes: &[u8],
    media_type: &str,
) -> Result<Option<asset_store::AssetRef>, &'static str> {
    let h = match *handle {
        Some(h) => h,
        None => {
            let h =
                asset_store::begin_upload(media_type, bytes.len() as u64).map_err(asset_error)?;
            *handle = Some(h);
            h
        }
    };
    for _ in 0..8 {
        if *offset >= bytes.len() {
            break;
        }
        let end = (*offset + 32768).min(bytes.len());
        asset_store::append_upload(h, &bytes[*offset..end]).map_err(asset_error)?;
        *offset = end;
    }
    if *offset < bytes.len() {
        return Ok(None);
    }
    let reference = asset_store::finish_upload(h).map_err(asset_error)?;
    *handle = None;
    Ok(Some(reference))
}
fn resource_error(error: user_resources::Error) -> &'static str {
    match error {
        user_resources::Error::Unavailable => "unavailable",
        user_resources::Error::PermissionDenied => "access-denied",
        user_resources::Error::MessageTooLarge => "message-too-large",
        _ => "invalid-resource",
    }
}
fn asset_error(error: asset_store::Error) -> &'static str {
    match error {
        asset_store::Error::Unavailable => "unavailable",
        asset_store::Error::PermissionDenied => "access-denied",
        asset_store::Error::MessageTooLarge => "message-too-large",
        _ => "invalid-asset",
    }
}
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn response(result: Result<Value, &str>) -> Vec<u8> {
    let v = match result {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    };
    match serde_json::to_vec(&v) {
        Ok(bytes) if bytes.len() <= MAX_WIRE => bytes,
        _ => br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec(),
    }
}
fn selected(p: &runtime_context::Principal) -> bool {
    runtime_context::selected_providers(CONTRACT, 1).is_ok_and(|providers| {
        providers.iter().any(|v| {
            v.instance_id == p.instance_id
                && v.component_id == p.component_id
                && v.activation == p.activation
        })
    })
}
struct Tavern;
impl exports::rintawa::engine::world_system::Guest for Tavern {
    fn evaluate(_command: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        Err(exports::rintawa::engine::world_system::Error::Rejected(
            "unsupported-command".into(),
        ))
    }
}
impl exports::rintawa::engine::guest::Guest for Tavern {
    fn register() {
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Multiple)
            .expect("source contract");
        registration::provide_contract(CONTRACT, 1, &[]).expect("source provider");
    }
    fn start() {
        let task = runtime_tasks::spawn_transport_pump(10).expect("background-task permission");
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(task)
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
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
    replies: replies::Replies,
    operations: Operations<Work, Terminal>,
    queue: VecDeque<String>,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
impl State {
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        if bytes.len() > MAX_WIRE {
            return Err("message-too-large");
        }
        let call: Request = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        let who = caller(p);
        match call {
            Request::Describe => Ok(
                json!({"id":"tavern-v2-v3","name":"Tavern Character Card","extensions":["json","png"],"mediaTypes":["application/json","image/png"],"maxJsonBytes":MAX_JSON,"maxPngBytes":MAX_PNG,"sourceVersion":1}),
            ),
            Request::BeginDecode { resource } => {
                if self.operations.len() >= 16 {
                    return Err("limit-exceeded");
                }
                let r = resource.native()?;
                let now = host::monotonic_millis().map_err(|_| "clock-unavailable")?;
                let token =
                    URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                self.operations
                    .admit(token.clone(), who.clone(), Work::new(r.clone(), now))
                    .map_err(|_| "limit-exceeded")?;
                match user_resources::take_resource(&r) {
                    Ok(owned) => self.operations.work_mut(&token).unwrap().resource = Some(owned),
                    Err(e) => {
                        let _ = self.operations.release(&token, &who);
                        let _ = self.operations.finish(
                            &token,
                            Terminal {
                                value: json!({"status":"failed","reason":resource_error(e)}),
                                expires: 0,
                            },
                        );
                        return Err(resource_error(e));
                    }
                }
                self.queue.push_back(token.clone());
                Ok(json!({"status":"pending","operation":token}))
            }
            Request::Status { operation } => Ok(self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
                .map(|t| t.value.clone())
                .unwrap_or_else(|| json!({"status":"pending","operation":operation}))),
            Request::Release { operation } => {
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
        }
    }
    fn advance(&mut self, now: u64) {
        self.operations.retain_terminal(|t| t.expires > now);
        let Some(token) = self.queue.front().cloned() else {
            return;
        };
        let w = self.operations.work_mut(&token).unwrap();
        let result = if now >= w.deadline {
            Err("deadline-exhausted")
        } else {
            w.tick()
        };
        match result {
            Ok(None) => {}
            Ok(Some(value)) => {
                self.queue.pop_front();
                let _ = self.operations.finish(
                    &token,
                    Terminal {
                        value,
                        expires: now.saturating_add(120000),
                    },
                );
            }
            Err(reason) => {
                w.failed = Some(reason);
                if w.cleanup() {
                    self.queue.pop_front();
                    let _ = self.operations.finish(
                        &token,
                        Terminal {
                            value: json!({"status":"failed","reason":reason}),
                            expires: now.saturating_add(120000),
                        },
                    );
                }
            }
        }
    }
}
impl exports::rintawa::engine::task_handler::Guest for Tavern {
    fn on_task(handle: u64) {
        let Ok(ctx) = runtime_context::current() else {
            return;
        };
        if ctx.world_id.is_none() || !selected(&ctx.principal) {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task != Some(handle) {
                return;
            }
            if let Ok(now) = host::monotonic_millis() {
                s.advance(now)
            }
            let d = match s.declaration {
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
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                let bytes = response(s.dispatch(&q.caller, &q.payload));
                if !s.replies.send(q.handle, Some(&bytes)) {
                    break;
                }
            }
        });
    }
}
rintawa_guest_sdk::domain::export!(Tavern with_types_in rintawa_guest_sdk::domain);
