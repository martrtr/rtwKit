//! External guest fixture for the public inference client; only used with local test HTTP.
use rintawa_domain_operations::guest_reply::Replies;
use rintawa_guest_sdk::{
    domain::{exports, rintawa::engine::runtime_tasks},
    runtime_context::Principal,
    transport,
};
use rintawa_inference_contracts::execution::GenerationClass;
use rintawa_inference_contracts::guest_operation::Inference;
use serde_json::{Value, json};
use std::cell::RefCell;

struct Component;
#[derive(Default)]
struct State {
    declaration: Option<u64>,
    replies: Replies,
    inference: Option<Inference>,
    cancelled: bool,
    report: Option<Value>,
}
thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }

impl State {
    fn request(&mut self, value: Value) -> Value {
        match value["method"].as_str() {
            Some("start") if self.inference.is_none() || self.report.is_some() => {
                let messages = json!([{"role":"user","content":value["message"]}]);
                let result = if let Some(owner) = value.get("owner").filter(|v| !v.is_null()) {
                    let principal = Principal {
                        instance_id: owner["instanceId"].as_str().unwrap().into(),
                        component_id: owner["componentId"].as_str().unwrap().into(),
                        activation: owner["activation"].as_str().unwrap().parse().unwrap(),
                    };
                    Inference::with_provider(
                        principal,
                        messages,
                        4096,
                        None,
                        None,
                        GenerationClass::Interactive,
                    )
                } else {
                    Inference::with_limit(messages, 4096, None, None, GenerationClass::Interactive)
                };
                match result {
                    Ok(inference) => {
                        self.inference = Some(inference);
                        self.report = None;
                        self.cancelled = false;
                        json!({"status":"pending"})
                    }
                    Err(code) => json!({"status":"failed","code":code}),
                }
            }
            Some("cancel") => {
                self.cancelled = true;
                json!({"status":"pending"})
            }
            Some("status") => self
                .report
                .clone()
                .unwrap_or_else(|| json!({"status":"pending"})),
            _ => json!({"status":"failed","code":"invalid-request"}),
        }
    }
}

impl exports::rintawa::engine::guest::Guest for Component {
    fn register() {}
    fn start() {
        STATE.with_borrow_mut(|s| *s = State::default());
        runtime_tasks::spawn_transport_pump(40).expect("fixture task");
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Component {
    fn evaluate(_: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        Err(exports::rintawa::engine::world_system::Error::Rejected(
            "no commands".into(),
        ))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Component {
    fn on_task(_: u64) {
        STATE.with_borrow_mut(|s| {
            if let Some(inference) = s.inference.as_mut() {
                // Deliberately poll even after terminal: the public client must never replay.
                if let Some(result) = inference.poll(s.cancelled) {
                    s.report = Some(match result {
                        Ok(text) => json!({"status":"completed","text":text}),
                        Err(error) => {
                            json!({"status":"failed","code":error.code,"outcome":error.outcome})
                        }
                    });
                }
            }
            let Some(handle) = s.declaration else {
                s.declaration = transport::declare_polled("example/inference-sdk/v1").ok();
                return;
            };
            if !s.replies.flush() {
                return;
            }
            let Ok(Some(q)) = transport::next_query(handle) else {
                return;
            };
            let value = serde_json::from_slice(&q.payload).unwrap_or(Value::Null);
            let result = s.request(value);
            s.replies.send(
                q.handle,
                Some(&serde_json::to_vec(&json!({"ok":true,"value":result})).unwrap()),
            );
        });
    }
}
rintawa_guest_sdk::domain::export!(Component with_types_in rintawa_guest_sdk::domain);
