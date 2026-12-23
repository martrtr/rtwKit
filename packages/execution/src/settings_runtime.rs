//! Owner-scoped settings ingress; the general administrative command stays closed.
use super::{caller, profile, response, runtime_context, transport, world_data};
use crate::settings::{self, SetDeadline};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa_domain_operations::{Operations, Outcome};
use rintawa_execution_contracts as x;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    List {
        after: Option<Uuid>,
    },
    BeginSetDeadline {
        profile_id: Uuid,
        expected_revision: String,
        deadline_millis: u32,
    },
    Status {
        operation: String,
    },
    Release {
        operation: String,
    },
}
struct Work {
    ticket: u64,
    profile: Uuid,
}
#[derive(Default)]
pub struct Settings {
    declaration: Option<u64>,
    replies: super::replies::Replies,
    operations: Operations<Work>,
}
impl Settings {
    pub fn close(&mut self) {
        for work in self.operations.drain_pending() {
            let _ = world_data::close(work.ticket);
        }
    }
    pub fn tick(&mut self) {
        for token in self.operations.pending_ids() {
            let work = self.operations.work_mut(&token).unwrap();
            let result = match world_data::poll(work.ticket) {
                Ok(world_data::TicketStatus::Pending) => continue,
                Ok(world_data::TicketStatus::Committed) => {
                    let _ = transport::publish(
                        "rintawa/execution/profiles-changed/v1",
                        json!({"v":1,"resource":work.profile})
                            .to_string()
                            .as_bytes(),
                    );
                    Outcome::Committed {
                        item_ids: vec![work.profile.to_string()],
                    }
                }
                Ok(world_data::TicketStatus::Failed(reason)) => Outcome::Failed { reason },
                Err(_) => {
                    let _ = world_data::close(work.ticket);
                    Outcome::Unknown {
                        item_ids: vec![work.profile.to_string()],
                    }
                }
            };
            let _ = self.operations.finish(&token, result);
        }
        let Some(declaration) = self.declaration else {
            self.declaration = transport::declare_polled(settings::POINT).ok();
            return;
        };
        for _ in 0..4 {
            if !self.replies.flush() {
                break;
            }
            let Ok(Some(query)) = transport::next_query(declaration) else {
                break;
            };
            let reply = response(self.dispatch(&query.caller, &query.payload));
            if !self.replies.send(query.handle, Some(&reply)) {
                break;
            }
        }
    }
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        let context = runtime_context::current().map_err(|_| "unavailable")?;
        if context.world_id.is_none()
            || !settings::editor(
                &context.principal.instance_id,
                &p.instance_id,
                &p.component_id,
            )
        {
            return Err("access-denied");
        }
        let who = caller(p);
        match x::decode::<Request>(bytes)? {
            Request::List { after } => {
                let rows = world_data::find_properties(
                    x::PROFILE,
                    after.map(|id| id.to_string()).as_deref(),
                    16,
                )
                .map_err(|_| "unavailable")?;
                let mut items = Vec::new();
                let mut next = None;
                for raw in rows {
                    let row = x::decode::<Value>(raw.as_bytes())?;
                    let id: Uuid = serde_json::from_value(row["item"].clone())
                        .map_err(|_| "invalid-profile")?;
                    let p = profile(id)?;
                    items.push(json!({"id":id,"revision":p.revision,"deadlineMillis":p.limits.deadline_millis}));
                    next = Some(id);
                }
                if items.len() < 16 {
                    next = None;
                }
                Ok(json!({"items":items,"next":next,"maxDeadlineMillis":x::MAX_DEADLINE_MILLIS}))
            }
            Request::BeginSetDeadline {
                profile_id,
                expected_revision,
                deadline_millis,
            } => {
                let set = SetDeadline {
                    profile_id,
                    expected_revision,
                    deadline_millis,
                };
                settings::update(&profile(profile_id)?, &set)?;
                let token = URL_SAFE_NO_PAD
                    .encode(super::host::random_bytes(32).map_err(|_| "unavailable")?);
                // Reserve capacity before admitting the durable command.
                self.operations
                    .admit(
                        token.clone(),
                        who.clone(),
                        Work {
                            ticket: 0,
                            profile: profile_id,
                        },
                    )
                    .map_err(|_| "limit-exceeded")?;
                match world_data::submit(settings::COMMAND, &json!(set).to_string()) {
                    Ok(ticket) => self.operations.work_mut(&token).unwrap().ticket = ticket,
                    Err(_) => {
                        let _ = self.operations.release(&token, &who);
                        let _ = self.operations.finish(
                            &token,
                            Outcome::Failed {
                                reason: "unavailable".into(),
                            },
                        );
                        return Err("unavailable");
                    }
                }
                Ok(json!({"status":"pending","operation":token,"itemIds":[profile_id]}))
            }
            Request::Status { operation } => match self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
            {
                Some(result) => serde_json::to_value(result).map_err(|_| "unavailable"),
                None => Ok(json!({"status":"pending"})),
            },
            Request::Release { operation } => {
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(Value::Null)
            }
        }
    }
}
