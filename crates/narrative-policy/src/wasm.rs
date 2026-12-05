use rintawa_domain_operations::Caller;
use rintawa_domain_operations::guest_reply as replies;
use rintawa_execution_contracts as x;
use serde_json::json;
use std::cell::RefCell;
wit_bindgen::generate!({path:"../../wit",world:"task-runtime-plugin", with: {"rintawa:engine/host@0.0.2": rintawa_guest_sdk::host, "rintawa:engine/runtime-context@0.0.2": rintawa_guest_sdk::runtime_context, "rintawa:engine/transport@0.0.2": rintawa_guest_sdk::transport, "rintawa:engine/world-registration@0.0.2": rintawa_guest_sdk::world_registration}, generate_all});
use rintawa::engine::{registration, runtime_tasks};
use rintawa_guest_sdk::{host, runtime_context, transport};
struct Component;
#[derive(Default)]
struct Service {
    replies: replies::Replies,
    task: Option<u64>,
    declaration: Option<u64>,
    policy: crate::Policy,
}
thread_local! {static SERVICE:RefCell<Service>=RefCell::new(Service::default());}
impl exports::rintawa::engine::guest::Guest for Component {
    fn register() {
        registration::define_contract(
            "rintawa.execution-policy",
            1,
            registration::ResolutionPolicy::Multiple,
        )
        .expect("policy contract");
        registration::provide_contract("rintawa.execution-policy", 1, &[])
            .expect("policy provider");
    }
    fn start() {
        SERVICE.with_borrow_mut(|s| {
            *s = Service::default();
            s.task = Some(runtime_tasks::spawn_transport_pump(10).expect("policy pump"));
        });
    }
    fn stop() {
        SERVICE.with_borrow_mut(|s| *s = Service::default());
    }
}
impl exports::rintawa::engine::task_handler::Guest for Component {
    fn on_task(task: u64) {
        SERVICE.with_borrow_mut(|s| {
            if s.task != Some(task) {
                return;
            }
            let Ok(context) = runtime_context::current() else {
                return;
            };
            let Some(scope) = context.world_id else {
                return;
            };
            let Ok(now) = host::monotonic_millis() else {
                return;
            };
            s.policy.expire(now);
            let Some(declaration) = s.declaration else {
                s.declaration = transport::declare_polled(x::POLICY).ok();
                return;
            };
            for _ in 0..8 {
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(query)) = transport::next_query(declaration) else {
                    break;
                };
                let owner = Caller {
                    instance_id: query.caller.instance_id,
                    component_id: query.caller.component_id,
                    activation: query.caller.activation,
                };
                let result = x::decode::<x::PolicyRequest>(&query.payload)
                    .and_then(|request| s.policy.step(&owner, &scope, now, request));
                let response = match result {
                    Ok(reply) => json!({"ok":true,"value":reply}),
                    Err(code) => json!({"ok":false,"error":{"code":code}}),
                };
                let bytes = x::encode(&response).unwrap_or_else(|_| {
                    br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec()
                });
                if !s.replies.send(query.handle, Some(&bytes)) {
                    break;
                }
            }
        });
    }
}
export!(Component);
