//! One durable observation and bounded intent per conversation; entity records
//! themselves remain exclusively owned by Character and Atlas.
use crate::{Entity, MAX_PROPOSALS};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

pub const JOURNAL: &str = "rintawa.discovery.journal@1";
pub const WRITE: &str = "rintawa.discovery.write-journal@1";
pub const PROVENANCE: &str = "rintawa.discovery.provenance@1";
pub const MARK: &str = "rintawa.discovery.mark@1";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceRef {
    pub entry_id: Uuid,
    pub message_id: Uuid,
    pub revision: String,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Planned,
    Creating,
    Created,
    Joining,
    Done,
    Failed,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Intent {
    pub item_id: Uuid,
    pub stage: Stage,
    pub kind: String,
    pub label: String,
    pub editor_label: String,
    pub attach_to_scene: bool,
    pub name: String,
    pub description: String,
    pub evidence: Vec<SourceRef>,
    pub after_entry_id: Option<Uuid>,
}
impl Intent {
    pub fn from_entity(item_id: Uuid, entity: Entity) -> Self {
        Self {
            item_id,
            stage: Stage::Planned,
            kind: entity.kind,
            label: entity.label,
            editor_label: entity.editor_label,
            attach_to_scene: entity.attach_to_scene,
            name: entity.name,
            description: entity.description,
            after_entry_id: None,
            evidence: entity
                .evidence
                .into_iter()
                .map(|row| SourceRef {
                    entry_id: row.entry_id,
                    message_id: row.message_id,
                    revision: row.revision,
                })
                .collect(),
        }
    }
    pub fn valid(&self) -> bool {
        !self.item_id.is_nil()
            && rintawa_discovery_contracts::valid_kind(&self.kind)
            && !self.label.is_empty()
            && self.label.len() <= 64
            && !self.editor_label.is_empty()
            && self.editor_label.len() <= 64
            && !self.name.trim().is_empty()
            && self.name.len() <= 128
            && self.description.len() <= 1024
            && (1..=3).contains(&self.evidence.len())
            && self
                .after_entry_id
                .is_none_or(|id| !id.is_nil() && id < self.evidence[0].entry_id)
            && self.evidence.iter().all(|r| {
                !r.entry_id.is_nil()
                    && !r.message_id.is_nil()
                    && !r.revision.is_empty()
                    && r.revision.len() <= 20
            })
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "phase", rename_all = "lowercase", deny_unknown_fields)]
pub enum Phase {
    Idle,
    Analyzing,
    Applying { intents: Vec<Intent> },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Journal {
    pub revision: String,
    /// Only a passive observation advances this cursor. A foreground
    /// introduction may precede the very first background window.
    pub head: Option<Uuid>,
    pub phase: Phase,
    pub error: Option<String>,
}
impl Journal {
    pub fn valid(&self) -> bool {
        revision(&self.revision).is_some()
            && self.head.is_none_or(|id| !id.is_nil())
            && (self.head.is_some() || !matches!(self.phase, Phase::Analyzing))
            && self.error.as_ref().is_none_or(|e| e.len() <= 256)
            && match &self.phase {
                Phase::Applying { intents } => {
                    !intents.is_empty()
                        && intents.len() <= MAX_PROPOSALS
                        && intents.iter().all(Intent::valid)
                        && intents
                            .iter()
                            .map(|i| i.item_id)
                            .collect::<BTreeSet<_>>()
                            .len()
                            == intents.len()
                }
                _ => true,
            }
    }
    pub fn next(&self, phase: Phase, error: Option<String>) -> Result<Self, &'static str> {
        Ok(Self {
            revision: revision(&self.revision)
                .and_then(|n| n.checked_add(1))
                .ok_or("invalid-revision")?
                .to_string(),
            head: self.head,
            phase,
            error,
        })
    }
}
fn revision(s: &str) -> Option<u64> {
    s.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == s)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Write {
    pub conversation_id: Uuid,
    pub expected_revision: Option<String>,
    pub next: Journal,
}
pub fn transition(old: Option<&Journal>, write: &Write) -> Result<(), &'static str> {
    if !write.next.valid()
        || old.is_some_and(|o| !o.valid())
        || old.map(|o| o.revision.as_str()) != write.expected_revision.as_deref()
    {
        return Err("revision-conflict");
    }
    let expected = old
        .map(|o| {
            revision(&o.revision)
                .and_then(|n| n.checked_add(1))
                .ok_or("invalid-revision")
        })
        .transpose()?
        .unwrap_or(1);
    if write.next.revision != expected.to_string() {
        return Err("invalid-revision");
    }
    match (old, &write.next.phase) {
        (None, Phase::Analyzing) => Ok(()),
        (previous, Phase::Applying { intents })
            if previous.is_none_or(|j| matches!(j.phase, Phase::Idle))
                && write.next.head == previous.and_then(|j| j.head)
                && intents.iter().all(|i| {
                    i.stage == Stage::Planned
                        && i.evidence.len() == 1
                        && i.evidence[0].entry_id == intents[0].evidence[0].entry_id
                }) =>
        {
            Ok(())
        }
        (Some(old), Phase::Analyzing)
            if matches!(old.phase, Phase::Idle) && write.next.head > old.head =>
        {
            Ok(())
        }
        (Some(old), Phase::Applying { intents })
            if matches!(old.phase, Phase::Analyzing)
                && write.next.head == old.head
                && intents.iter().all(|i| i.stage == Stage::Planned) =>
        {
            Ok(())
        }
        (Some(old), Phase::Applying { intents }) if write.next.head == old.head => {
            let Phase::Applying { intents: previous } = &old.phase else {
                return Err("invalid-discovery-transition");
            };
            if previous.len() != intents.len() {
                return Err("invalid-discovery-transition");
            }
            for (before, after) in previous.iter().zip(intents) {
                let mut unchanged = before.clone();
                unchanged.stage = after.stage;
                if unchanged != *after
                    || after.stage < before.stage
                    || matches!(before.stage, Stage::Done | Stage::Failed)
                        && after.stage != before.stage
                {
                    return Err("invalid-discovery-transition");
                }
            }
            Ok(())
        }
        (Some(old), Phase::Idle)
            if !matches!(old.phase, Phase::Idle) && write.next.head == old.head =>
        {
            Ok(())
        }
        _ => Err("invalid-discovery-transition"),
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Disposition {
    Provisional,
    Kept,
    Retired,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Provenance {
    pub revision: String,
    pub conversation_id: Uuid,
    pub intent: Intent,
    pub disposition: Disposition,
}
pub fn provenance_schema() -> Value {
    // Host validates structural bounds; owner evaluates transition and identity.
    json!({"type":"object","properties":{"revision":{"type":"string"},"conversationId":{"type":"string","format":"uuid"},
        "intent":intent_schema(),"disposition":{"enum":["provisional","kept","retired"]}},
        "required":["revision","conversationId","intent","disposition"],"additionalProperties":false})
}
fn intent_schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["itemId","stage","kind","label","editorLabel","attachToScene","name","description","evidence","afterEntryId"],"properties":{
    "itemId":{"type":"string","format":"uuid"},"stage":{"enum":["planned","creating","created","joining","done","failed"]},"kind":{"type":"string","maxLength":96},"label":{"type":"string","maxLength":64},"editorLabel":{"type":"string","maxLength":64},"attachToScene":{"type":"boolean"},"name":{"type":"string","maxLength":128},"description":{"type":"string","maxLength":1024},
    "afterEntryId":{"type":["string","null"],"format":"uuid"},"evidence":{"type":"array","minItems":1,"maxItems":3,"items":{"type":"object","additionalProperties":false,"required":["entryId","messageId","revision"],"properties":{"entryId":{"type":"string","format":"uuid"},"messageId":{"type":"string","format":"uuid"},"revision":{"type":"string","maxLength":20}}}}}})
}
pub fn journal_schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["revision","head","phase","error"],"properties":{
    "revision":{"type":"string"},"head":{"type":["string","null"],"format":"uuid"},"error":{"type":["string","null"],"maxLength":256},
    "phase":{"oneOf":[{"type":"object","additionalProperties":false,"required":["phase"],"properties":{"phase":{"enum":["idle","analyzing"]}}},
    {"type":"object","additionalProperties":false,"required":["phase","intents"],"properties":{"phase":{"const":"applying"},"intents":{"type":"array","minItems":1,"maxItems":3,"items":intent_schema()}}}]}}})
}
pub fn write_schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["conversationId","expectedRevision","next"],
    "properties":{"conversationId":{"type":"string","format":"uuid"},"expectedRevision":{"type":["string","null"]},"next":journal_schema()}})
}
pub fn mark_schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["itemId","expectedRevision","next"],
    "properties":{"itemId":{"type":"string","format":"uuid"},"expectedRevision":{"type":["string","null"]},"next":provenance_schema()}})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn durable_marker_blocks_replay_and_keeps_exact_head() {
        let id = Uuid::from_u128(1);
        let mut w = Write {
            conversation_id: id,
            expected_revision: None,
            next: Journal {
                revision: "1".into(),
                head: Some(Uuid::from_u128(2)),
                phase: Phase::Analyzing,
                error: None,
            },
        };
        assert!(transition(None, &w).is_ok());
        let old = w.next.clone();
        w.expected_revision = Some("1".into());
        w.next.revision = "2".into();
        assert!(transition(Some(&old), &w).is_err());
        w.next = old
            .next(Phase::Idle, Some("outcome-unknown".into()))
            .unwrap();
        assert!(transition(Some(&old), &w).is_ok());
        let idle = w.next.clone();
        w.expected_revision = Some("2".into());
        w.next = idle.next(Phase::Analyzing, None).unwrap();
        assert!(transition(Some(&idle), &w).is_err());
        w.next.head = Some(Uuid::from_u128(3));
        assert!(transition(Some(&idle), &w).is_ok());
    }
}

