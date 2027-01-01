//! Scoped Chat owner: history, immutable attribution, and guarded publication.
use crate::{
    attribution, history,
    model::{self, Conversation, Create, Message},
    opening, source,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{preferences, registration, runtime_tasks};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations, Outcome, caller};
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::queries;
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::BTreeMap};
use uuid::Uuid;
#[path = "execution_runtime.rs"]
mod execution_service;
#[path = "remote_media.rs"]
mod remote_media;
const POINT: &str = "rintawa/chat/v1";
const CONTRACT: &str = "rintawa.chat";
const CONVERSATION: &str = model::CONVERSATION;
const MESSAGE: &str = model::MESSAGE;
const ENTRY: &str = model::ENTRY;
const MAX_REPLY: usize = source::MAX_REPLY;
const SELECTION: &str = "rintawa.chat.selection.v1";

#[derive(Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    conversation_id: Option<Uuid>,
    branches: BTreeMap<Uuid, Uuid>,
}

fn read_selection() -> Result<Selection, &'static str> {
    match preferences::get(SELECTION).map_err(|_| "unavailable")? {
        None => Ok(Selection::default()),
        Some(raw) => serde_json::from_str(&raw).map_err(|_| "invalid-stored-data"),
    }
}

fn select_conversation(id: Option<Uuid>) -> Result<Value, &'static str> {
    let root = if let Some(id) = id {
        let conversation = read_chat(id)?;
        let (root, metadata) = if let Some(version) = conversation.version {
            (version.root, read_chat(version.root)?)
        } else {
            (id, conversation)
        };
        if metadata.trash.is_some_and(|trash| trash.trashed) {
            return Err("not-found");
        }
        Some(root)
    } else {
        None
    };
    let mut selection = read_selection()?;
    if selection.conversation_id != id {
        selection.conversation_id = id;
        if let (Some(root), Some(id)) = (root, id) {
            if root == id {
                selection.branches.remove(&root);
            } else {
                selection.branches.insert(root, id);
            }
        }
        let raw = serde_json::to_string(&selection).map_err(|_| "invalid-stored-data")?;
        // Leave room for the transport reply envelope within the Host limit.
        if raw.len() > MAX_REPLY - 128 {
            return Err("message-too-large");
        }
        preferences::set(SELECTION, &raw).map_err(|_| "unavailable")?;
    }
    Ok(json!({"root":root}))
}
struct Pending {
    ticket: Option<u64>,
    conversation_id: Uuid,
    item_ids: Vec<String>,
    preparation: Option<Preparation>,
}
struct Preparation {
    input: history::Fork,
    after: Option<String>,
    entries: Vec<history::Entry>,
    ids: Vec<Uuid>,
    scanned: bool,
}
#[derive(Default)]
struct State {
    replies: replies::Replies,
    task: Option<u64>,
    declaration: Option<u64>,
    operations: Operations<Pending>,
    execution: execution_service::Service,
    media: remote_media::MediaLoads,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
struct Chat;
#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Call {
    Describe,
    GetSelection,
    SelectConversation {
        conversation_id: Option<Uuid>,
    },
    MediaChunk {
        operation: String,
        offset: usize,
    },
    BeginMedia {
        url: String,
    },
    MediaStatus {
        operation: String,
    },
    ReleaseMedia {
        operation: String,
    },
    GetExecution,
    Allocate {
        count: u32,
    },
    BeginSetTrash(model::SetTrash),
    BeginCreate {
        conversation_id: Uuid,
        title: String,
    },
    BeginEnsureCreate {
        conversation_id: Uuid,
        title: String,
    },
    BeginAttributedAppend {
        conversation_id: Uuid,
        message_id: Uuid,
        entry_id: Uuid,
        #[serde(deserialize_with = "model::deserialize_revision")]
        expected_conversation_revision: String,
        expected_last_entry_id: Option<Uuid>,
        text: String,
        attachments: Vec<model::Attachment>,
        attribution: attribution::Attribution,
    },
    BeginEnsureAttributedAppend {
        conversation_id: Uuid,
        message_id: Uuid,
        entry_id: Uuid,
        #[serde(deserialize_with = "model::deserialize_revision")]
        expected_conversation_revision: String,
        expected_last_entry_id: Option<Uuid>,
        text: String,
        attachments: Vec<model::Attachment>,
        attribution: attribution::Attribution,
    },
    BeginSelectOpening {
        conversation_id: Uuid,
        message_id: Uuid,
        entry_id: Uuid,
        expected_conversation_revision: String,
        expected_last_entry_id: Option<Uuid>,
        opening_id: String,
        text: String,
        attribution: attribution::Attribution,
    },
    GetOpening {
        conversation_id: Uuid,
    },
    #[serde(alias = "begin-ensure-fork")]
    BeginFork {
        source_conversation_id: Uuid,
        conversation_id: Uuid,
        title: String,
        #[serde(deserialize_with = "model::deserialize_revision")]
        expected_conversation_revision: String,
        expected_last_entry_id: Option<Uuid>,
        target_entry_id: Uuid,
        target_message_id: Uuid,
        #[serde(deserialize_with = "model::deserialize_revision")]
        expected_message_revision: String,
        action: history::Action,
        replacement: Option<history::Replacement>,
    },
    Status {
        operation: String,
    },
    Release {
        operation: String,
    },
    List {
        #[serde(default)]
        after: Option<Uuid>,
    },
    Page {
        conversation_id: Uuid,
        #[serde(default)]
        after: Option<Uuid>,
    },
    Recent {
        conversation_id: Uuid,
        #[serde(default)]
        before: Option<Uuid>,
    },
    SourceState {
        conversation_id: Uuid,
    },
    SourceWindow {
        conversation_id: Uuid,
        format: String,
        head_entry_id: Option<Uuid>,
        after_entry_id: Option<Uuid>,
    },
    GetMessage {
        conversation_id: Uuid,
        entry_id: Uuid,
        message_id: Uuid,
        #[serde(deserialize_with = "model::deserialize_revision")]
        expected_revision: String,
    },
}
fn selected(context: &runtime_context::Context) -> bool {
    runtime_context::selected_providers(CONTRACT, 1).is_ok_and(|ps| {
        ps.len() == 1
            && ps[0].instance_id == context.principal.instance_id
            && ps[0].component_id == context.principal.component_id
            && ps[0].activation == context.principal.activation
    })
}
fn world_error(e: world_data::Error) -> &'static str {
    match e {
        world_data::Error::AccessNotActive => "access-not-active",
        world_data::Error::InvalidRequest => "invalid-request",
        world_data::Error::AccessDenied => "access-denied",
        world_data::Error::QueueFull => "queue-full",
        world_data::Error::Unavailable => "unavailable",
        world_data::Error::MessageTooLarge => "message-too-large",
    }
}
fn property_data(value: String) -> Result<Value, &'static str> {
    serde_json::from_str::<Value>(&value)
        .map(|v| v["data"].clone())
        .map_err(|_| "invalid-stored-data")
}
fn response(result: Result<Value, &str>) -> Vec<u8> {
    let v = match result {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    };
    match serde_json::to_vec(&v) {
        Ok(bytes) if bytes.len() <= MAX_REPLY => bytes,
        _ => br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec(),
    }
}
fn read_chat(id: Uuid) -> Result<Conversation, &'static str> {
    let raw = world_data::load_property(&id.to_string(), CONVERSATION)
        .map_err(world_error)?
        .ok_or("not-found")?;
    serde_json::from_value(property_data(raw)?).map_err(|_| "invalid-stored-data")
}
fn snapshot_conversation(id: Uuid) -> Result<Conversation, String> {
    let raw = world_system_snapshot::load_property(&id.to_string(), CONVERSATION)
        .map_err(|_| "snapshot-unavailable")?
        .ok_or("not-found")?;
    serde_json::from_value(property_data(raw).map_err(str::to_owned)?)
        .map_err(|_| "invalid-stored-data".into())
}
impl exports::rintawa::engine::guest::Guest for Chat {
    fn register() {
        execution_service::register();
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Single)
            .expect("Chat contract");
        registration::provide_contract(CONTRACT, 1, &[]).expect("Chat provider");
        for (name, version, schema) in model::property_schemas()
            .into_iter()
            .chain(attribution::property_schemas())
            .chain([(
                "rintawa.chat.expression",
                1,
                rintawa_character_expression::schema(),
            )])
            .chain([("rintawa.chat.opening", 1, opening::property_schema())])
        {
            world_registration::register_world_schema(
                name,
                version,
                world_registration::SchemaKind::Property,
                world_registration::SchemaOwnership::Exclusive,
                &schema.to_string(),
            )
            .expect("Chat property");
        }
        for (name, version, schema) in model::command_schemas()
            .into_iter()
            .chain(attribution::command_schemas())
            .chain([("rintawa.chat.select-opening", 1, opening::command_schema())])
            .chain(
                history::command_schemas()
                    .into_iter()
                    .map(|(n, s)| (n, 2, s)),
            )
        {
            world_registration::register_world_schema(
                name,
                version,
                world_registration::SchemaKind::Command,
                world_registration::SchemaOwnership::Exclusive,
                &schema.to_string(),
            )
            .expect("Chat command");
        }
    }
    fn start() {
        let task = runtime_tasks::spawn_transport_pump(10).expect("Chat background task");
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(task);
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::task_handler::Guest for Chat {
    fn on_task(handle: u64) {
        if !queries::flush() {
            return;
        }
        let Ok(context) = runtime_context::current() else {
            return;
        };
        if context.world_id.is_none() || !selected(&context) {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task != Some(handle) {
                return;
            }
            s.poll_operations();
            s.media.tick();
            s.execution
                .tick(host::monotonic_millis().ok(), s.operations.len());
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
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(declaration) else {
                    break;
                };
                let bytes = response(s.dispatch(&context, &q.caller, &q.payload));
                if !s.replies.send(q.handle, Some(&bytes)) {
                    break;
                }
            }
        });
    }
}
impl State {
    fn completed(
        &mut self,
        who: Caller,
        id: Uuid,
        item_ids: Vec<String>,
    ) -> Result<Value, &'static str> {
        if self.operations.len() + self.execution.len() >= 16 {
            return Err("limit-exceeded");
        }
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        self.operations
            .admit(
                token.clone(),
                who,
                Pending {
                    ticket: None,
                    conversation_id: id,
                    item_ids: item_ids.clone(),
                    preparation: None,
                },
            )
            .map_err(|_| "limit-exceeded")?;
        let _ = self.operations.finish(
            &token,
            Outcome::Committed {
                item_ids: item_ids.clone(),
            },
        );
        Ok(json!({"status":"pending","operation":token,"itemIds":item_ids}))
    }
    fn poll_operations(&mut self) {
        for token in self.operations.pending_ids() {
            let work = self.operations.work_mut(&token).unwrap();
            if let Some(prep) = &mut work.preparation {
                match prepare_fork(prep) {
                    Ok(None) => continue,
                    Ok(Some(v)) => {
                        match world_data::submit("rintawa.chat.fork@2", &v.to_string()) {
                            Ok(ticket) => {
                                work.ticket = Some(ticket);
                                work.preparation = None
                            }
                            Err(e) => {
                                let _ = self.operations.finish(
                                    &token,
                                    Outcome::Failed {
                                        reason: world_error(e).into(),
                                    },
                                );
                                continue;
                            }
                        }
                    }
                    Err(reason) => {
                        let _ = self.operations.finish(
                            &token,
                            Outcome::Failed {
                                reason: reason.into(),
                            },
                        );
                        continue;
                    }
                }
            }
            let Some(ticket) = work.ticket else { continue };
            let outcome = match world_data::poll(ticket) {
                Ok(world_data::TicketStatus::Pending) => continue,
                Ok(world_data::TicketStatus::Committed) => {
                    let _ = world_data::close(ticket);
                    let _ = transport::publish(
                        "rintawa/chat/changed/v1",
                        json!({"v":1,"resource":work.conversation_id})
                            .to_string()
                            .as_bytes(),
                    );
                    Outcome::Committed {
                        item_ids: work.item_ids.clone(),
                    }
                }
                Ok(world_data::TicketStatus::Failed(reason)) => {
                    let _ = world_data::close(ticket);
                    Outcome::Failed { reason }
                }
                Err(_) => {
                    let _ = world_data::close(ticket);
                    Outcome::Unknown {
                        item_ids: work.item_ids.clone(),
                    }
                }
            };
            let _ = self.operations.finish(&token, outcome);
        }
    }
    fn begin(
        &mut self,
        who: Caller,
        id: Uuid,
        schema: &str,
        payload: Value,
        item_ids: Vec<String>,
    ) -> Result<Value, &'static str> {
        if self.operations.len() + self.execution.len() >= 16 {
            return Err("limit-exceeded");
        }
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        self.operations
            .admit(
                token.clone(),
                who.clone(),
                Pending {
                    ticket: None,
                    conversation_id: id,
                    item_ids: item_ids.clone(),
                    preparation: None,
                },
            )
            .map_err(|_| "limit-exceeded")?;
        match world_data::submit(schema, &payload.to_string()) {
            Ok(ticket) => self.operations.work_mut(&token).unwrap().ticket = Some(ticket),
            Err(error) => {
                let _ = self.operations.release(&token, &who);
                let _ = self.operations.finish(
                    &token,
                    Outcome::Failed {
                        reason: world_error(error).into(),
                    },
                );
                return Err(world_error(error));
            }
        }
        Ok(json!({"status":"pending","operation":token,"itemIds":item_ids}))
    }
    fn dispatch(
        &mut self,
        context: &runtime_context::Context,
        principal: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        if bytes.len() > MAX_REPLY {
            return Err("message-too-large");
        }
        let raw: Value = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        for key in [
            "conversationId",
            "sourceConversationId",
            "messageId",
            "entryId",
            "targetEntryId",
            "targetMessageId",
            "expectedLastEntryId",
            "headEntryId",
            "afterEntryId",
            "after",
            "before",
        ] {
            if let Some(Value::String(id)) = raw.get(key)
                && !Uuid::parse_str(id).is_ok_and(|u| u.to_string() == *id)
            {
                return Err("invalid-request");
            }
        }
        if let Some(Value::String(id)) = raw["attribution"].get("actorId")
            && !Uuid::parse_str(id).is_ok_and(|u| u.to_string() == *id)
        {
            return Err("invalid-request");
        }
        if raw["method"] == "source-window"
            && (raw.get("headEntryId").is_none() || raw.get("afterEntryId").is_none())
        {
            return Err("invalid-request");
        }
        if (raw["method"] == "begin-attributed-append"
            || raw["method"] == "begin-ensure-attributed-append")
            && raw.get("expectedLastEntryId").is_none()
        {
            return Err("invalid-request");
        }
        let call: Call = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        let who = caller(principal);
        let writer = execution_service::admission::permits(
            "rintawa.chat",
            principal,
            raw["method"].as_str().ok_or("invalid-request")?,
        );
        let own_ui = principal.instance_id == context.principal.instance_id
            && principal.component_id == "ui";
        match call {
            Call::GetSelection if own_ui => Ok(json!(read_selection()?)),
            Call::SelectConversation { conversation_id } if own_ui => {
                select_conversation(conversation_id)
            }
            Call::GetSelection | Call::SelectConversation { .. } => Err("access-denied"),
            Call::MediaChunk { operation, offset } if own_ui => {
                self.media.chunk(who, &operation, offset)
            }
            Call::BeginMedia { url } if own_ui => self.media.begin(who, url),
            Call::MediaStatus { operation } if own_ui => self.media.status(who, &operation),
            Call::ReleaseMedia { operation } if own_ui => self.media.release(who, &operation),
            Call::MediaChunk { .. }
            | Call::BeginMedia { .. }
            | Call::MediaStatus { .. }
            | Call::ReleaseMedia { .. } => Err("access-denied"),
            Call::Describe => {
                Ok(json!({"instanceId":context.principal.instance_id,"componentId":"ui"}))
            }
            Call::GetExecution => {
                let raw = world_data::load_property(
                    "d855f299-69ac-44a6-85b3-60145af62bdd",
                    crate::configuration::KEY,
                )
                .map_err(world_error)?
                .ok_or("execution-not-configured")?;
                let config: crate::configuration::Execution = rintawa_execution_contracts::decode(
                    &rintawa_execution_contracts::encode(&property_data(raw)?)?,
                )?;
                config.validate()?;
                Ok(serde_json::to_value(config).unwrap())
            }
            Call::GetOpening { conversation_id } => {
                let conversation = read_chat(conversation_id)?;
                let marker = read_opening(conversation_id)?;
                Ok(
                    json!({"opening":marker.filter(|m|Some(m.entry_id)==conversation.last_entry_id)}),
                )
            }
            Call::BeginSelectOpening {
                conversation_id,
                message_id,
                entry_id,
                expected_conversation_revision,
                expected_last_entry_id,
                opening_id,
                text,
                attribution,
            } => {
                if !writer {
                    return Err("access-denied");
                }
                let input = opening::Selection {
                    conversation_id,
                    message_id,
                    entry_id,
                    expected_conversation_revision,
                    expected_last_entry_id,
                    opening_id,
                    text,
                    attribution,
                };
                if read_opening(conversation_id)?.as_ref() == Some(&input.marker())
                    && exact_opening(&input.append())?
                {
                    return self.completed(
                        who,
                        conversation_id,
                        vec![message_id.to_string(), entry_id.to_string()],
                    );
                }
                self.begin(
                    who,
                    conversation_id,
                    opening::COMMAND,
                    json!(input),
                    vec![message_id.to_string(), entry_id.to_string()],
                )
            }
            Call::BeginSetTrash(input) => {
                if !own_ui {
                    return Err("access-denied");
                }
                self.begin(
                    who,
                    input.conversation_id,
                    "rintawa.chat.set-trash@1",
                    json!(input),
                    vec![input.conversation_id.to_string()],
                )
            }
            Call::List { after } => list_conversations(after),
            Call::Page {
                conversation_id,
                after,
            } => page(conversation_id, after, false),
            Call::Recent {
                conversation_id,
                before,
            } => page(conversation_id, before, true),
            Call::SourceState { conversation_id } => Ok(source::state(
                conversation_id,
                read_chat(conversation_id)?.last_entry_id,
            )),
            Call::SourceWindow {
                conversation_id,
                format,
                head_entry_id,
                after_entry_id,
            } => source_window(conversation_id, &format, head_entry_id, after_entry_id),
            Call::GetMessage {
                conversation_id,
                entry_id,
                message_id,
                expected_revision,
            } => get_message(conversation_id, message_id, &expected_revision, entry_id),
            Call::Status { operation } => match self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
            {
                Some(outcome) => serde_json::to_value(outcome).map_err(|_| "unavailable"),
                None => Ok(json!({"status":"pending"})),
            },
            Call::Release { operation } => {
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(Value::Null)
            }
            Call::Allocate { count } => {
                if !writer {
                    return Err("access-denied");
                }
                if !(1..=64).contains(&count) {
                    return Err("invalid-request");
                }
                Ok(json!(world_data::new_item_ids(count).map_err(world_error)?))
            }
            Call::BeginCreate {
                conversation_id,
                title,
            }
            | Call::BeginEnsureCreate {
                conversation_id,
                title,
            } => {
                if !writer {
                    return Err("access-denied");
                }
                let input = Create {
                    conversation_id,
                    title,
                };
                model::create_changes(&input, false, None)?;
                if let Some(stored) =
                    world_data::load_property(&conversation_id.to_string(), CONVERSATION)
                        .map_err(world_error)?
                {
                    let existing: Conversation = serde_json::from_value(property_data(stored)?)
                        .map_err(|_| "invalid-stored-data")?;
                    if raw["method"] != "begin-ensure-create" {
                        return Err("item-exists");
                    }
                    model::create_changes(&input, true, Some(&existing))?;
                    return self.completed(who, conversation_id, vec![conversation_id.to_string()]);
                }
                self.begin(
                    who,
                    conversation_id,
                    "rintawa.chat.create@2",
                    json!(input),
                    vec![conversation_id.to_string()],
                )
            }
            Call::BeginAttributedAppend {
                conversation_id,
                message_id,
                entry_id,
                expected_conversation_revision,
                expected_last_entry_id,
                text,
                attachments,
                attribution,
            }
            | Call::BeginEnsureAttributedAppend {
                conversation_id,
                message_id,
                entry_id,
                expected_conversation_revision,
                expected_last_entry_id,
                text,
                attachments,
                attribution,
            } => {
                if !writer {
                    return Err("access-denied");
                }
                attribution.validate()?;
                let input = attribution::AttributedAppend {
                    conversation_id,
                    message_id,
                    entry_id,
                    expected_conversation_revision,
                    expected_last_entry_id,
                    text,
                    attachments,
                    attribution,
                };
                let schema = if raw["method"] == "begin-ensure-attributed-append" {
                    "rintawa.chat.ensure-attributed-append@2"
                } else {
                    "rintawa.chat.attributed-append@3"
                };
                if schema == "rintawa.chat.ensure-attributed-append@2" && exact_opening(&input)? {
                    return self.completed(
                        who,
                        conversation_id,
                        vec![message_id.to_string(), entry_id.to_string()],
                    );
                }
                self.begin(
                    who,
                    conversation_id,
                    schema,
                    json!(input),
                    vec![message_id.to_string(), entry_id.to_string()],
                )
            }
            Call::BeginFork {
                source_conversation_id,
                conversation_id,
                title,
                expected_conversation_revision,
                expected_last_entry_id,
                target_entry_id,
                target_message_id,
                expected_message_revision,
                action,
                replacement,
            } => {
                if !writer {
                    return Err("access-denied");
                }
                let input = history::Fork {
                    source_conversation_id,
                    conversation_id,
                    title,
                    expected_conversation_revision,
                    expected_last_entry_id,
                    target_entry_id,
                    target_message_id,
                    expected_message_revision,
                    action,
                    replacement,
                };
                if raw["method"] == "begin-ensure-fork" && exact_fork(&input)? {
                    let mut ids = vec![conversation_id.to_string()];
                    if let Some(replacement) = &input.replacement {
                        ids.push(replacement.message_id.to_string());
                    }
                    return self.completed(who, conversation_id, ids);
                }
                if self.operations.len() + self.execution.len() >= 16 {
                    return Err("limit-exceeded");
                }
                let token =
                    URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                let item_ids = vec![conversation_id.to_string()];
                self.operations
                    .admit(
                        token.clone(),
                        who,
                        Pending {
                            ticket: None,
                            conversation_id,
                            item_ids: item_ids.clone(),
                            preparation: Some(Preparation {
                                input,
                                after: None,
                                entries: vec![],
                                ids: vec![],
                                scanned: false,
                            }),
                        },
                    )
                    .map_err(|_| "limit-exceeded")?;
                Ok(json!({"status":"pending","operation":token,"itemIds":item_ids}))
            }
        }
    }
}
fn parse_entry(row: &str, source: Uuid) -> Result<history::Entry, &'static str> {
    let row: Value = serde_json::from_str(row).map_err(|_| "invalid-stored-data")?;
    if row["kind"] != "relation" || row["subject"] != source.to_string() {
        return Err("invalid-stored-data");
    }
    Ok(history::Entry {
        entry_id: Uuid::parse_str(row["id"].as_str().ok_or("invalid-stored-data")?)
            .map_err(|_| "invalid-stored-data")?,
        message_id: Uuid::parse_str(row["object"].as_str().ok_or("invalid-stored-data")?)
            .map_err(|_| "invalid-stored-data")?,
    })
}
fn prepare_fork(work: &mut Preparation) -> Result<Option<Value>, &'static str> {
    let source =
        world_data::load_property(&work.input.source_conversation_id.to_string(), CONVERSATION)
            .map_err(world_error)?
            .ok_or("not-found")?;
    let source: Conversation =
        serde_json::from_value(property_data(source)?).map_err(|_| "invalid-stored-data")?;
    if source.revision != work.input.expected_conversation_revision
        || source.last_entry_id != work.input.expected_last_entry_id
    {
        return Err("stale-context");
    }
    if !work.scanned {
        let maximum = history::max_entries() + 1;
        let rows = world_data::find_relations(
            &[work.input.source_conversation_id.to_string()],
            world_system_snapshot::Direction::Outgoing,
            Some(ENTRY),
            work.after.as_deref(),
            256,
        )
        .map_err(world_error)?;
        for row in &rows {
            let entry = parse_entry(row, work.input.source_conversation_id)?;
            work.after = Some(entry.entry_id.to_string());
            let target = entry.entry_id == work.input.target_entry_id;
            work.entries.push(entry);
            if work.entries.len() > maximum {
                return Err("history-too-large");
            }
            if target && work.input.action != history::Action::Delete {
                work.scanned = true;
                break;
            }
        }
        work.scanned |= rows.len() < 256;
        return Ok(None);
    }
    let count = history::retained(&work.input, &work.entries)?.len();
    if count > history::max_entries() {
        return Err("history-too-large");
    }
    if work.ids.len() < count {
        let ids = world_data::new_item_ids((count - work.ids.len()).min(64) as u32)
            .map_err(world_error)?;
        for id in ids {
            work.ids
                .push(Uuid::parse_str(&id).map_err(|_| "unavailable")?);
        }
        return Ok(None);
    }
    work.ids.sort_unstable();
    serde_json::to_value(history::Command {
        input: work.input.clone(),
        entry_ids: work.ids.clone(),
    })
    .map(Some)
    .map_err(|_| "invalid-request")
}

