//! Atomic, revision-checked edits of Atlas-owned lore properties.
use crate::{lore, model};
use model::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

pub const COMMAND: &str = "rintawa.world-atlas.lore-batch@1";
const LIMIT: usize = 64;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Method {
    BeginEditLore,
    BeginRemoveLore,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    method: Method,
    entries: Vec<Entry>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    item_id: Uuid,
    expected_revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    patch: Option<Patch>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Patch {
    Mode(Mode),
    Keys(Vec<String>),
    SecondaryKeys(Vec<String>),
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Disabled,
    Keyword,
    Always,
}

pub fn schema() -> Value {
    let keys = json!({"type":"array","maxItems":32,"items":{"type":"string","minLength":1,"maxLength":256}});
    let entry = json!({"type":"object","additionalProperties":false,"required":["itemId","expectedRevision"],
    "properties":{
        "itemId":{"type":"string","format":"uuid"},
        "expectedRevision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},
        "patch":{"type":"object","additionalProperties":false,"minProperties":1,"maxProperties":1,
            "properties":{"mode":{"enum":["disabled","keyword","always"]},"keys":keys,"secondaryKeys":keys}}
    }});
    json!({"type":"object","additionalProperties":false,"required":["method","entries"],
        "properties":{"method":{"enum":["begin-edit-lore","begin-remove-lore"]},
            "entries":{"type":"array","minItems":1,"maxItems":LIMIT,"items":entry}}})
}

impl Batch {
    pub fn ids(&self) -> Result<Vec<String>> {
        if !(1..=LIMIT).contains(&self.entries.len()) {
            return Err("invalid-request");
        }
        let mut seen = BTreeSet::new();
        for e in &self.entries {
            if !seen.insert(e.item_id)
                || e.patch.is_some() != matches!(self.method, Method::BeginEditLore)
            {
                return Err("invalid-request");
            }
        }
        Ok(self.entries.iter().map(|e| e.item_id.to_string()).collect())
    }
    pub fn changes(self, graph: &impl lore::Graph) -> Result<Value> {
        self.ids()?;
        let mut steps = Vec::new();
        for entry in self.entries {
            let id = entry.item_id;
            let mut record = lore::record(graph, id)?;
            if entry.expected_revision != record.revision {
                return Err("revision-conflict");
            }
            let Some(patch) = entry.patch else {
                steps.push(json!({"operation":"remove-property","item":id,"key":{"id":"rintawa.world-atlas.lore","version":2}}));
                continue;
            };
            match patch {
                Patch::Mode(mode) => {
                    record.enabled = !matches!(mode, Mode::Disabled);
                    record.constant = matches!(mode, Mode::Always);
                }
                Patch::Keys(keys) => record.keys = keys,
                Patch::SecondaryKeys(keys) => record.secondary_keys = keys,
            }
            record.revision = model::revision(&record.revision)
                .and_then(|n| n.checked_add(1))
                .ok_or("revision-exhausted")?
                .to_string();
            if !record.valid() {
                return Err("invalid-record");
            }
            steps.push(lore::set(id, &record));
        }
        let result = json!({"changes":steps});
        if serde_json::to_vec(&result)
            .map_err(|_| "unavailable")?
            .len()
            > 65536
        {
            return Err("message-too-large");
        }
        Ok(result)
    }
}
