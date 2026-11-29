//! Third-party facts owner. No Chat, Character, scene or policy dependency.
use rintawa_execution_contracts as x;
use serde_json::{Value, json};
use std::cell::RefCell;
wit_bindgen::generate!({path:"../../wit",world:"domain-plugin"});
use rintawa::engine::{
    host, registration, runtime_context, runtime_tasks, transport, world_data, world_registration,
    world_system_snapshot,
};
#[path = "../../../crates/execution-contracts/src/guest_admission.rs"]
mod admission;
#[path = "../../../crates/execution-contracts/src/guest_context.rs"]
mod context;
#[path = "../../../crates/domain-operations/src/guest_reply.rs"]
mod replies;
const ROOT: &str = "c8381011-c26b-47ae-b960-c7df2575857c";
const KEY: &str = "example.weather.state@1";
struct Weather;
#[derive(Default)]
struct State {
    task: Option<u64>,
    service: context::Service,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
fn state() -> Result<Value, &'static str> {
    let raw = world_data::load_property(ROOT, KEY)
        .map_err(|_| "unavailable")?
        .ok_or("weather-unconfigured")?;
    Ok(x::decode::<Value>(raw.as_bytes())?["data"].clone())
}
fn invoke(operation: &str, input: Value) -> Result<Value, &'static str> {
    let current = state()?;
    match operation {
        "collect" => {
            let value = json!({"contributions":[{"id":"weather","schema":"rintawa.context.facts@1","value":{"text":current["text"],"sourceRefs":[ROOT]},"provenance":{"itemId":ROOT},"revision":current["revision"]}],"complete":true,"omittedReason":null});
            let budget = input["budgetBytes"]
                .as_u64()
                .filter(|n| *n > 0 && *n <= 57344)
                .ok_or("invalid-context-request")?;
            if x::encode(&value)?.len() as u64 > budget {
                return Err("context-budget-exhausted");
            }
            Ok(value)
        }
        "revalidate" => {
            let captures = input["captures"].as_array().ok_or("invalid-captures")?;
            if captures.len() != 1
                || captures[0]["id"] != "weather"
                || captures[0]["provenance"]["itemId"] != ROOT
                || captures[0]["revision"] != current["revision"]
            {
                return Err("stale-context");
            }
            Ok(json!({"valid":true}))
        }
        _ => Err("unsupported-operation"),
    }
}
impl exports::rintawa::engine::guest::Guest for Weather {
    fn register() {
        registration::define_contract(
            "example.weather",
            1,
            registration::ResolutionPolicy::Multiple,
        )
        .unwrap();
        registration::provide_contract("example.weather", 1, &[]).unwrap();
        admission::register("example.weather");
        world_registration::register_world_schema("example.weather.state",1,world_registration::SchemaKind::Property,
        world_registration::SchemaOwnership::Exclusive,r#"{"type":"object","properties":{"revision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},"text":{"type":"string","maxLength":1024}},"required":["revision","text"],"additionalProperties":false}"#).unwrap();
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(runtime_tasks::spawn_periodic(10).unwrap());
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Weather {
    fn evaluate(raw: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| {
            let envelope = x::decode::<Value>(raw.as_bytes())?;
            admission::evaluate("example.weather", &envelope)?.ok_or("invalid-command")
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Weather {
    fn on_task(task: u64) {
        if runtime_context::current()
            .ok()
            .and_then(|c| c.world_id)
            .is_none()
        {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task == Some(task) {
                s.service.tick(
                    "example.weather",
                    &["collect", "revalidate"],
                    json!({"maxBytes":57344}),
                    invoke,
                );
            }
        });
    }
}
export!(Weather);