fn list_conversations(after: Option<Uuid>) -> Result<Value, &'static str> {
    let cursor = after.map(|id| id.to_string());
    let rows =
        world_data::find_properties(CONVERSATION, cursor.as_deref(), 32).map_err(world_error)?;
    let mut items: Vec<Value> = Vec::new();
    let mut next = None;
    let mut budget = crate::page_budget::PageBudget::new(json!({"items":[],"next":Uuid::nil()}))?;
    for (index, row) in rows.iter().enumerate() {
        let record: Value = serde_json::from_str(row).map_err(|_| "invalid-stored-data")?;
        let id = Uuid::parse_str(record["item"].as_str().ok_or("invalid-stored-data")?)
            .map_err(|_| "invalid-stored-data")?;
        // The property scan already contains the authoritative owner-local
        // value. Do not open another snapshot for every listed conversation.
        let conversation: Conversation =
            serde_json::from_value(record["data"].clone()).map_err(|_| "invalid-stored-data")?;
        let entry = json!({"id":id,"conversation":conversation});
        if !budget.try_push(&entry, MAX_REPLY)? {
            if items.is_empty() {
                return Err("message-too-large");
            }
            next = items.last().map(|row| row["id"].clone());
            break;
        }
        items.push(entry);
        if index == 31 {
            next = Some(json!(id));
        }
    }
    Ok(json!({"items":items,"next":next}))
}
// Load only the next needed prefix. A bounded page may stop before the
// remaining rows, so no subsequent batch is read after its cursor is set.
struct MessageReader {
    ids: Vec<Uuid>,
    next: usize,
    end: usize,
    values: std::collections::BTreeMap<Uuid, crate::message_batch::MessageProperties>,
}
impl MessageReader {
    fn new(ids: Vec<Uuid>) -> Self {
        Self {
            ids,
            next: 0,
            end: 0,
            values: Default::default(),
        }
    }
    fn load(&mut self, id: Uuid) -> Result<crate::message_batch::MessageProperties, &'static str> {
        if self.ids.get(self.next) != Some(&id) {
            return Err("invalid-stored-data");
        }
        if self.next == self.end {
            use crate::message_batch::ReadFailure;
            let result = crate::message_batch::read_prefix(&self.ids[self.next..], |ids| {
                world_data::read(
                    &ids.iter().map(ToString::to_string).collect::<Vec<_>>(),
                    &[MESSAGE.into(), attribution::ATTRIBUTION.into()],
                )
                .map_err(|error| match error {
                    world_data::Error::MessageTooLarge => ReadFailure::TooLarge,
                    other => ReadFailure::Failed(world_error(other)),
                })
            })?;
            match result {
                Some((count, values)) => {
                    self.end = self.next + count;
                    self.values = values;
                }
                None => {
                    // One combined Host response may exceed the bound even
                    // though each property is supported independently.
                    let raw = world_data::load_property(&id.to_string(), MESSAGE)
                        .map_err(world_error)?
                        .ok_or("invalid-stored-data")?;
                    let message: Message = serde_json::from_value(property_data(raw)?)
                        .map_err(|_| "invalid-stored-data")?;
                    self.values =
                        std::collections::BTreeMap::from([(id, (message, read_attribution(id)?))]);
                    self.end = self.next + 1;
                }
            }
        }
        self.next += 1;
        self.values.get(&id).cloned().ok_or("invalid-stored-data")
    }
}
// Query in storage order; recent pages are returned in transcript order. A head
// is derived from returned rows, never from separately read conversation metadata.
fn page(conversation: Uuid, cursor: Option<Uuid>, recent: bool) -> Result<Value, &'static str> {
    let id = conversation.to_string();
    let metadata = json!(read_chat(conversation)?);
    let cursor = cursor.map(|id| id.to_string());
    let query = if recent {
        world_data::find_relations_before
    } else {
        world_data::find_relations
    };
    let rows = query(
        &[id],
        world_system_snapshot::Direction::Outgoing,
        Some(ENTRY),
        cursor.as_deref(),
        32,
    )
    .map_err(world_error)?;
    let entries = rows
        .iter()
        .map(|row| parse_entry(row, conversation))
        .collect::<Result<Vec<_>, _>>()?;
    if entries.is_empty() {
        return Ok(page_value(&metadata, &[], None, recent));
    }
    // All canonical UUID cursors are exactly the same encoded length. For
    // a recent page the head is the first (newest) occurrence, even though
    // the response array is reversed. Reserve that exact header once.
    let head = json!(entries[0].entry_id);
    let mut empty = page_value(&metadata, &[], Some(head.clone()), recent);
    if recent {
        empty["head"] = head;
    }
    let mut budget = crate::page_budget::PageBudget::new(empty)?;
    let mut reader = MessageReader::new(entries.iter().map(|entry| entry.message_id).collect());
    let mut items: Vec<Value> = Vec::new();
    let mut next: Option<Value> = None;
    for (index, occurrence) in entries.iter().enumerate() {
        let (message, attribution) = reader.load(occurrence.message_id)?;
        let entry = json!({"entryId":occurrence.entry_id,"messageId":occurrence.message_id,"message":message,"attribution":attribution});
        if !budget.try_push(&entry, MAX_REPLY)? {
            if items.is_empty() {
                return Err("message-too-large");
            }
            next = items.last().map(|row| row["entryId"].clone());
            break;
        }
        items.push(entry);
        if index == 31 {
            next = Some(json!(occurrence.entry_id));
        }
    }
    Ok(page_value(&metadata, &items, next, recent))
}
fn source_membership(conversation: Uuid, entry: Uuid) -> Result<(), &'static str> {
    let raw = world_data::load_item(&entry.to_string())
        .map_err(world_error)?
        .ok_or("invalid-source-boundary")?;
    let row: Value = serde_json::from_str(&raw).map_err(|_| "invalid-stored-data")?;
    if row["kind"] != "relation" || row["subject"] != conversation.to_string() {
        return Err("invalid-source-boundary");
    }
    if parse_entry(&raw, conversation)?.entry_id != entry {
        return Err("invalid-stored-data");
    }
    let tag = world_data::load_property(&entry.to_string(), ENTRY)
        .map_err(world_error)?
        .ok_or("invalid-source-boundary")?;
    if property_data(tag)? != json!({}) {
        return Err("invalid-stored-data");
    }
    Ok(())
}

