//! Private, current interpretations owned by one observer subscription.
use crate::model::{self, Graph, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

pub const STATE: &str = "rintawa.memory.cognition@1";
pub const COMMAND: &str = "rintawa.memory.cognition-author@1";
const MAX_TEXT: usize = 512;
const MAX_STATE: usize = 8192;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cognition {
    pub beliefs: Vec<String>,
    pub active_goal: String,
    pub focus: String,
    pub tension: String,
    pub relationships: Vec<Relationship>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Relationship {
    pub target_id: Uuid,
    pub perception: String,
    pub stance: String,
    pub unresolved_tension: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct State {
    pub revision: String,
    pub enabled: bool,
    pub value: Cognition,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Update {
    NoChange,
    Replace { value: Cognition },
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Configure {
    pub subscription_id: Uuid,
    pub expected_subscription_revision: String,
    pub expected_state_revision: Option<String>,
    pub enabled: bool,
}
impl Cognition {
    fn valid(&self) -> bool {
        let short = |s: &String| s.len() <= MAX_TEXT;
        self.beliefs.len() <= 8
            && self
                .beliefs
                .iter()
                .all(|s| short(s) && !s.trim().is_empty())
            && short(&self.active_goal)
            && short(&self.focus)
            && short(&self.tension)
            && self.relationships.len() <= 8
            && self
                .relationships
                .iter()
                .all(|r| short(&r.perception) && short(&r.stance) && short(&r.unresolved_tension))
            && self
                .relationships
                .iter()
                .map(|r| r.target_id)
                .collect::<BTreeSet<_>>()
                .len()
                == self.relationships.len()
            && serde_json::to_vec(self).is_ok_and(|b| b.len() <= MAX_STATE)
    }
}
pub fn state(g: &impl Graph, id: Uuid) -> Result<Option<State>> {
    model::subscription(g, id)?;
    let Some(v) = g.property(id, STATE)? else {
        return Ok(None);
    };
    let s: State = model::decode(v, "invalid-stored-data")?;
    if model::revision(&s.revision).is_none() || !s.value.valid() {
        return Err("invalid-stored-data");
    }
    Ok(Some(s))
}
pub fn enabled(g: &impl Graph, id: Uuid) -> Result<bool> {
    Ok(state(g, id)?.is_some_and(|s| s.enabled))
}
pub fn configure(g: &impl Graph, c: Configure) -> Result<Value> {
    let mut sub = model::subscription(g, c.subscription_id)?;
    sub.revision = model::next(&sub.revision, &c.expected_subscription_revision)?;
    let current = state(g, c.subscription_id)?;
    if current.as_ref().map(|s| &s.revision) != c.expected_state_revision.as_ref() {
        return Err("revision-conflict");
    }
    let mut s = match current {
        Some(mut s) => {
            s.revision = model::next(&s.revision, &s.revision)?;
            s
        }
        None => State {
            revision: "1".into(),
            enabled: false,
            value: Cognition::default(),
        },
    };
    s.enabled = c.enabled;
    Ok(
        json!({"changes":[model::set(c.subscription_id,model::SUBSCRIPTION,sub),model::set(c.subscription_id,STATE,s)]}),
    )
}
/// No change does not rewrite or advance cognition. A replacement may revise only
/// targets supported by this captured batch; absent prior targets remain unchanged.
pub fn replacement(
    current: Option<&State>,
    update: Option<&Update>,
    observer: Uuid,
    window: &model::Window,
) -> Result<Option<State>> {
    match (current.filter(|s| s.enabled), update) {
        (None, None) | (Some(_), Some(Update::NoChange)) => Ok(None),
        (Some(prior), Some(Update::Replace { value })) => {
            if !value.valid() {
                return Err("invalid-cognition-output");
            }
            let subjects: BTreeSet<_> = window
                .items
                .iter()
                .filter_map(|row| row.attribution.as_ref().map(|a| a.subject))
                .chain([observer])
                .collect();
            let exact = |r: &Relationship| value.relationships.contains(r);
            if prior
                .value
                .relationships
                .iter()
                .any(|r| !subjects.contains(&r.target_id) && !exact(r))
                || value.relationships.iter().any(|r| {
                    !subjects.contains(&r.target_id) && !prior.value.relationships.contains(r)
                })
            {
                return Err("invalid-cognition-target");
            }
            if value == &prior.value {
                return Ok(None);
            }
            Ok(Some(State {
                revision: model::next(&prior.revision, &prior.revision)?,
                enabled: true,
                value: value.clone(),
            }))
        }
        _ => Err("invalid-cognition-output"),
    }
}
/// Selected actor only, with both subscription and narration opt-ins.
pub fn disclosed(
    g: &impl Graph,
    id: Uuid,
    observer: Uuid,
    conversation: Uuid,
) -> Result<Option<State>> {
    let sub = model::subscription(g, id)?;
    if !sub.enabled
        || sub.observer_id != observer
        || sub.conversation_id != conversation
        || !model::narration_enabled(g, id)?
    {
        return Ok(None);
    }
    Ok(state(g, id)?.filter(|s| s.enabled))
}
fn obj(props: Value) -> Value {
    let required: Vec<_> = props.as_object().unwrap().keys().cloned().collect();
    json!({"type":"object","properties":props,"required":required,"additionalProperties":false})
}
fn text() -> Value {
    json!({"type":"string","maxLength":MAX_TEXT})
}
fn rev() -> Value {
    json!({"type":"string","pattern":"^[1-9][0-9]{0,19}$"})
}
fn id() -> Value {
    json!({"type":"string","format":"uuid"})
}
fn value_schema() -> Value {
    obj(json!({
        "beliefs":{"type":"array","maxItems":8,"items":text()},
        "activeGoal":text(),"focus":text(),"tension":text(),
        "relationships":{"type":"array","maxItems":8,"items":obj(json!({
            "targetId":id(),"perception":text(),"stance":text(),"unresolvedTension":text()
        }))}
    }))
}
pub fn state_schema() -> Value {
    obj(json!({"revision":rev(),"enabled":{"type":"boolean"},"value":value_schema()}))
}
pub fn update_schema() -> Value {
    json!({"oneOf":[obj(json!({"kind":{"const":"no-change"}})),obj(json!({"kind":{"const":"replace"},"value":value_schema()}))]})
}
pub fn command_schema() -> Value {
    obj(
        json!({"subscriptionId":id(),"expectedSubscriptionRevision":rev(),"expectedStateRevision":{"oneOf":[rev(),{"type":"null"}]},"enabled":{"type":"boolean"}}),
    )
}
