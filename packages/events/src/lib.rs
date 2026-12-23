//! Session-scoped, bounded event inbox. Only the host adapter supplies time and identity.
#[cfg(test)]
mod tests;
#[cfg(target_arch = "wasm32")]
mod wasm;

use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use uuid::Uuid;
use x::context::{Collection, Contribution};

type Reply = Result<Value, &'static str>;
const MAX_SUBSCRIPTIONS: usize = 256;
const MAX_PENDING: usize = 256;
const MAX_PER_SOURCE: usize = 128;
const MAX_PER_RECIPIENT: usize = 64;
const MERGE_MS: u64 = 5000;

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Subscribe {
        #[serde(deserialize_with = "x::codec::canonical_uuid")]
        recipient: Uuid,
        source: String,
        types: Vec<String>,
        #[serde(default)]
        min_importance: f64,
        #[serde(default = "default_context")]
        context: bool,
    },
    Read {
        #[serde(deserialize_with = "x::codec::canonical_uuid")]
        recipient: Uuid,
        source: String,
        after: Option<String>,
    },
    Unsubscribe {
        #[serde(deserialize_with = "x::codec::canonical_uuid")]
        recipient: Uuid,
        source: String,
    },
    Publish {
        event: Event,
    },
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    #[serde(rename = "type")]
    kind: String,
    source: String,
    actor: String,
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    recipient: Uuid,
    importance: f64,
    payload: serde_json::Map<String, Value>,
    #[serde(default = "default_ttl")]
    ttl_ms: u64,
}
fn default_ttl() -> u64 {
    60000
}
fn default_context() -> bool {
    true
}
struct Filter {
    owner: x::Subject,
    recipient: Uuid,
    source: String,
    context: bool,
    types: Vec<String>,
    minimum: f64,
}
struct Pending {
    sequence: u64,
    readers: Vec<u64>,
    event: Event,
    component: String,
    count: u32,
    first: u64,
    expires: u64,
}

#[derive(Default)]
pub struct Inbox {
    filters: BTreeMap<u64, Filter>,
    sequence: u64,
    pending: Vec<Pending>,
}

impl Inbox {
    fn filter_id(&self, owner: &x::Subject, recipient: Uuid, source: &str) -> Option<u64> {
        self.filters.iter().find_map(|(&id, f)| {
            (&f.owner == owner && f.recipient == recipient && f.source == source).then_some(id)
        })
    }
    fn prune(&mut self, id: u64) {
        self.pending.retain_mut(|p| {
            if !self.filters.get(&id).is_some_and(|f| f.accepts(&p.event)) {
                p.readers.retain(|r| *r != id);
            }
            !p.readers.is_empty()
        });
    }
    pub fn expire(&mut self, now: u64) {
        self.pending.retain(|p| p.expires > now);
    }
    pub fn dispatch(
        &mut self,
        bytes: &[u8],
        caller: &x::Subject,
        allowed: impl FnOnce(&str) -> bool,
        now: u64,
    ) -> Reply {
        let request = x::decode::<Request>(bytes)?;
        let operation = match &request {
            Request::Read { .. } => "read",
            Request::Subscribe { context: false, .. } => "watch",
            Request::Subscribe { .. } => "subscribe",
            Request::Unsubscribe { .. } => "unsubscribe",
            Request::Publish { .. } => "publish",
        };
        if !allowed(operation) {
            return Err("access-denied");
        }
        self.expire(now);
        match request {
            Request::Subscribe {
                recipient,
                source,
                types,
                min_importance,
                context,
            } => {
                if !valid_source(&source)
                    || types.is_empty()
                    || types.len() > 32
                    || !types.iter().all(|t| x::identifier(t))
                    || !(0.0..=1.0).contains(&min_importance)
                {
                    return Err("invalid-subscription");
                }
                let id = match self.filter_id(caller, recipient, &source) {
                    Some(id) => id,
                    None => {
                        if self.filters.len() >= MAX_SUBSCRIPTIONS
                            || self.filters.values().filter(|f| &f.owner == caller).count() >= 64
                        {
                            return Err("subscription-limit");
                        }
                        self.sequence += 1;
                        self.sequence
                    }
                };
                // A private backlog can never become narrative data retroactively.
                if self
                    .filters
                    .get(&id)
                    .is_some_and(|old| old.context != context)
                {
                    self.filters.remove(&id);
                    self.prune(id);
                }
                self.filters.insert(
                    id,
                    Filter {
                        owner: caller.clone(),
                        recipient,
                        source,
                        types,
                        minimum: min_importance,
                        context,
                    },
                );
                self.prune(id);
                Ok(json!({"subscribed":true,"cursor":self.sequence.to_string()}))
            }
            Request::Unsubscribe { recipient, source } => {
                if !valid_source(&source) {
                    return Err("invalid-subscription");
                }
                if let Some(id) = self.filter_id(caller, recipient, &source) {
                    self.filters.remove(&id);
                    self.prune(id);
                }
                Ok(json!({"subscribed":false}))
            }
            Request::Read {
                recipient,
                source,
                after,
            } => {
                let id = self
                    .filter_id(caller, recipient, &source)
                    .ok_or("not-subscribed")?;
                let after = x::decimal(after.as_deref().unwrap_or("0"))
                    .filter(|v| *v <= self.sequence)
                    .ok_or("invalid-cursor")?;
                let mut rows = self
                    .pending
                    .iter()
                    .filter(|p| p.sequence > after && p.readers.contains(&id));
                let items: Vec<_> = rows
                    .by_ref()
                    .take(8)
                    .map(|p| {
                        json!({"cursor":p.sequence.to_string(), "event":p.event,
                        "component":p.component, "occurrences":p.count})
                    })
                    .collect();
                let more = rows.next().is_some();
                let cursor = if more {
                    items.last().unwrap()["cursor"].clone()
                } else {
                    json!(self.sequence.to_string())
                };
                Ok(json!({"items":items,"cursor":cursor,"more":more}))
            }
            Request::Publish { event } => {
                if event.source != caller.instance_id {
                    return Err("access-denied");
                }
                if !valid_source(&event.source)
                    || !x::identifier(&event.kind)
                    || event.actor.trim().is_empty()
                    || event.actor.len() > 256
                    || event.actor.chars().any(char::is_control)
                    || !(0.0..=1.0).contains(&event.importance)
                    || !(1..=3600000).contains(&event.ttl_ms)
                    || x::encode(&event.payload)?.len() > 4096
                {
                    return Err("invalid-event");
                }
                let readers: Vec<_> = self
                    .filters
                    .iter()
                    .filter_map(|(&id, f)| f.accepts(&event).then_some(id))
                    .collect();
                if readers.is_empty() {
                    return Ok(json!({"status":"filtered"}));
                }
                if let Some(p) = self.pending.iter_mut().rev().find(|p| {
                    p.component == caller.component_id
                        && p.readers == readers
                        && p.event == event
                        && now.saturating_sub(p.first) < MERGE_MS
                }) {
                    p.count = p.count.saturating_add(1);
                    return Ok(json!({"status":"merged","count":p.count}));
                }
                if self.pending.len() >= MAX_PENDING
                    || self
                        .pending
                        .iter()
                        .filter(|p| p.event.source == event.source)
                        .count()
                        >= MAX_PER_SOURCE
                    || self
                        .pending
                        .iter()
                        .filter(|p| p.event.recipient == event.recipient)
                        .count()
                        >= MAX_PER_RECIPIENT
                {
                    return Err("inbox-full");
                }
                self.sequence += 1;
                self.pending.push(Pending {
                    sequence: self.sequence,
                    readers,
                    expires: now.saturating_add(event.ttl_ms),
                    first: now,
                    event,
                    component: caller.component_id.clone(),
                    count: 1,
                });
                Ok(json!({"status":"accepted"}))
            }
        }
    }