fn source_window(
    conversation: Uuid,
    format: &str,
    head: Option<Uuid>,
    after: Option<Uuid>,
) -> Result<Value, &'static str> {
    if format != source::FORMAT {
        return Err("unsupported-source-format");
    }
    read_chat(conversation)?;
    source::validate_boundary(head, after)?;
    if let Some(id) = head {
        source_membership(conversation, id)?;
    }
    if let Some(id) = after
        && after != head
    {
        source_membership(conversation, id)?;
    }
    let mut entries = Vec::new();
    if head != after {
        let cursor = after.map(|id| id.to_string());
        // The query itself guarantees the exact ENTRY property filter and
        // outgoing source endpoint. parse_entry checks the returned facts.
        let rows = world_data::find_relations(
            &[conversation.to_string()],
            world_system_snapshot::Direction::Outgoing,
            Some(ENTRY),
            cursor.as_deref(),
            source::MAX_ROWS as u32,
        )
        .map_err(world_error)?;
        for row in &rows {
            let entry = parse_entry(row, conversation)?;
            entries.push(entry);
            if Some(entry.entry_id) >= head {
                break;
            }
        }
    }
    let mut reader = MessageReader::new(entries.iter().map(|entry| entry.message_id).collect());
    source::window(conversation, head, after, &entries, |id| reader.load(id))
}

