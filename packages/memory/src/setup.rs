//! Seed a newly imported Character before scene enrollment begins.
use crate::{
    affect, cognition, cycles,
    model::{self, Graph, Result},
};
use rintawa_discovery_contracts::{Enricher, Setup};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

pub const COMMAND: &str = "rintawa.memory.seed-character@1";
pub fn descriptor() -> Enricher {
    Enricher {
        id: "rintawa.memory.psychology".into(),
        target: "rintawa.character.actor".into(),
        label: "Psychology".into(),
        setup: Setup {
            guidance: "Only explicit character facts. Omit unknowns. Keep each value short.".into(),
            fields: [
                ("temperament", "Emotional disposition"),
                ("traits", "Distinct traits, comma separated"),
                ("values", "Core values, comma separated"),
                ("motives", "Stated motivations, comma separated"),
                ("goal", "Current goal"),
                ("beliefs", "Explicit beliefs, comma separated"),
            ]
            .into_iter()
            .map(|(key, value)| (key.into(), value.into()))
            .collect(),
        },
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Seed {
    pub item_id: Uuid,
    pub fields: BTreeMap<String, String>,
}

pub fn schema() -> Value {
    let mut fields = serde_json::Map::new();
    for key in descriptor().setup.fields.keys() {
        fields.insert(key.clone(), json!({"type":"string","maxLength":512}));
    }
    json!({"type":"object","additionalProperties":false,"required":["itemId","fields"],"properties":{
        "itemId":{"type":"string","format":"uuid"},
        "fields":{"type":"object","properties":fields,"additionalProperties":false}
    }})
}

pub fn ensure(g: &impl Graph, seed: Seed) -> Result<Value> {
    let id = seed.item_id;
    if seed.fields.is_empty()
        || !descriptor().setup.accepts(&seed.fields)
        || g.item(id)?.is_none_or(|v| v["kind"] != "object")
    {
        return Err("invalid-seed");
    }
    let text = |key: &str| seed.fields.get(key).map_or("", String::as_str);
    let list = |key: &str| {
        text(key)
            .split([',', ';', '，'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .take(8)
            .map(String::from)
            .collect()
    };
    let settings = cycles::Settings {
        temperament: text("temperament").into(),
        traits: list("traits"),
        values: list("values"),
        ..Default::default()
    };
    let cognition = cognition::State {
        revision: "1".into(),
        enabled: true,
        value: cognition::Cognition {
            active_goal: text("goal").into(),
            motives: list("motives"),
            beliefs: list("beliefs"),
            ..Default::default()
        },
    };
    let mood = cycles::new_state(settings, true);
    let mut changes = vec![];
    for (key, value) in [
        (affect::STATE, json!(mood)),
        (cognition::STATE, json!(cognition)),
    ] {
        match g.property(id, key)? {
            None => changes.push(model::set(id, key, value)),
            Some(old) if old == value => {}
            Some(_) => return Err("conflicting-initialization"),
        }
    }
    Ok(json!({"changes":changes}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct Store(BTreeMap<String, Value>);
    impl Graph for Store {
        fn item(&self, _: Uuid) -> Result<Option<Value>> {
            Ok(Some(json!({"kind":"object"})))
        }
        fn property(&self, _: Uuid, key: &str) -> Result<Option<Value>> {
            Ok(self.0.get(key).cloned())
        }
        fn page(&self, _: &str, _: Option<Uuid>) -> Result<Vec<Uuid>> {
            unreachable!()
        }
    }
    #[test]
    fn exact_replay_and_conflict() {
        let mut store = Store::default();
        let seed = Seed {
            item_id: Uuid::from_u128(1),
            fields: [
                ("traits".into(), "Loyal, kind".into()),
                ("goal".into(), "Return home".into()),
            ]
            .into(),
        };
        let result = ensure(&store, seed.clone()).unwrap();
        for change in result["changes"].as_array().unwrap() {
            let key = &change["key"];
            store.0.insert(
                format!("{}@{}", key["id"].as_str().unwrap(), key["version"]),
                change["data"].clone(),
            );
        }
        assert_eq!(
            affect::character_state(&store, seed.item_id)
                .unwrap()
                .unwrap()
                .settings
                .traits,
            ["Loyal", "kind"]
        );
        assert_eq!(
            cognition::character_state(&store, seed.item_id)
                .unwrap()
                .unwrap()
                .value
                .active_goal,
            "Return home"
        );
        assert_eq!(ensure(&store, seed.clone()).unwrap(), json!({"changes":[]}));
        store.0.get_mut(cognition::STATE).unwrap()["revision"] = json!("2");
        assert_eq!(ensure(&store, seed), Err("conflicting-initialization"));
    }
}