pub const POLICY: &str = "rintawa.discovery.policy@1";
pub const CONFIGURE: &str = "rintawa.discovery.configure@1";
pub const ROOT: Uuid = Uuid::from_u128(0xd855f29969ac44a685b360145af62bdd);
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub revision: String,
    pub enabled: bool,
}
pub fn policy_schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["revision","enabled"],"properties":{"revision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},"enabled":{"type":"boolean"}}})
}
pub fn configure_schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["expectedRevision","enabled"],"properties":{"expectedRevision":{"type":"string"},"enabled":{"type":"boolean"}}})
}
pub fn next_policy(old: &Policy, expected: &str, enabled: bool) -> Result<Policy, &'static str> {
    if old.revision != expected {
        return Err("revision-conflict");
    }
    Ok(Policy {
        revision: revision(expected)
            .and_then(|n| n.checked_add(1))
            .ok_or("invalid-revision")?
            .to_string(),
        enabled,
    })
}
pub fn disposition_transition(old: &Provenance, next: &Provenance) -> Result<(), &'static str> {
    if old.intent != next.intent
        || old.conversation_id != next.conversation_id
        || revision(&old.revision)
            .and_then(|n| n.checked_add(1))
            .map(|n| n.to_string())
            != Some(next.revision.clone())
        || !matches!(
            (&old.disposition, &next.disposition),
            (
                Disposition::Provisional,
                Disposition::Kept | Disposition::Retired
            ) | (Disposition::Kept, Disposition::Retired)
        )
    {
        return Err("invalid-provenance-transition");
    }
    Ok(())
}