fn get_message(
    conversation_id: Uuid,
    message_id: Uuid,
    expected_revision: &str,
    entry_id: Uuid,
) -> Result<Value, &'static str> {
    let row = world_data::load_item(&entry_id.to_string())
        .map_err(world_error)?
        .ok_or("not-found")?;
    let row: Value = serde_json::from_str(&row).map_err(|_| "invalid-stored-data")?;
    if row["kind"] != "relation"
        || row["subject"] != conversation_id.to_string()
        || row["object"] != message_id.to_string()
        || world_data::load_property(&entry_id.to_string(), ENTRY)
            .map_err(world_error)?
            .is_none()
    {
        return Err("not-found");
    }
    let membership = Some((conversation_id, message_id, true));
    let conversation = world_data::load_property(&conversation_id.to_string(), CONVERSATION)
        .map_err(world_error)?
        .ok_or("not-found")?;
    let message = world_data::load_property(&message_id.to_string(), MESSAGE)
        .map_err(world_error)?
        .ok_or("not-found")?;
    let conversation: Conversation =
        serde_json::from_value(property_data(conversation)?).map_err(|_| "invalid-stored-data")?;
    let message: Message =
        serde_json::from_value(property_data(message)?).map_err(|_| "invalid-stored-data")?;
    let mut result = model::message_context(
        conversation_id,
        message_id,
        expected_revision,
        &conversation,
        &message,
        membership,
    )?;
    result["attribution"] = json!(read_attribution(message_id)?);
    if let Some(raw) =
        world_data::load_property(&message_id.to_string(), crate::execution::EXPRESSION)
            .map_err(world_error)?
    {
        let cue: rintawa_character_expression::Expression =
            serde_json::from_value(property_data(raw)?).map_err(|_| "invalid-stored-data")?;
        if !cue.is_empty() {
            result["expression"] = json!(cue);
        }
    }
    Ok(result)
}

