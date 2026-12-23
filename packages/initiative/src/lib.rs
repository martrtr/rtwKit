//! Opt-in, activation-local conversation rules. Time, randomness, peer identity
//! and transport are supplied by the host adapter.
#[cfg(test)]
mod tests;
#[cfg(target_arch = "wasm32")]
mod wasm;

use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Timer {
    min_ms: u64,
    max_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filter {
    pub source: String,
    types: Vec<String>,
    #[serde(default)]
    min_importance: f64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub conversation_id: Uuid,
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub recipient: Uuid,
    pub event: Option<Filter>,
    timer: Option<Timer>,
    cooldown_ms: u64,
    max_runs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Subscribe,
    Waiting,
    Read,
    Configuration,
    Recent,
    Begin,
    Running,
    Release,
    Unsubscribe,
    Stopped,
}
use Phase::*;
pub struct Rule {
    pub plan: Plan,
    pub phase: Phase,
    remaining: u32,
    due: Option<u64>,
    wake: u64,
    cursor: Value,
    config: Value,
    trigger: Value,
    operation: String,
    error: Option<String>,
    completed: u32,
    deadline: u64,
}
impl Rule {
    pub fn new(plan: Plan, now: u64, random: u32) -> Result<Self> {
        if (plan.event.is_none() && plan.timer.is_none())
            || !(1..=24).contains(&plan.max_runs)
            || !(5000..=86400000).contains(&plan.cooldown_ms)
            || plan.timer.as_ref().is_some_and(|t| {
                !(5000..=86400000).contains(&t.min_ms) || !(t.min_ms..=86400000).contains(&t.max_ms)
            })
            || plan.event.as_ref().is_some_and(|e| {
                e.source.trim().is_empty()
                    || e.source.len() > 256
                    || e.types.is_empty()
                    || e.types.len() > 32
                    || !e.types.iter().all(|t| x::identifier(t))
                    || !(0.0..=1.0).contains(&e.min_importance)
            })
        {
            return Err("invalid-rule");
        }
        let mut r = Self {
            phase: if plan.event.is_some() {
                Subscribe
            } else {
                Waiting
            },
            remaining: plan.max_runs,
            plan,
            due: None,
            wake: now,
            cursor: Value::Null,
            config: Value::Null,
            trigger: Value::Null,
            operation: String::new(),
            error: None,
            completed: 0,
            deadline: 0,
        };
        r.schedule(now, random);
        Ok(r)
    }
    fn schedule(&mut self, now: u64, random: u32) {
        self.due = self.plan.timer.as_ref().map(|t| {
            now.saturating_add(t.min_ms + ((u64::from(random) * (t.max_ms - t.min_ms + 1)) >> 32))
        });
    }
    pub fn status(&self) -> Value {
        json!({"phase":self.phase,"remaining":self.remaining,"completed":self.completed,"error":self.error})
    }
    pub fn stop(&mut self) {
        self.remaining = 0;
        self.wake = 0;
        self.phase = match self.phase {
            Running | Release => self.phase,
            Stopped => Stopped,
            _ if self.plan.event.is_some() => Unsubscribe,
            _ => Stopped,
        };
    }
    pub fn fail(&mut self, code: &str) {
        self.error.get_or_insert_with(|| code.to_string());
        self.phase = match self.phase {
            Unsubscribe => Stopped,
            Begin | Running => Release,
            _ => Waiting,
        };
        self.stop();
    }
    pub fn ready(&mut self, now: u64) -> bool {
        if now < self.wake {
            return false;
        }
        if self.phase == Waiting {
            // Sample the event cursor even on a timer tick so simultaneous
            // triggers yield one turn and the next poll cannot replay the page.
            if self.plan.event.is_some() {
                self.phase = Read
            } else if self.due.is_some_and(|t| now >= t) {
                self.phase = Configuration
            }
        }
        !matches!(self.phase, Waiting | Stopped)
    }
    pub fn request(&mut self, token: impl FnOnce() -> Result<String>) -> Result<Value> {
        let p = &self.plan;
        let source = p.event.as_ref().map(|f| &f.source);
        Ok(match self.phase {
            Subscribe => {
                let e = p.event.as_ref().ok_or("no-filter")?;
                json!({"op":"subscribe","source":source,"recipient":p.recipient,"types":e.types,"minImportance":e.min_importance})
            }
            Read => {
                json!({"op":"read","source":source,"recipient":p.recipient,"after":self.cursor})
            }
            Unsubscribe => json!({"op":"unsubscribe","source":source,"recipient":p.recipient}),
            Configuration => json!({"method":"get-execution"}),
            Recent => json!({"method":"recent","conversationId":p.conversation_id}),
            Begin => {
                self.operation = token()?;
                json!({
                    "method":"begin", "operation":self.operation,
                    "profileId":self.config["profileId"], "inputSchema":self.config["inputSchema"],
                    "input":{
                        "requestedSubject":p.recipient, "config":self.config["config"],
                        "request":{"conversationId":p.conversation_id, "trigger":self.trigger}
                    }
                })
            }
            Running => json!({"method":"status","operation":self.operation,"after":null}),
            Release => json!({"method":"release","operation":self.operation}),
            _ => return Err("not-ready"),
        })
    }
    pub fn receive(&mut self, mut v: Value, now: u64, random: u32) -> Result<()> {
        self.phase = match self.phase {
            Subscribe | Read => {
                if v["cursor"].as_str().and_then(x::decimal).is_none() {
                    return Err("invalid-events-reply");
                }
                self.cursor = v["cursor"].take();
                if self.phase == Read
                    && (!v["items"]
                        .as_array()
                        .ok_or("invalid-events-reply")?
                        .is_empty()
                        || self.due.is_some_and(|t| now >= t))
                {
                    Configuration
                } else {
                    self.wake = now.saturating_add(1000);
                    Waiting
                }
            }
            Configuration => {
                if v["inputSchema"] != "rintawa.narrative.request@1" || !v["config"].is_object() {
                    return Err("invalid-profile");
                }
                v["config"]["maxOutputs"] = json!(1);
                self.config = v;
                Recent
            }
            Recent => {
                let c = &v["conversation"];
                if c["revision"].as_str().and_then(x::decimal).is_none()
                    || c.get("lastEntryId").is_none()
                {
                    return Err("invalid-chat-reply");
                }
                self.trigger = json!({"kind":"continue","expectedRevision":c["revision"],"expectedHead":c["lastEntryId"]});
                Begin
            }
            Begin => {
                if v["operation"] != self.operation {
                    return Err("unknown-operation");
                }
                let limit = v["deadlineMillis"]
                    .as_u64()
                    .filter(|d| (1..=u64::from(x::MAX_DEADLINE_MILLIS)).contains(d))
                    .ok_or("invalid-deadline")?;
                self.deadline = now.saturating_add(limit + 10000);
                self.remaining = self.remaining.saturating_sub(1);
                Running
            }
            Running => match v["status"].as_str() {
                Some("pending") if now >= self.deadline => return Err("execution-timeout"),
                Some("pending") => {
                    self.wake = now.saturating_add(300);
                    Running
                }
                Some("completed") => {
                    self.completed += 1;
                    Release
                }
                _ => {
                    self.error = Some(
                        v["error"]["code"]
                            .as_str()
                            .unwrap_or("execution-failed")
                            .to_string(),
                    );
                    self.remaining = 0;
                    Release
                }
            },
            Release => {
                if self.remaining == 0 {
                    self.phase = Waiting;
                    self.stop();
                    return Ok(());
                }
                self.wake = now.saturating_add(self.plan.cooldown_ms);
                self.schedule(now, random);
                Waiting
            }
            Unsubscribe => Stopped,
            _ => return Err("unexpected-reply"),
        };
        Ok(())
    }
}
