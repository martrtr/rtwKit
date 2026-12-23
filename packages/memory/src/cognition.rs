//! Private, current interpretations owned by one World character.
use crate::model::{self, Graph, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

pub const STATE: &str = "rintawa.memory.cognition@4";
pub const COMMAND: &str = "rintawa.memory.cognition-author@2";
const MAX_TEXT: usize = 512;
const MAX_STATE: usize = 8192;
const MAX_RELATIONS: usize = 64;
const MAX_RELATION_BYTES: usize = 32 * 1024;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cognition {
    pub beliefs: Vec<String>,
    pub active_goal: String,
    pub goals: Vec<String>,
    pub needs: Vec<String>,
    pub motives: Vec<String>,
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
    pub affinity: Option<i32>,
    pub trust: Option<i32>,
    pub attachment: Option<i32>,
    pub fear: Option<i32>,
    pub significance: Option<i32>,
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
    pub character_id: Uuid,
    pub expected_state_revision: Option<String>,
    pub enabled: bool,
    pub value: Option<Cognition>,
}
impl Relationship {
    pub fn valid_axes(&self) -> bool {
        [self.affinity, self.trust]
            .into_iter()
            .flatten()
            .all(|n| (-100..=100).contains(&n))
            && [self.attachment, self.fear, self.significance]
                .into_iter()
                .flatten()
                .all(|n| (0..=100).contains(&n))
    }
}
pub fn relation_axis_schema(signed: bool) -> Value {
    json!({"type":["integer","null"],"minimum":if signed {-100} else {0},"maximum":100})
}
impl Cognition {
    fn valid(&self) -> bool {
        let short = |s: &String| s.len() <= MAX_TEXT;
        self.beliefs.len() <= 8
            && self
                .beliefs
                .iter()
                .all(|s| short(s) && !s.trim().is_empty())
            && [&self.goals, &self.needs, &self.motives]
                .iter()
                .all(|list| {
                    list.len() <= 8 && list.iter().all(|s| short(s) && !s.trim().is_empty())
                })
            && short(&self.active_goal)
            && short(&self.focus)
            && short(&self.tension)
            && self.relationships.len() <= MAX_RELATIONS
            && self.relationships.iter().all(|r| {
                short(&r.perception)
                    && short(&r.stance)
                    && short(&r.unresolved_tension)
                    && r.valid_axes()
            })
            && self
                .relationships
                .iter()
                .map(|r| r.target_id)
                .collect::<BTreeSet<_>>()
                .len()
                == self.relationships.len()
            && serde_json::to_vec(&self.relationships).is_ok_and(|b| b.len() <= MAX_RELATION_BYTES)
            && serde_json::to_vec(&Cognition {
                relationships: vec![],
                ..self.clone()
            })
            .is_ok_and(|b| b.len() <= MAX_STATE)
    }
}
pub fn state(g: &impl Graph, id: Uuid) -> Result<Option<State>> {
    character_state(g, model::subscription(g, id)?.observer_id)
}
pub fn character_state(g: &impl Graph, id: Uuid) -> Result<Option<State>> {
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
    if g.item(c.character_id)?
        .is_none_or(|v| v["kind"] != "object")
    {
        return Err("invalid-observer");
    }
    let current = character_state(g, c.character_id)?;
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
    let observer = c.character_id;
    if let Some(value) = c.value {
        if !value.valid() {
            return Err("invalid-cognition-output");
        }
        for r in &value.relationships {
            if r.target_id == observer
                || g.item(r.target_id)?
                    .is_none_or(|item| item["kind"] != "object")
            {
                return Err("invalid-cognition-target");
            }
        }
        s.value = value;
    }
    Ok(json!({"changes":[model::set(observer,STATE,s)]}))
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
            if value.relationships.iter().any(|r| r.target_id == observer) {
                return Err("invalid-cognition-target");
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
    // Source narration opt-in controls disclosure; enabled controls only inference.
    state(g, id)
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
        "activeGoal":text(),"goals":{"type":"array","maxItems":8,"items":text()},"needs":{"type":"array","maxItems":8,"items":text()},"motives":{"type":"array","maxItems":8,"items":text()},"focus":text(),"tension":text(),
        "relationships":{"type":"array","maxItems":MAX_RELATIONS,"items":obj(json!({
            "targetId":id(),"perception":text(),"stance":text(),"unresolvedTension":text(),"affinity":relation_axis_schema(true),"trust":relation_axis_schema(true),"attachment":relation_axis_schema(false),"fear":relation_axis_schema(false),"significance":relation_axis_schema(false)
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
        json!({"characterId":id(),"expectedStateRevision":{"oneOf":[rev(),{"type":"null"}]},"enabled":{"type":"boolean"},"value":{"oneOf":[value_schema(),{"type":"null"}]}}),
    )
}