fn read_opening(id: Uuid) -> Result<Option<opening::Opening>, &'static str> {
    world_data::load_property(&id.to_string(), opening::KEY)
        .map_err(world_error)?
        .map(|raw| serde_json::from_value(property_data(raw)?).map_err(|_| "invalid-stored-data"))
        .transpose()
}
fn evaluate_opening(payload: &Value) -> Result<Value, String> {
    let input: opening::Selection =
        serde_json::from_value(payload.clone()).map_err(|_| "invalid-command")?;
    let conversation = snapshot_conversation(input.conversation_id)?;
    let rows = world_system_snapshot::find_relations(
        &[input.conversation_id.to_string()],
        world_system_snapshot::Direction::Outgoing,
        Some(ENTRY),
        None,
        2,
    )
    .map_err(|_| "snapshot-unavailable")?;
    let entries = rows
        .iter()
        .map(|r| parse_entry(r, input.conversation_id))
        .collect::<Result<Vec<_>, _>>()?;
    let marker: Option<opening::Opening> =
        world_system_snapshot::load_property(&input.conversation_id.to_string(), opening::KEY)
            .map_err(|_| "snapshot-unavailable")?
            .map(property_data)
            .transpose()?
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| "invalid-stored-data")?;
    let previous = if let [entry] = entries.as_slice() {
        let read = |key: &str| -> Result<Value, String> {
            world_system_snapshot::load_property(&entry.message_id.to_string(), key)
                .map_err(|_| "snapshot-unavailable")?
                .map(property_data)
                .transpose()?
                .ok_or("invalid-stored-data".into())
        };
        Some((
            serde_json::from_value::<Message>(read(MESSAGE)?).map_err(|_| "invalid-stored-data")?,
            serde_json::from_value::<attribution::Attribution>(read(attribution::ATTRIBUTION)?)
                .map_err(|_| "invalid-stored-data")?,
        ))
    } else {
        None
    };
    if !system_item(input.attribution.actor_id)?.is_some_and(|v| v["kind"] == "object") {
        return Err("speaker-not-found".into());
    }
    opening::changes(
        &input,
        &conversation,
        &entries,
        previous.as_ref().map(|(m, a)| (m, a)),
        marker.as_ref(),
        system_item(input.message_id)?.is_some(),
        system_item(input.entry_id)?.is_some(),
    )
    .map_err(str::to_owned)
}

