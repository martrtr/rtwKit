//! Independently owned fictional actor condition. Context reads are pure.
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

const NAMESPACE: &str = "example.actor-state";
const ROOT: &str = "c0e36869-031b-4340-9ebf-c85078eb5ef3";
const KEY: &str = "example.actor-state.state@1";
const COMMAND: &str = "example.actor-state.configure@1";
const EVENT: &str = "[ACTOR_STATE_EVENT]";
struct ActorState;
#[derive(Default)]
struct State {
    task: Option<u64>,
    service: context::Service,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}

fn schema() -> Value {
    serde_json::from_str(include_str!("../state.json")).unwrap()
}
fn validate_state(value: &Value) -> Result<(), &'static str> {
    if value.as_object().is_none_or(|o| o.len() != 6)
        || value["revision"]
            .as_str()
            .and_then(x::decimal)
            .is_none_or(|r| r == 0)
        || x::codec::canonical_uuid(value["observerId"].clone()).is_err()
        || x::codec::canonical_uuid(value["conversationId"].clone()).is_err()
        || value["enabled"].as_bool().is_none()
        || value["privateNote"]
            .as_str()
            .is_none_or(|s| s.trim().is_empty() || s.len() > 256)
        || value["baseline"].as_u64().is_none_or(|v| v > 10)
    {
        return Err("invalid-actor-state");
    }
    Ok(())
}
fn decode_property(raw: String) -> Result<Value, &'static str> {
    let v = x::decode::<Value>(raw.as_bytes())?["data"].clone();
    validate_state(&v)?;
    Ok(v)
}
fn state() -> Result<Option<Value>, &'static str> {
    world_data::load_property(ROOT, KEY)
        .map_err(|_| "unavailable")?
        .map(decode_property)
        .transpose()
}

// Count each matching attributed public player entry at most once. This is a
// current-window projection, not a durable event accumulator or diagnosis.
fn event_rows(history: &Value) -> Result<u64, &'static str> {
    let rows = history.as_array().ok_or("invalid-history")?;
    if rows.len() > 512 || x::encode(history)?.len() > 56 * 1024 {
        return Err("history-budget-exhausted");
    }
    let mut count = 0;
    for row in rows {
        let role = row["role"].as_str().ok_or("invalid-history")?;
        let text = row["text"].as_str().ok_or("invalid-history")?;
        if role == "user"
            && !row["subject"].is_null()
            && x::codec::canonical_uuid(row["subject"].clone()).is_ok()
            && text.contains(EVENT)
        {
            count += 1;
        }
    }
    Ok(count)
}
fn collect(input: &Value, current: Option<&Value>) -> Result<Value, &'static str> {
    let budget = input["budgetBytes"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= 57344)
        .ok_or("invalid-context-request")?;
    let subjects = x::codec::canonical_uuid_vec(input["subjects"].clone())
        .map_err(|_| "invalid-context-request")?;
    let refs = x::codec::canonical_uuid_vec(input["contextRefs"].clone())
        .map_err(|_| "invalid-context-request")?;
    if subjects.len() > 1 || refs.len() != 1 {
        return Err("invalid-context-request");
    }
    let mut contributions = Vec::new();
    if let Some(current) = current.filter(|c| {
        c["enabled"] == true
            && subjects
                .first()
                .is_some_and(|id| json!(id) == c["observerId"])
            && json!(refs[0]) == c["conversationId"]
    }) {
        let events = event_rows(&input["query"])?;
        let stress = (current["baseline"].as_u64().unwrap() + 2 * events).min(10);
        contributions.push(json!({
            "id": "fictional-actor-condition",
            "schema": "rintawa.context.facts@1",
            "value": {
                "text": format!("Selected observer's private fictional condition (not shared knowledge or objective truth): {}. Fictional stress score {stress}/10.",current["privateNote"].as_str().unwrap()),
                "sourceRefs": [current["observerId"]]
            },
            "provenance": {
                "itemId": ROOT, "observerId": current["observerId"],
                "conversationId": current["conversationId"], "eventRows": events
            },
            "revision": current["revision"]
        }));
    }
    let output = json!({"contributions":contributions,"complete":true,"omittedReason":null});
    if x::encode(&output)?.len() as u64 > budget {
        return Err("context-budget-exhausted");
    }
    Ok(output)
}
fn revalidate(input: &Value, current: Option<&Value>) -> Result<Value, &'static str> {
    let output = collect(&input["projection"], current)?;
    // Exact fingerprint of the relevant projection, including revision
    // and counted event rows. The source owner separately revalidates
    // the public transcript capture in the narrative flow.
    if json!(captures(&output)) != input["captures"] {
        return Err("stale-context");
    }
    Ok(json!({"valid":true}))
}
fn captures(output: &Value) -> Vec<Value> {
    output["contributions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| json!({"id":c["id"],"revision":c["revision"],"provenance":c["provenance"]}))
        .collect()
}
fn invoke(operation: &str, input: Value) -> Result<Value, &'static str> {
    let current = state()?;
    match operation {
        "collect" => collect(&input, current.as_ref()),
        "revalidate" => revalidate(&input, current.as_ref()),
        _ => Err("unsupported-operation"),
    }
}
impl exports::rintawa::engine::guest::Guest for ActorState {
    fn register() {
        registration::define_contract(NAMESPACE, 1, registration::ResolutionPolicy::Multiple)
            .unwrap();
        registration::provide_contract(NAMESPACE, 1, &[]).unwrap();
        admission::register(NAMESPACE);
        world_registration::register_world_schema(
            "example.actor-state.state",
            1,
            world_registration::SchemaKind::Property,
            world_registration::SchemaOwnership::Exclusive,
            &schema().to_string(),
        )
        .unwrap();
        world_registration::register_world_schema(
            "example.actor-state.configure",
            1,
            world_registration::SchemaKind::Command,
            world_registration::SchemaOwnership::Exclusive,
            &x::configuration_command_schema(schema()).to_string(),
        )
        .unwrap();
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
impl exports::rintawa::engine::world_system::Guest for ActorState {
    fn evaluate(raw: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| {
            let envelope = x::decode::<Value>(raw.as_bytes())?;
            if let Some(tx) = admission::evaluate(NAMESPACE, &envelope)? {
                return Ok(tx);
            }
            if envelope["schema"] != COMMAND {
                return Err("invalid-command");
            }
            let set: x::Configure = x::decode(&x::encode(&envelope["payload"])?)?;
            if set.item_id.to_string() != ROOT {
                return Err("invalid-config-object");
            }
            let item =
                world_system_snapshot::load_item(ROOT).map_err(|_| "snapshot-unavailable")?;
            if let Some(raw) = &item
                && x::decode::<Value>(raw.as_bytes())?["kind"] != "object"
            {
                return Err("invalid-config-object");
            }
            let current = world_system_snapshot::load_property(ROOT, KEY)
                .map_err(|_| "snapshot-unavailable")?
                .map(decode_property)
                .transpose()?;
            x::configure_changes(
                KEY,
                &envelope["origin"],
                &set,
                current.as_ref(),
                item.is_some(),
                validate_state,
            )
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for ActorState {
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
                    NAMESPACE,
                    &["collect", "revalidate"],
                    json!({"maxBytes":57344}),
                    invoke,
                );
            }
        });
    }
}
export!(ActorState);