    pub fn context(&mut self, op: &str, input: Value, now: u64) -> Reply {
        self.expire(now);
        match op {
            "collect" => Ok(json!(self.collect(&input)?)),
            "revalidate" => {
                let result = self.collect(&input["projection"])?;
                let captures: Vec<_> = result
                    .contributions
                    .iter()
                    .map(
                        |c| json!({"id": c.id, "revision": c.revision, "provenance": c.provenance}),
                    )
                    .collect();
                if !result.complete || input["captures"] != json!(captures) {
                    return Err("stale-context");
                }
                Ok(json!({"valid":true}))
            }
            _ => Err("unsupported-operation"),
        }
    }

    fn collect(&self, input: &Value) -> Result<Collection, &'static str> {
        let budget = input["budgetBytes"]
            .as_u64()
            .filter(|b| (1..=57344).contains(b))
            .ok_or("invalid-context-request")? as usize;
        let subjects = x::codec::canonical_uuid_vec(input["subjects"].clone())
            .map_err(|_| "invalid-subjects")?;
        if subjects.len() > 1 {
            return Err("single-subject-required");
        }
        let mut rows: Vec<_> = self
            .pending
            .iter()
            .rev()
            .filter(|p| {
                Some(&p.event.recipient) == subjects.first()
                    && p.readers.iter().any(|r| self.filters[r].context)
            })
            .collect();
        rows.sort_by(|a, b| b.event.importance.total_cmp(&a.event.importance));
        let mut result = Collection {
            contributions: Vec::new(),
            complete: true,
            omitted_reason: None,
        };
        let mut size = x::encode(&result)?.len();
        if size > budget {
            return Err("context-budget-exhausted");
        }
        for p in rows {
            let index = result.contributions.len();
            if index == 32 {
                result.complete = false;
                break;
            }
            let text = json!({
                "externalEvent": p.event, "component": p.component, "occurrences": p.count
            })
            .to_string();
            let digest = format!("{:x}", Sha256::digest(text.as_bytes()));
            let fact = Contribution {
                // Policy sorts contributions lexicographically by id.
                id: format!("event-{index:02}"),
                schema: "rintawa.context.facts@1".into(),
                value: json!({"text": text, "sourceRefs": [p.event.recipient]}),
                provenance: json!({"digest": digest, "expiresMs": p.expires.to_string()}),
                revision: p.count.to_string(),
            };
            let cost = x::encode(&fact)?.len() + usize::from(index > 0);
            if size + cost > budget {
                result.complete = false;
                continue;
            }
            size += cost;
            result.contributions.push(fact);
        }
        if !result.complete {
            result.omitted_reason = Some("budget".into());
            // Reserve space for the omission marker, dropping the lowest priority fact first.
            while x::encode(&result)?.len() > budget {
                result
                    .contributions
                    .pop()
                    .ok_or("context-budget-exhausted")?;
            }
        }
        Ok(result)
    }
}
fn valid_source(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 256 && !s.chars().any(char::is_control)
}
impl Filter {
    fn accepts(&self, event: &Event) -> bool {
        event.recipient == self.recipient
            && event.source == self.source
            && event.importance >= self.minimum
            && self.types.contains(&event.kind)
    }
}