fn read_attribution(id: Uuid) -> Result<Option<attribution::Attribution>, &'static str> {
    world_data::load_property(&id.to_string(), attribution::ATTRIBUTION)
        .map_err(world_error)?
        .map(|raw| {
            let data: attribution::Attribution =
                serde_json::from_value(property_data(raw)?).map_err(|_| "invalid-stored-data")?;
            data.validate().map_err(|_| "invalid-stored-data")?;
            Ok(data)
        })
        .transpose()
}
fn system_item(id: Uuid) -> Result<Option<Value>, String> {
    world_system_snapshot::load_item(&id.to_string())
        .map_err(|_| String::from("snapshot-unavailable"))?
        .map(|text| serde_json::from_str(&text).map_err(|_| "invalid-stored-data".into()))
        .transpose()
}
fn evaluate_fork(payload: &Value) -> Result<Value, String> {
    let command: history::Command =
        serde_json::from_value(payload.clone()).map_err(|_| "invalid-command")?;
    let input = &command.input;
    let maximum = history::max_entries();
    if command.entry_ids.len() > maximum {
        return Err("history-too-large".into());
    }
    if !system_item(input.source_conversation_id)?.is_some_and(|item| item["kind"] == "object") {
        return Err("not-found".into());
    }
    let source = world_system_snapshot::load_property(
        &input.source_conversation_id.to_string(),
        CONVERSATION,
    )
    .map_err(|_| "snapshot-unavailable")?
    .ok_or("not-found")?;
    let source: Conversation =
        serde_json::from_value(property_data(source).map_err(str::to_owned)?)
            .map_err(|_| "invalid-stored-data")?;
    if source.revision != input.expected_conversation_revision
        || source.last_entry_id != input.expected_last_entry_id
    {
        return Err("stale-context".into());
    }
    let target =
        world_system_snapshot::load_property(&input.target_message_id.to_string(), MESSAGE)
            .map_err(|_| "snapshot-unavailable")?
            .ok_or("not-found")?;
    let target: Message = serde_json::from_value(property_data(target).map_err(str::to_owned)?)
        .map_err(|_| "invalid-stored-data")?;
    let mut entries = Vec::new();
    let mut after = None;
    'scan: loop {
        let rows = world_system_snapshot::find_relations(
            &[input.source_conversation_id.to_string()],
            world_system_snapshot::Direction::Outgoing,
            Some(ENTRY),
            after.as_deref(),
            256,
        )
        .map_err(|_| "snapshot-unavailable")?;
        for row in &rows {
            let entry = parse_entry(row, input.source_conversation_id).map_err(str::to_owned)?;
            after = Some(entry.entry_id.to_string());
            let reached = entry.entry_id == input.target_entry_id;
            entries.push(entry);
            if entries.len() > maximum + 1 {
                return Err("history-too-large".into());
            }
            if reached && input.action != history::Action::Delete {
                break 'scan;
            }
        }
        if rows.len() < 256 {
            break;
        }
    }
    if input.action == history::Action::Regenerate {
        let index = entries
            .iter()
            .position(|e| e.entry_id == input.target_entry_id)
            .ok_or("not-found")?;
        let previous = index
            .checked_sub(1)
            .and_then(|index| entries.get(index))
            .ok_or("regeneration-unavailable")?;
        let previous =
            world_system_snapshot::load_property(&previous.message_id.to_string(), MESSAGE)
                .map_err(|_| "snapshot-unavailable")?
                .ok_or("invalid-stored-data")?;
        let previous: Message =
            serde_json::from_value(property_data(previous).map_err(str::to_owned)?)
                .map_err(|_| "invalid-stored-data")?;
        if previous.role != "user" {
            return Err("regeneration-unavailable".into());
        }
    }
    let mut ids = vec![];
    let target_item = system_item(input.conversation_id)?;
    if target_item
        .as_ref()
        .is_some_and(|item| item["kind"] != "object")
        || world_system_snapshot::load_property(&input.conversation_id.to_string(), CONVERSATION)
            .map_err(|_| "snapshot-unavailable")?
            .is_some()
    {
        return Err("item-exists".into());
    }
    ids.extend(command.entry_ids.iter().copied());
    if let Some(replacement) = &input.replacement {
        ids.push(replacement.message_id);
    }
    // Bound host calls using the existing snapshot batch read, including collision checks.
    for batch in ids.chunks(64) {
        let data = world_system_snapshot::read(
            &batch.iter().map(Uuid::to_string).collect::<Vec<_>>(),
            &[],
        )
        .map_err(|_| "snapshot-unavailable")?;
        let data: Value = serde_json::from_str(&data).map_err(|_| "invalid-stored-data")?;
        if !data["items"]
            .as_array()
            .ok_or("invalid-stored-data")?
            .is_empty()
        {
            return Err("item-exists".into());
        }
    }
    let mut tx = history::changes(
        &command,
        &source,
        &target,
        &entries,
        target_item.is_some(),
        false,
    )?;
    if let Some(replacement) = &input.replacement
        && let Some(raw) = world_system_snapshot::load_property(
            &input.target_message_id.to_string(),
            attribution::ATTRIBUTION,
        )
        .map_err(|_| "snapshot-unavailable")?
    {
        let attribution: attribution::Attribution =
            serde_json::from_value(property_data(raw).map_err(str::to_owned)?)
                .map_err(|_| "invalid-stored-data")?;
        attribution.validate()?;
        tx["changes"]
            .as_array_mut()
            .unwrap()
            .push(attribution::attribution_change(
                replacement.message_id,
                &attribution,
            ));
    }
    if tx.to_string().len() > history::MAX_TRANSACTION_BYTES {
        return Err("history-too-large".into());
    }
    Ok(tx)
}

