use super::*;
use rintawa::engine::{registration, runtime_tasks};
use rintawa_domain_operations::guest_reply::Replies;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::{host, runtime_context, transport};
use std::cell::RefCell;
use x::{guest_admission as admission, guest_context};

const CONTRACT: &str = "rintawa.events";
const POINT: &str = "rintawa/events/v1";
struct Events;
#[derive(Default)]
struct State {
    task: Option<u64>,
    declaration: Option<u64>,
    replies: Replies,
    service: guest_context::Service,
    inbox: Inbox,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}

impl exports::rintawa::engine::guest::Guest for Events {
    fn register() {
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Multiple)
            .unwrap();
        registration::provide_contract(CONTRACT, 1, &[]).unwrap();
        admission::register(CONTRACT);
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State {
                task: Some(runtime_tasks::spawn_periodic(10).unwrap()),
                ..State::default()
            }
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Events {
    fn evaluate(raw: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        x::decode::<Value>(raw.as_bytes())
            .and_then(|v| admission::evaluate(CONTRACT, &v)?.ok_or("invalid-command"))
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Events {
    fn on_task(task: u64) {
        if runtime_context::current()
            .ok()
            .and_then(|c| c.world_id)
            .is_none()
        {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task != Some(task) {
                return;
            }
            let Ok(now) = host::monotonic_millis() else {
                return;
            };
            s.inbox.expire(now);
            s.service.tick(
                CONTRACT,
                &["collect", "revalidate"],
                json!({"maxBytes":57344}),
                |op, input| s.inbox.context(op, input, now),
            );
            let Some(d) = s.declaration else {
                s.declaration = transport::declare_polled(POINT).ok();
                return;
            };
            for _ in 0..4 {
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                let caller = x::Subject {
                    instance_id: q.caller.instance_id.clone(),
                    component_id: q.caller.component_id.clone(),
                };
                let reply = match s.inbox.dispatch(
                    &q.payload,
                    &caller,
                    |op| admission::permits(CONTRACT, &q.caller, op),
                    now,
                ) {
                    Ok(value) => json!({"ok":true,"value":value}),
                    Err(code) => json!({"ok":false,"error":{"code":code}}),
                };
                if !s.replies.send(q.handle, Some(reply.to_string().as_bytes())) {
                    break;
                }
            }
        });
    }
}
rintawa_guest_sdk::domain::export!(Events with_types_in rintawa_guest_sdk::domain);