#[cfg(test)]
mod tests {
    use super::*;
    const ACTOR: &str = "00000000-0000-0000-0000-000000000001";
    const OTHER: &str = "00000000-0000-0000-0000-000000000002";
    const CHAT: &str = "00000000-0000-0000-0000-000000000003";
    fn input() -> Value {
        json!({"capture":null,"subjects":[ACTOR],"contextRefs":[CHAT],"budgetBytes":4096,
            "query":[{"role":"user","subject":OTHER,"label":"same name","text":EVENT},
                     {"role":"assistant","subject":OTHER,"label":"same name","text":EVENT}]})
    }
    fn authored() -> Value {
        json!({"revision":"1","observerId":ACTOR,"conversationId":CHAT,"enabled":true,
            "privateNote":"PRIVATE_SENTINEL","baseline":3})
    }
    #[test]
    fn selected_actor_reacts_only_to_public_player_event_without_read_mutation() {
        let state = authored();
        validate_state(&state).unwrap();
        let mut i = input();
        let first = collect(&i, Some(&state)).unwrap();
        let text = first["contributions"][0]["value"]["text"].as_str().unwrap();
        assert!(text.contains("PRIVATE_SENTINEL") && text.contains("score 5/10"));
        assert_eq!(collect(&i, Some(&state)).unwrap(), first);
        assert_eq!(state, authored());
        i["subjects"] = json!([OTHER]);
        assert_eq!(
            collect(&i, Some(&state)).unwrap()["contributions"],
            json!([])
        );
        i["subjects"] = json!([ACTOR, OTHER]);
        assert_eq!(collect(&i, Some(&state)), Err("invalid-context-request"));
    }
    #[test]
    fn capture_revalidation_rejects_revision_and_relevant_projection_changes() {
        let mut state = authored();
        let i = input();
        let captured = collect(&i, Some(&state)).unwrap();
        let mut check = json!({"projection":i,"captures":captures(&captured)});
        assert_eq!(revalidate(&check, Some(&state)), Ok(json!({"valid":true})));
        check["projection"]["query"] = json!([]);
        assert_eq!(revalidate(&check, Some(&state)), Err("stale-context"));
        check["projection"] = input();
        state["revision"] = json!("2");
        assert_eq!(revalidate(&check, Some(&state)), Err("stale-context"));
        state["enabled"] = json!(false);
        assert_eq!(revalidate(&check, Some(&state)), Err("stale-context"));
    }
    #[test]
    fn absent_different_conversation_disabled_and_budget_are_explicit() {
        let mut state = authored();
        let mut i = input();
        assert_eq!(collect(&i, None).unwrap()["contributions"], json!([]));
        i["contextRefs"] = json!([OTHER]);
        assert_eq!(
            collect(&i, Some(&state)).unwrap()["contributions"],
            json!([])
        );
        i = input();
        state["enabled"] = json!(false);
        assert_eq!(
            collect(&i, Some(&state)).unwrap()["contributions"],
            json!([])
        );
        state["enabled"] = json!(true);
        i["budgetBytes"] = json!(1);
        assert_eq!(collect(&i, Some(&state)), Err("context-budget-exhausted"));
    }
}