fn page_value(metadata: &Value, items: &[Value], next: Option<Value>, recent: bool) -> Value {
    if recent {
        json!({"conversation":metadata,"items":items.iter().rev().collect::<Vec<_>>(),"older":next,"head":items.first().map(|row|&row["entryId"])})
    } else {
        json!({"conversation":metadata,"items":items,"next":next})
    }
}
fn entries(id: Uuid, stop: Option<Uuid>) -> Result<Vec<history::Entry>, &'static str> {
    let mut items = Vec::new();
    let mut after: Option<String> = None;
    loop {
        let rows = world_data::find_relations(
            &[id.to_string()],
            world_system_snapshot::Direction::Outgoing,
            Some(ENTRY),
            after.as_deref(),
            256,
        )
        .map_err(world_error)?;
        for row in &rows {
            let entry = parse_entry(row, id)?;
            after = Some(entry.entry_id.to_string());
            items.push(entry);
            if stop == Some(entry.entry_id) {
                return Ok(items);
            }
            if items.len() > history::max_entries() {
                return Err("history-too-large");
            }
        }
        if rows.len() < 256 {
            return Ok(items);
        }
    }
}

fn exact_fork(input: &history::Fork) -> Result<bool, &'static str> {
    let raw = world_data::load_property(&input.conversation_id.to_string(), CONVERSATION)
        .map_err(world_error)?;
    let Some(raw) = raw else { return Ok(false) };
    let target: Conversation =
        serde_json::from_value(property_data(raw)?).map_err(|_| "invalid-stored-data")?;
    let source = read_chat(input.source_conversation_id)?;
    if source.revision != input.expected_conversation_revision
        || source.last_entry_id != input.expected_last_entry_id
    {
        return Err("stale-context");
    }
    let source_entries = entries(
        input.source_conversation_id,
        if input.action == history::Action::Delete {
            None
        } else {
            Some(input.target_entry_id)
        },
    )?;
    let expected = history::retained(input, &source_entries)?;
    let actual = entries(input.conversation_id, None)?;
    if target.version != input.version(&source)
        || target.title != input.title
        || target.revision != "1"
        || target.last_entry_id != actual.last().map(|entry| entry.entry_id)
        || actual
            .iter()
            .map(|entry| entry.message_id)
            .collect::<Vec<_>>()
            != expected
    {
        return Err("conflicting-initialization");
    }
    if let Some(replacement) = &input.replacement {
        let raw = world_data::load_property(&replacement.message_id.to_string(), MESSAGE)
            .map_err(world_error)?
            .ok_or("conflicting-initialization")?;
        let message: Message =
            serde_json::from_value(property_data(raw)?).map_err(|_| "invalid-stored-data")?;
        if message.text != replacement.text
            || message.attachments != replacement.attachments
            || message.revision != "1"
        {
            return Err("conflicting-initialization");
        }
    }
    Ok(true)
}

