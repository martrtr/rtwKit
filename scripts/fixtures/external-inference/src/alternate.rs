//! A synthetic compatible provider with an opaque non-stock operation token.
use rintawa_domain_operations::guest_reply::Replies;
use rintawa_execution_contracts::{CALL, ProviderReply, ProviderRequest, Status};
use rintawa_guest_sdk::{
    domain::{
        exports,
        rintawa::engine::{registration, runtime_tasks},
    },
    runtime_context, transport,
};
use rintawa_inference_contracts::{
    INFERENCE_CONTRACT_ID, INFERENCE_CONTRACT_VERSION,
    execution::{GenerationClass, GenerationInput, INFERENCE},
};
use serde_json::{Value, json};
use std::cell::RefCell;

const TOKEN: &str = "alternate-operation";
const INVALID_STREAM: &str = "changing-token";
struct Provider;
#[derive(Default)]
struct State {
    declaration: Option<u64>,
    replies: Replies,
}
thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }

fn dispatch(bytes: &[u8]) -> Result<Value, &'static str> {
    let signature = GenerationClass::Interactive.signature();
    let reply = match rintawa_execution_contracts::decode::<ProviderRequest>(bytes)? {
        ProviderRequest::Invoke {
            operation,
            input_schema,
            input,
            ..
        } if operation == signature.operation && input_schema == signature.input_schema => {
            let input: GenerationInput =
                serde_json::from_value(input).map_err(|_| "invalid-request")?;
            input.validate()?;
            let messages = input.messages.ok_or("unsupported-resource")?;
            if messages[0].content == "immediate" {
                ProviderReply::completed(INFERENCE, json!({"text":"IMMEDIATE"}), Value::Null)
            } else {
                ProviderReply {
                    status: Status::Pending,
                    operation: Some(
                        if messages[0].content == "change-token" {
                            INVALID_STREAM
                        } else {
                            TOKEN
                        }
                        .into(),
                    ),
                    output_schema: INFERENCE.into(),
                    value: Value::Null,
                    error: None,
                    receipt: Value::Null,
                    progress: vec![],
                    next: None,
                }
            }
        }
        ProviderRequest::Status { operation, .. } if operation == INVALID_STREAM => ProviderReply {
            status: Status::Pending,
            operation: Some(TOKEN.into()),
            output_schema: INFERENCE.into(),
            value: json!({"text":"x"}),
            error: None,
            receipt: Value::Null,
            progress: vec![],
            next: Some("1".into()),
        },
        ProviderRequest::Status { operation, .. } if operation == TOKEN => {
            ProviderReply::completed(INFERENCE, json!({"text":"ALTERNATE"}), Value::Null)
        }
        ProviderRequest::Cancel { operation, .. } | ProviderRequest::Release { operation }
            if operation == TOKEN || operation == INVALID_STREAM =>
        {
            return Ok(Value::Null);
        }
        _ => return Err("unsupported-operation"),
    };
    let mut value = serde_json::to_value(reply).map_err(|_| "unavailable")?;
    value["diagnostics"] = json!({"providerKind":"external"});
    Ok(value)
}

impl exports::rintawa::engine::guest::Guest for Provider {
    fn register() {
        registration::define_contract(
            INFERENCE_CONTRACT_ID,
            INFERENCE_CONTRACT_VERSION,
            registration::ResolutionPolicy::Single,
        )
        .unwrap();
        registration::provide_contract(INFERENCE_CONTRACT_ID, INFERENCE_CONTRACT_VERSION, &[])
            .unwrap();
    }
    fn start() {
        STATE.with_borrow_mut(|s| *s = State::default());
        runtime_tasks::spawn_transport_pump(40).unwrap();
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Provider {
    fn evaluate(_: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        Err(exports::rintawa::engine::world_system::Error::Rejected(
            "no commands".into(),
        ))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Provider {
    fn on_task(_: u64) {
        STATE.with_borrow_mut(|s| {
            let Some(handle) = s.declaration else {
                s.declaration = transport::declare_polled(CALL).ok();
                return;
            };
            if !s.replies.flush() {
                return;
            }
            let Ok(Some(q)) = transport::next_query(handle) else {
                return;
            };
            let allowed = runtime_context::current().is_ok_and(|ctx| {
                q.caller.instance_id == ctx.principal.instance_id
                    && q.caller.component_id == "backend"
            });
            let result = if allowed {
                dispatch(&q.payload)
            } else {
                Err("access-denied")
            };
            let envelope = match result {
                Ok(value) => json!({"ok":true,"value":value}),
                Err(code) => json!({"ok":false,"error":{"code":code}}),
            };
            s.replies
                .send(q.handle, Some(&serde_json::to_vec(&envelope).unwrap()));
        });
    }
}
rintawa_guest_sdk::domain::export!(Provider with_types_in rintawa_guest_sdk::domain);
