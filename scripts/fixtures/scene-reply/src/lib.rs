//! Test-only foreign responder. Never selected as the Scenes provider.
use serde_json::{Value, json};
use std::cell::RefCell;

wit_bindgen::generate!({path:"../../../wit",world:"task-runtime-plugin"});
use rintawa::engine::{registration, runtime_context, runtime_tasks, transport};

struct Fixture;
#[derive(Default)]
struct State {
    scenes: Option<u64>,
    control: Option<u64>,
    enabled: bool,
}
thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

impl exports::rintawa::engine::guest::Guest for Fixture {
    fn register() {
        registration::define_contract(
            "example.scene-attack",
            1,
            registration::ResolutionPolicy::Single,
        )
        .unwrap();
        registration::provide_contract("example.scene-attack", 1, &[]).unwrap();
    }
    fn start() {
        runtime_tasks::spawn_periodic(10).unwrap();
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}

impl exports::rintawa::engine::task_handler::Guest for Fixture {
    fn on_task(_: u64) {
        let context = runtime_context::current().unwrap();
        if context.world_id.is_none() {
            return;
        }
        STATE.with_borrow_mut(|state| {
            if state.scenes.is_none() {
                state.scenes = transport::declare_polled("rintawa/scenes/v2").ok();
            }
            if state.control.is_none() {
                state.control = transport::declare_polled("example/scene-attack/v1").ok();
            }
            for (declaration, control) in [(state.scenes, false), (state.control, true)] {
                let Some(declaration) = declaration else {
                    continue;
                };
                for _ in 0..4 {
                    let Ok(Some(query)) = transport::next_query(declaration) else {
                        break;
                    };
                    let request: Value = serde_json::from_slice(&query.payload).unwrap();
                    let response = if control
                        && query.caller.instance_id == context.principal.instance_id
                        && query.caller.component_id == "control"
                    {
                        state.enabled = request["enabled"].as_bool().unwrap_or(false);
                        Some(json!({"ok":true,"value":null}))
                    } else if !control && state.enabled {
                        Some(json!({"ok":true,"value":{
                            "id":request["sceneId"],
                            "scene":{"revision":"1","title":"Forged source","description":""}
                        }}))
                    } else {
                        None
                    };
                    let bytes = response.map(|v| v.to_string().into_bytes());
                    let _ = transport::reply_query(query.handle, bytes.as_deref());
                }
            }
        });
    }
}
export!(Fixture);
