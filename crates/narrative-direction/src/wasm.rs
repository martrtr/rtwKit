#[path = "../../domain-operations/src/guest_queries.rs"]
pub(crate) mod queries;
#[path = "../../domain-operations/src/guest_reply.rs"]
mod replies;
use crate::{Input, inference::Inference};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa_domain_operations::{Caller, Operations};
use rintawa_execution_contracts::{self as x, context::*};
use serde_json::{Value, json};
use std::cell::RefCell;
wit_bindgen::generate!({path:"../../wit",world:"domain-plugin"});
use rintawa::engine::{
    host, registration, runtime_context, runtime_tasks, transport, world_data, world_registration,
    world_system_snapshot,
};
#[path = "../../execution-contracts/src/guest_admission.rs"]
mod admission;
struct Component;
struct Work {
    input: Input,
    inference: Inference,
    cancelled: bool,
}
struct Terminal {
    reply: x::ProviderReply,
    expires: u64,
}
#[derive(Default)]
struct State {
    replies: replies::Replies,
    task: Option<u64>,
    declaration: Option<u64>,
    operations: Operations<Work, Terminal>,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn failed(code: &str, outcome: x::Outcome) -> x::ProviderReply {
    x::ProviderReply {
        status: x::Status::Failed,
        operation: None,
        output_schema: DIRECTION.into(),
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
fn pending(token: &str) -> Value {
    json!({"status":"pending","operation":token,"outputSchema":DIRECTION,"value":null,"error":null,"receipt":null,"progress":[],"next":null})
}
fn descriptor() -> Value {
    json!({"contract":"rintawa.execution-call@1","operations":[{"operation":"choose","inputSchema":DIRECTION_INPUT,"outputSchema":DIRECTION,"effect":"effect","examples":[],"preconditions":["explicit owner ACL; public inputs only; own inference admission for group analysis"],"limits":{"sharedOperations":16,"subjects":512,"responseBytes":2048}}]})
}
impl State {
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
        now: u64,
    ) -> Result<Value, &'static str> {
        let who = caller(p);
        match x::decode::<x::ProviderRequest>(bytes)? {
            x::ProviderRequest::Describe => Ok(descriptor()),
            x::ProviderRequest::Status { operation, .. } => Ok(self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
                .map(|t| serde_json::to_value(&t.reply).unwrap())
                .unwrap_or_else(|| pending(&operation))),
            x::ProviderRequest::Cancel { operation, .. } => {
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(w) = self.operations.work_mut(&operation) {
                    w.cancelled = true
                }
                Ok(json!({"status":"requested"}))
            }
            x::ProviderRequest::Release { operation } => {
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(w) = self.operations.work_mut(&operation) {
                    w.cancelled = true
                }
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
            x::ProviderRequest::Invoke {
                operation,
                input_schema,
                input,
                ..
            } => {
                let result = (|| {
                    if operation != "choose" || input_schema != DIRECTION_INPUT {
                        return Err("unsupported-operation");
                    }
                    if !admission::permits("rintawa.direction", p, &operation) {
                        return Err("access-denied");
                    }
                    let input: Input = x::decode(&x::encode(&input)?)?;
                    if let Some(selection) = input.fast()? {
                        return Ok(serde_json::to_value(x::ProviderReply::completed(
                            DIRECTION,
                            json!(selection),
                            json!({"selection":selection}),
                        ))
                        .unwrap());
                    }
                    if self.operations.len() >= 16 {
                        return Err("limit-exceeded");
                    }
                    let inference = Inference::with_limit(
                        input.messages()?,
                        2048,
                        Some(256),
                        None,
                        rintawa_execution_contracts::inference::GenerationClass::Interactive,
                    )?;
                    let token =
                        URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                    self.operations
                        .admit(
                            token.clone(),
                            who,
                            Work {
                                input,
                                inference,
                                cancelled: false,
                            },
                        )
                        .map_err(|_| "limit-exceeded")?;
                    Ok(pending(&token))
                })();
                let _ = now;
                result.or_else(|code| {
                    Ok(serde_json::to_value(failed(code, x::Outcome::NotStarted)).unwrap())
                })
            }
        }
    }
}
impl exports::rintawa::engine::guest::Guest for Component {
    fn register() {
        registration::define_contract(
            "rintawa.direction",
            1,
            registration::ResolutionPolicy::Multiple,
        )
        .expect("direction contract");
        registration::provide_contract("rintawa.direction", 1, &[]).expect("direction provider");
        admission::register("rintawa.direction");
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(runtime_tasks::spawn_transport_pump(10).expect("direction pump"));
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
            admission::evaluate("rintawa.direction", &envelope)?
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
        if runtime_context::current()
            .ok()
            .and_then(|c| c.world_id)
            .is_none()
        {
            return;
        }
        let Ok(now) = host::monotonic_millis() else {
            return;
        };
        STATE.with_borrow_mut(|s| {
            if s.task != Some(task) {
                return;
            }
            s.operations.retain_terminal(|t| t.expires > now);
            for token in s.operations.pending_ids() {
                let work = s.operations.work_mut(&token).unwrap();
                if let Some(result) = work.inference.poll(work.cancelled) {
                    let reply = match result {
                        Ok(text) => work.input.analysis_reply(&text),
                        Err(failure) => failure.into_reply(DIRECTION),
                    };
                    let _ = s.operations.finish(
                        &token,
                        Terminal {
                            reply,
                            expires: now.saturating_add(120000),
                        },
                    );
                }
            }
            let Some(d) = s.declaration else {
                s.declaration = transport::declare_polled(x::CALL).ok();
                return;
            };
            for _ in 0..4 {
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                let result = s.dispatch(&q.caller, &q.payload, now);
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
export!(Component);
