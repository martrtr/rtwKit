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

/// Resource is kept only while the corresponding call is outstanding. Once
/// the provider has taken it, release of the obsolete capability is harmless.
pub(super) struct PromptResource(rintawa::engine::user_resources::ResourceRef);
impl PromptResource {
    pub(super) fn externalize(reply: &mut x::PolicyReply) -> Result<Option<Self>, &'static str> {
        let x::Next::Calls { calls } = &mut reply.next else {
            return Ok(None);
        };
        if calls.len() != 1
            || calls[0].operation != "generate"
            || calls[0].input_schema != crate::INFERENCE_INPUT
        {
            return Ok(None);
        }
        let input = calls[0].input.as_object_mut().ok_or("invalid-response")?;
        let messages = input.get("messages").ok_or("invalid-response")?;
        let bytes = serde_json::to_vec(messages).map_err(|_| "invalid-response")?;
        if bytes.len() < 60 * 1024 {
            return Ok(None);
        }
        input.remove("messages");
        if bytes.len() > rintawa_inference_contracts::MAX_PROMPT_RESOURCE_BYTES {
            return Err("prompt-too-large");
        }
        let reference = rintawa::engine::user_resources::import_transient_resource(
            &bytes,
            "application/json",
            None,
        )
        .map_err(|_| "prompt-resource-unavailable")?;
        input.insert("messagesResource".into(),json!({"id":reference.id,"size":reference.size.to_string(),"mediaType":reference.media_type,"name":reference.name}));
        Ok(Some(Self(reference)))
    }
}
impl Drop for PromptResource {
    fn drop(&mut self) {
        let _ = rintawa::engine::user_resources::release_resource(&self.0);
    }
}
