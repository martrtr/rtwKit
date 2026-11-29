//! Callable Chat owner. Domain captures are plain guarded data, not a second
//! operation system; only publication consumes the existing shared16-slot budget.
use super::replies;
use super::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use crate::execution as e;
use crate::{model::Message, participants};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa_domain_operations::{Caller, Operations};
use rintawa_execution_contracts::{self as x, context::*};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
#[path = "../../../crates/execution-contracts/src/guest_admission.rs"]
pub(super) mod admission;
struct Write {
    ticket: u64,
    command: e::Command,
}
struct Terminal {
    reply: x::ProviderReply,
    expires: u64,
}
#[derive(Default)]
pub(super) struct Service {
    replies: replies::Replies,
    declaration: Option<u64>,
    operations: Operations<Write, Terminal>,
}
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T, &'static str> {
    x::decode(&x::encode(v)?)
}
fn world() -> Result<Uuid, &'static str> {
    runtime_context::current()
        .map_err(|_| "unavailable")?
        .world_id
        .ok_or("world-required")?
        .parse()
        .map_err(|_| "unavailable")
}
fn property(id: Uuid, key: &str, snapshot: bool) -> Result<Option<Value>, &'static str> {
    let raw = if snapshot {
        world_system_snapshot::load_property(&id.to_string(), key)
            .map_err(|_| "snapshot-unavailable")?
    } else {
        world_data::load_property(&id.to_string(), key).map_err(|_| "unavailable")?
    };
    raw.map(|s| x::decode::<Value>(s.as_bytes()).map(|v| v["data"].clone()))
        .transpose()
}
fn boundary(guard: &e::Guard, snapshot: bool) -> Result<Option<(Uuid, Uuid, bool)>, &'static str> {
    let Some(head) = guard.head else {
        return Ok(None);
    };
    let raw = if snapshot {
        world_system_snapshot::load_item(&head.to_string()).map_err(|_| "snapshot-unavailable")?
    } else {
        world_data::load_item(&head.to_string()).map_err(|_| "unavailable")?
    }
    .ok_or("stale-context")?;
    let item: Value = x::decode(raw.as_bytes())?;
    if item["kind"] != "relation" {
        return Err("stale-context");
    }
    let source: Uuid = parse(&item["subject"])?;
    let message: Uuid = parse(&item["object"])?;
    let tag = property(head, super::ENTRY, snapshot)? == Some(json!({}));
    Ok(Some((source, message, tag)))
}
fn user(guard: &e::Guard, snapshot: bool) -> Result<Option<Message>, &'static str> {
    guard
        .user_message_id
        .map(|id| {
            property(id, super::MESSAGE, snapshot)?
                .map(|v| parse(&v))
                .transpose()?
                .ok_or("stale-context")
        })
        .transpose()
}
fn checked(
    guard: &e::Guard,
    run: Uuid,
    history: bool,
) -> Result<(e::Recent, Option<participants::Participants>), &'static str> {
    guard.require_scope(world()?, run)?;
    let (conversation, context) = super::read_chat(guard.conversation_id)?;
    let roster = super::read_participants(guard.conversation_id)?;
    let last = user(guard, false)?;
    guard.check(&conversation, roster.is_some(), last.as_ref())?;
    if let Some((source, message, tag)) = boundary(guard, false)?
        && (source != guard.conversation_id
            || !tag
            || guard.user_message_id.is_some_and(|id| id != message))
    {
        return Err("stale-context");
    }
    let recent = if history {
        e::recent_page(super::page(guard.conversation_id, None, true)?)?
    } else {
        e::Recent {
            conversation,
            items: vec![],
            context: context.map(|c| serde_json::to_value(c).unwrap()),
        }
    };
    let (again, _) = super::read_chat(guard.conversation_id)?;
    guard.check(&again, roster.is_some(), last.as_ref())?;
    Ok((recent, roster))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Captured {
    capture: e::Guard,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    capture: e::Guard,
    collection: String,
    after: String,
}
fn capture_reply(
    guard: e::Guard,
    recent: &e::Recent,
    roster: Option<&participants::Participants>,
) -> Result<Value, &'static str> {
    let subject = e::collection("subjects", recent, roster, guard.conversation_id)?;
    let refs = e::collection("contextRefs", recent, roster, guard.conversation_id)?;
    let history = e::collection("history", recent, roster, guard.conversation_id)?;
    Ok(
        json!({"capture":guard,"subjects":e::page(&subject,None)?,"contextRefs":e::page(&refs,None)?,"history":e::page(&history,None)?}),
    )
}
fn descriptor() -> Value {
    let operations=[("capture",SOURCE_INPUT,SOURCE,x::Effect::Read),("page",SOURCE_INPUT,SOURCE,x::Effect::Read),("revalidate",SOURCE_INPUT,SOURCE,x::Effect::Read),("finalize",OUTPUT_INPUT,OUTPUT,x::Effect::Effect)].map(|(operation,input,output,effect)|json!({"operation":operation,"inputSchema":input,"outputSchema":output,"effect":effect,"examples":[],"preconditions":["owner admission; same World/run; captured revisions and head"],"limits":{"maxValueBytes":57344,"sharedOperations":16}}));
    json!({"contract":"rintawa.execution-call@1","operations":operations})
}
pub(super) fn register() {
    admission::register("rintawa.chat");
    world_registration::register_world_schema(
        "rintawa.chat.execution",
        1,
        world_registration::SchemaKind::Property,
        world_registration::SchemaOwnership::Exclusive,
        &crate::configuration::schema().to_string(),
    )
    .expect("Chat execution configuration");
    world_registration::register_world_schema(
        "rintawa.chat.configure-execution",
        1,
        world_registration::SchemaKind::Command,
        world_registration::SchemaOwnership::Exclusive,
        &x::configuration_command_schema(crate::configuration::schema()).to_string(),
    )
    .expect("Chat execution configuration command");
    world_registration::register_world_schema(
        "rintawa.chat.finalize-execution",
        1,
        world_registration::SchemaKind::Command,
        world_registration::SchemaOwnership::Exclusive,
        &e::command_schema().to_string(),
    )
    .expect("Chat publication command");
}
pub(super) fn evaluate(envelope: &Value) -> Result<Option<Value>, &'static str> {
    if let Some(tx) = admission::evaluate("rintawa.chat", envelope)? {
        return Ok(Some(tx));
    }
    if envelope["schema"] == crate::configuration::COMMAND {
        let set: x::Configure = parse(&envelope["payload"])?;
        if set.item_id.to_string() != admission::ITEM {
            return Err("invalid-configuration-object");
        }
        let item = world_system_snapshot::load_item(admission::ITEM)
            .map_err(|_| "snapshot-unavailable")?;
        if let Some(raw) = &item
            && x::decode::<Value>(raw.as_bytes())?["kind"] != "object"
        {
            return Err("invalid-configuration-object");
        }
        let current = property(set.item_id, crate::configuration::KEY, true)?;
        return x::configure_changes(
            crate::configuration::KEY,
            &envelope["origin"],
            &set,
            current.as_ref(),
            item.is_some(),
            |v| parse::<crate::configuration::Execution>(v)?.validate(),
        )
        .map(Some);
    }
    if envelope["schema"] != e::FINALIZE {
        return Ok(None);
    }
    let input: e::Command = parse(&envelope["payload"])?;
    let guard = &input.publish.capture;
    let conversation =
        super::snapshot_conversation(guard.conversation_id).map_err(|_| "snapshot-unavailable")?;
    let roster =
        super::snapshot_participants(guard.conversation_id).map_err(|_| "snapshot-unavailable")?;
    if let Some(subject) = input.publish.subject
        && super::system_item(subject)
            .map_err(|_| "snapshot-unavailable")?
            .is_none_or(|v| v["kind"] != "object")
    {
        return Err("speaker-not-found");
    }
    let user = user(guard, true)?;
    let tx = e::publication_changes(
        &input,
        &conversation,
        roster.as_ref(),
        user.as_ref(),
        boundary(guard, true)?,
        super::system_item(input.message_id)
            .map_err(|_| "snapshot-unavailable")?
            .is_some(),
        super::system_item(input.entry_id)
            .map_err(|_| "snapshot-unavailable")?
            .is_some(),
    )?;
    Ok(Some(tx))
}
impl Service {
    pub(super) fn len(&self) -> usize {
        self.operations.len()
    }
    pub(super) fn tick(&mut self, now: Option<u64>, old_slots: usize) {
        if let Some(now) = now {
            self.operations.retain_terminal(|r| r.expires > now);
            for token in self.operations.pending_ids() {
                let work = self.operations.work_mut(&token).unwrap();
                let reply = match world_data::poll(work.ticket) {
                    Ok(world_data::TicketStatus::Pending) => continue,
                    Ok(world_data::TicketStatus::Committed) => {
                        let command = &work.command;
                        let next = command
                            .publish
                            .capture
                            .next(command.entry_id)
                            .expect("validated publication revision");
                        let receipt = json!({"conversationId":command.publish.capture.conversation_id,"messageId":command.message_id,"entryId":command.entry_id,"revision":next.revision,"capture":next,"interrupted":command.publish.interrupted});
                        let _ = transport::publish(
                            "rintawa/chat/changed/v1",
                            json!({"v":1,"resource":command.publish.capture.conversation_id})
                                .to_string()
                                .as_bytes(),
                        );
                        x::ProviderReply::completed(OUTPUT, receipt.clone(), receipt)
                    }
                    Ok(world_data::TicketStatus::Failed(code)) => {
                        failed(&code, x::Outcome::NotStarted)
                    }
                    Err(_) => {
                        let _ = world_data::close(work.ticket);
                        failed("publication-outcome-unknown", x::Outcome::Unknown)
                    }
                };
                let _ = self.operations.finish(
                    &token,
                    Terminal {
                        reply,
                        expires: now.saturating_add(120000),
                    },
                );
            }
        }
        let Some(declaration) = self.declaration else {
            self.declaration = transport::declare_polled(x::CALL).ok();
            return;
        };
        for _ in 0..4 {
            if !self.replies.flush() {
                break;
            }
            let Ok(Some(query)) = transport::next_query(declaration) else {
                break;
            };
            let result = self.dispatch(&query.caller, &query.payload, now, old_slots);
            let envelope = match result {
                Ok(value) => json!({"ok":true,"value":value}),
                Err(code) => json!({"ok":false,"error":{"code":code}}),
            };
            let bytes = x::encode(&envelope).unwrap_or_else(|_| {
                br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec()
            });
            if !self.replies.send(query.handle, Some(&bytes)) {
                break;
            }
        }
    }
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
        now: Option<u64>,
        old_slots: usize,
    ) -> Result<Value, &'static str> {
        let request: x::ProviderRequest = x::decode(bytes)?;
        let who = caller(p);
        match request {
            x::ProviderRequest::Describe => Ok(descriptor()),
            x::ProviderRequest::Status { operation, .. } => Ok(
                match self
                    .operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?
                {
                    Some(t) => serde_json::to_value(&t.reply).unwrap(),
                    None => pending(&operation),
                },
            ),
            x::ProviderRequest::Cancel { operation, .. } => {
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({"status":"requested"}))
            }
            x::ProviderRequest::Release { operation } => {
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
            x::ProviderRequest::Invoke {
                run_id,
                operation,
                input_schema,
                input,
                ..
            } => {
                let output_schema = if operation == "finalize" {
                    OUTPUT
                } else {
                    SOURCE
                };
                let result = (|| -> Result<Value, &'static str> {
                    if !admission::permits("rintawa.chat", p, &operation) {
                        return Err("access-denied");
                    }
                    match operation.as_str() {
                        "capture" if input_schema == SOURCE_INPUT => {
                            let guard = if let Ok(c) = parse::<Captured>(&input) {
                                c.capture
                            } else {
                                let start: e::Start = parse(&input)?;
                                let recent: e::Recent = e::recent_page(super::page(
                                    start.conversation_id,
                                    None,
                                    true,
                                )?)?;
                                let roster = super::read_participants(start.conversation_id)?;
                                e::capture(&start, world()?, run_id, &recent, roster.as_ref())?
                            };
                            if !guard.group && guard.user_message_id.is_none() {
                                return Err("new-user-message-required");
                            }
                            let (recent, roster) = checked(&guard, run_id, true)?;
                            Ok(serde_json::to_value(x::ProviderReply::completed(
                                SOURCE,
                                capture_reply(guard, &recent, roster.as_ref())?,
                                Value::Null,
                            ))
                            .unwrap())
                        }
                        "page" if input_schema == SOURCE_INPUT => {
                            let page: Page = parse(&input)?;
                            let (recent, roster) =
                                checked(&page.capture, run_id, page.collection == "history")?;
                            let items = e::collection(
                                &page.collection,
                                &recent,
                                roster.as_ref(),
                                page.capture.conversation_id,
                            )?;
                            Ok(serde_json::to_value(x::ProviderReply::completed(
                                SOURCE,
                                e::page(&items, Some(&page.after))?,
                                Value::Null,
                            ))
                            .unwrap())
                        }
                        "revalidate" if input_schema == SOURCE_INPUT => {
                            let c: Captured = parse(&input)?;
                            checked(&c.capture, run_id, false)?;
                            Ok(serde_json::to_value(x::ProviderReply::completed(
                                SOURCE,
                                json!({"valid":true}),
                                Value::Null,
                            ))
                            .unwrap())
                        }
                        "finalize" if input_schema == OUTPUT_INPUT => {
                            let now = now.ok_or("clock-unavailable")?;
                            if self.operations.len() + old_slots >= 16 {
                                return Err("limit-exceeded");
                            }
                            let publish: e::Publish = parse(&input)?;
                            checked(&publish.capture, run_id, false)?;
                            // This checks input shape before admission; atomic guards are
                            // checked again by the owner System against its snapshot.
                            publish.capture.next(Uuid::nil())?;
                            let ids = world_data::new_item_ids(2).map_err(|_| "unavailable")?;
                            let command = e::Command {
                                publish,
                                message_id: ids[0].parse().map_err(|_| "unavailable")?,
                                entry_id: ids[1].parse().map_err(|_| "unavailable")?,
                            };
                            let token = URL_SAFE_NO_PAD
                                .encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                            self.operations
                                .admit(
                                    token.clone(),
                                    who.clone(),
                                    Write {
                                        ticket: 0,
                                        command: command.clone(),
                                    },
                                )
                                .map_err(|_| "limit-exceeded")?;
                            match world_data::submit(
                                e::FINALIZE,
                                &serde_json::to_string(&command).unwrap(),
                            ) {
                                Ok(ticket) => {
                                    self.operations.work_mut(&token).unwrap().ticket = ticket
                                }
                                Err(_) => {
                                    let _ = self.operations.release(&token, &who);
                                    let _ = self.operations.finish(
                                        &token,
                                        Terminal {
                                            reply: failed(
                                                "publication-not-admitted",
                                                x::Outcome::NotStarted,
                                            ),
                                            expires: now,
                                        },
                                    );
                                    return Err("publication-not-admitted");
                                }
                            }
                            Ok(pending(&token))
                        }
                        _ => Err("unsupported-operation"),
                    }
                })();
                result.or_else(|code| {
                    let mut reply = failed(code, x::Outcome::NotStarted);
                    reply.output_schema = output_schema.into();
                    Ok(serde_json::to_value(reply).unwrap())
                })
            }
        }
    }
}
fn pending(token: &str) -> Value {
    json!({"status":"pending","operation":token,"outputSchema":OUTPUT,"value":null,"error":null,"receipt":null,"progress":[],"next":null})
}
fn failed(code: &str, outcome: x::Outcome) -> x::ProviderReply {
    x::ProviderReply {
        status: if outcome == x::Outcome::Unknown {
            x::Status::Unknown
        } else {
            x::Status::Failed
        },
        operation: None,
        output_schema: OUTPUT.into(),
        value: Value::Null,
        error: Some(x::Failure {
            code: code.into(),
            outcome,
        }),
        receipt: Value::Null,
        progress: vec![],
        next: None,
    }
}