fn exact_opening(input: &attribution::AttributedAppend) -> Result<bool, &'static str> {
    let item = world_data::load_item(&input.entry_id.to_string()).map_err(world_error)?;
    if item.is_none() {
        return Ok(false);
    }
    let relation: Value =
        serde_json::from_str(&item.unwrap()).map_err(|_| "invalid-stored-data")?;
    let edge = if relation["kind"] == "relation" {
        Some((
            Uuid::parse_str(relation["subject"].as_str().ok_or("invalid-stored-data")?)
                .map_err(|_| "invalid-stored-data")?,
            Uuid::parse_str(relation["object"].as_str().ok_or("invalid-stored-data")?)
                .map_err(|_| "invalid-stored-data")?,
            world_data::load_property(&input.entry_id.to_string(), ENTRY)
                .map_err(world_error)?
                .is_some(),
        ))
    } else {
        None
    };
    let c = read_chat(input.conversation_id)?;
    let m: Message = serde_json::from_value(property_data(
        world_data::load_property(&input.message_id.to_string(), MESSAGE)
            .map_err(world_error)?
            .ok_or("conflicting-initialization")?,
    )?)
    .map_err(|_| "invalid-stored-data")?;
    let a = read_attribution(input.message_id)?.ok_or("conflicting-initialization")?;
    attribution::ensure_exact(input, &c, &m, &a, edge)?;
    Ok(true)
}
impl exports::rintawa::engine::world_system::Guest for Chat {
    fn evaluate(command: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        use exports::rintawa::engine::world_system::Error;
        let result = (|| -> Result<Value, String> {
            let envelope: Value =
                rintawa_execution_contracts::decode(command.as_bytes()).map_err(str::to_owned)?;
            if let Some(tx) = execution_service::evaluate(&envelope).map_err(str::to_owned)? {
                return Ok(tx);
            }
            match envelope["schema"].as_str() {
                Some("rintawa.chat.set-trash@1") => {
                    let input: model::SetTrash =
                        serde_json::from_value(envelope["payload"].clone())
                            .map_err(|_| "invalid-command")?;
                    let root = snapshot_conversation(input.conversation_id)?;
                    model::trash_changes(input, root).map_err(str::to_owned)
                }
                Some("rintawa.chat.create@2") => {
                    let input: Create = serde_json::from_value(envelope["payload"].clone())
                        .map_err(|_| "invalid-command")?;
                    let item = system_item(input.conversation_id)?;
                    if item.as_ref().is_some_and(|v| v["kind"] != "object") {
                        return Err("item-exists".into());
                    }
                    let existing = world_system_snapshot::load_property(
                        &input.conversation_id.to_string(),
                        CONVERSATION,
                    )
                    .map_err(|_| "snapshot-unavailable")?
                    .map(property_data)
                    .transpose()
                    .map_err(str::to_owned)?
                    .map(serde_json::from_value::<Conversation>)
                    .transpose()
                    .map_err(|_| "invalid-stored-data")?;
                    model::create_changes(&input, item.is_some(), existing.as_ref())?
                        .ok_or("conflicting-initialization".into())
                }
                Some("rintawa.chat.attributed-append@3")
                | Some("rintawa.chat.ensure-attributed-append@2") => {
                    let input: attribution::AttributedAppend =
                        serde_json::from_value(envelope["payload"].clone())
                            .map_err(|_| "invalid-command")?;
                    let c = snapshot_conversation(input.conversation_id)?;
                    if !system_item(input.attribution.actor_id)?
                        .is_some_and(|v| v["kind"] == "object")
                    {
                        return Err("speaker-not-found".into());
                    }
                    attribution::append_changes(
                        &input,
                        &c,
                        system_item(input.message_id)?.is_some(),
                        system_item(input.entry_id)?.is_some(),
                    )
                    .map_err(str::to_owned)
                }
                Some(opening::COMMAND) => evaluate_opening(&envelope["payload"]),
                Some("rintawa.chat.fork@2") => evaluate_fork(&envelope["payload"]),
                _ => Err("invalid-command".into()),
            }
        })();
        result.map(|v| v.to_string()).map_err(Error::Rejected)
    }
}
rintawa_guest_sdk::domain::export!(Chat with_types_in rintawa_guest_sdk::domain);
