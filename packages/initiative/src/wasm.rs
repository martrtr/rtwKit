use super::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{registration, runtime_tasks};
use rintawa_domain_operations::guest_reply::Replies;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::{
    host, queries,
    runtime_context::{self, Principal},
    transport,
};
use std::cell::RefCell;
use x::guest_admission as admission;
const CONTRACT: &str = "rintawa.initiative";
const POINT: &str = "rintawa/initiative/v1";

#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    Arm {
        plan: Plan,
    },
    Status {
        #[serde(deserialize_with = "x::codec::canonical_uuid")]
        conversation_id: Uuid,
    },
    Disarm {
        #[serde(deserialize_with = "x::codec::canonical_uuid")]
        conversation_id: Uuid,
    },
}
fn selected(contract: &str, version: u32) -> Result<Principal> {
    let mut peers =
        runtime_context::selected_providers(contract, version).map_err(|_| "owner-unavailable")?;
    if peers.len() != 1 {
        return Err("owner-unavailable");
    }
    Ok(peers.remove(0))
}
fn random() -> Result<u32> {
    Ok(u32::from_le_bytes(
        host::random_bytes(4)
            .map_err(|_| "random-unavailable")?
            .try_into()
            .map_err(|_| "random-unavailable")?,
    ))
}
struct Query {
    handle: u64,
    until: u64,
}
impl Drop for Query {
    fn drop(&mut self) {
        queries::close(self.handle)
    }
}
struct Job {
    owner: Principal,
    chat: Principal,
    events: Option<Principal>,
    execution: Principal,
    rule: Rule,
    query: Option<Query>,
    retry_until: Option<u64>,
    stopped_at: Option<u64>,
}
impl Job {
    fn stop(&mut self) {
        // A submitted begin may already have started. Observe and release it
        // even if its controller disarms before receiving the acknowledgement.
        if self.query.is_some() && self.rule.phase == Begin {
            self.rule.remaining = 0;
        } else {
            let phase = self.rule.phase;
            self.rule.stop();
            if self.rule.phase != phase {
                self.query = None;
                self.retry_until = None;
            }
        }
    }
    fn step(&mut self, now: u64) -> Result<()> {
        if let Some(q) = &self.query {
            if now >= q.until {
                return Err("owner-timeout");
            }
            let Some(rows) =
                transport::poll_query(q.handle).map_err(|_| "owner-outcome-unknown")?
            else {
                return Ok(());
            };
            self.query = None;
            if rows.len() != 1 {
                return Err("owner-outcome-unknown");
            }
            let mut reply = x::decode::<Value>(&rows[0])?;
            if reply["ok"] != true {
                self.rule.fail(
                    reply["error"]["code"]
                        .as_str()
                        .filter(|s| x::identifier(s))
                        .unwrap_or("owner-rejected"),
                );
                return Ok(());
            }
            let seed = if self.rule.phase == Release
                && self.rule.remaining > 0
                && self.rule.plan.timer.is_some()
            {
                random()?
            } else {
                0
            };
            return self.rule.receive(reply["value"].take(), now, seed);
        }
        if !self.rule.ready(now) || !queries::flush() {
            return Ok(());
        }
        let (peer, point) = match self.rule.phase {
            Subscribe | Unsubscribe | Read => (
                self.events.as_ref().ok_or("no-events")?,
                "rintawa/events/v1",
            ),
            Recent | Configuration => (&self.chat, "rintawa/chat/v1"),
            Begin | Running | Release => (&self.execution, x::EXECUTION),
            _ => return Ok(()),
        };
        if matches!(self.rule.phase, Subscribe | Configuration | Begin)
            && !admission::permits(CONTRACT, &self.owner, "arm")
        {
            self.stop();
            self.rule.error = Some("access-denied".into());
            return Ok(());
        }
        let request = self.rule.request(|| {
            Ok(URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "random-unavailable")?))
        })?;
        // The transport has not admitted a query on these two errors. Never
        // resubmit an accepted begin, even if its reply is lost.
        let handle = match transport::begin_query_peer(point, &x::encode(&request)?, peer) {
            Ok(handle) => handle,
            Err(transport::Error::Unavailable | transport::Error::LimitExceeded)
                if now < *self.retry_until.get_or_insert(now.saturating_add(10000)) =>
            {
                self.rule.wake = now.saturating_add(100);
                return Ok(());
            }
            Err(_) => return Err("owner-unavailable"),
        };
        self.retry_until = None;
        self.query = Some(Query {
            handle,
            until: now.saturating_add(10000),
        });
        Ok(())
    }
}
#[derive(Default)]
struct State {
    task: Option<u64>,
    declaration: Option<u64>,
    replies: Replies,
    jobs: Vec<Job>,
}
impl State {
    fn dispatch(&mut self, owner: Principal, bytes: &[u8], now: u64) -> Result<Value> {
        let cmd = x::decode::<Command>(bytes)?;
        let (op, id) = match &cmd {
            Command::Arm { plan } => ("arm", plan.conversation_id),
            Command::Disarm { conversation_id } => ("disarm", *conversation_id),
            Command::Status { conversation_id } => ("status", *conversation_id),
        };
        if !admission::permits(CONTRACT, &owner, op) {
            return Err("access-denied");
        }
        let index = self
            .jobs
            .iter()
            .position(|j| j.rule.plan.conversation_id == id);
        if let Some(i) = index {
            let job = &mut self.jobs[i];
            if job.owner.instance_id != owner.instance_id
                || job.owner.component_id != owner.component_id
            {
                return Err("access-denied");
            }
            match cmd {
                Command::Disarm { .. } => {
                    job.stop();
                    return Ok(job.rule.status());
                }
                Command::Status { .. } => return Ok(job.rule.status()),
                _ if job.rule.phase != Stopped => return Err("already-armed"),
                _ => {}
            }
        }
        let Command::Arm { plan } = cmd else {
            return Err("not-armed");
        };
        if index.is_none() && self.jobs.len() >= 8 {
            return Err("rule-limit");
        }
        if plan.event.is_some()
            && self.jobs.iter().any(|j| {
                j.rule.phase != Stopped
                    && j.rule.plan.recipient == plan.recipient
                    && j.rule.plan.event.as_ref().map(|e| &e.source)
                        == plan.event.as_ref().map(|e| &e.source)
            })
        {
            return Err("filter-in-use");
        }
        let rule = Rule::new(plan, now, random()?)?;
        let status = rule.status();
        let job = Job {
            owner,
            chat: selected("rintawa.chat", 1)?,
            execution: selected("rintawa.execution", 3)?,
            events: if rule.plan.event.is_some() {
                Some(selected("rintawa.events", 1)?)
            } else {
                None
            },
            rule,
            query: None,
            retry_until: None,
            stopped_at: None,
        };
        if let Some(i) = index {
            self.jobs[i] = job
        } else {
            self.jobs.push(job)
        }
        Ok(status)
    }
    fn tick(&mut self, now: u64) {
        if let Some(d) = self.declaration {
            for _ in 0..4 {
                if !self.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                let reply = match self.dispatch(q.caller, &q.payload, now) {
                    Ok(v) => json!({"ok":true,"value":v}),
                    Err(code) => json!({"ok":false,"error":{"code":code}}),
                };
                if !self
                    .replies
                    .send(q.handle, Some(reply.to_string().as_bytes()))
                {
                    break;
                }
            }
        } else {
            self.declaration = transport::declare_polled(POINT).ok()
        }
        self.jobs.retain_mut(|job| {
            if let Err(code) = job.step(now) {
                job.query = None;
                job.retry_until = None;
                job.rule.fail(code)
            }
            job.rule.phase != Stopped
                || now.saturating_sub(*job.stopped_at.get_or_insert(now)) < 120000
        });
    }
}
struct Initiative;
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
impl exports::rintawa::engine::guest::Guest for Initiative {
    fn register() {
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Single).unwrap();
        registration::provide_contract(CONTRACT, 1, &[]).unwrap();
        admission::register(CONTRACT);
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State {
                task: Some(runtime_tasks::spawn_transport_pump(100).unwrap()),
                ..State::default()
            }
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default())
    }
}
impl exports::rintawa::engine::world_system::Guest for Initiative {
    fn evaluate(
        raw: String,
    ) -> std::result::Result<String, exports::rintawa::engine::world_system::Error> {
        x::decode::<Value>(raw.as_bytes())
            .and_then(|v| admission::evaluate(CONTRACT, &v)?.ok_or("invalid-command"))
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Initiative {
    fn on_task(task: u64) {
        if runtime_context::current()
            .ok()
            .and_then(|c| c.world_id)
            .is_none()
        {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task == Some(task)
                && let Ok(now) = host::monotonic_millis()
            {
                s.tick(now)
            }
        });
    }
}
rintawa_guest_sdk::domain::export!(Initiative with_types_in rintawa_guest_sdk::domain);
