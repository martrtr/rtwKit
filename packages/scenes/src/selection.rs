//! Scenes-owned selection on any ordinary context object; no Chat concepts.
use crate::model::{self, Graph};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;
pub const KEY: &str = "rintawa.scenes.selection@1";
pub const COMMAND: &str = "rintawa.scenes.set-selection@1";
pub type Result<T> = std::result::Result<T, &'static str>;
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub revision: String,
    pub scene_ids: Vec<Uuid>,
}
pub fn valid_revision(s: &str) -> bool {
    s.parse::<u64>().is_ok_and(|n| n > 0 && n.to_string() == s)
}
pub fn validate_ids(ids: &[Uuid]) -> Result<()> {
    if ids.len() > 4 || ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
        Err("invalid-scene-context")
    } else {
        Ok(())
    }
}
impl Binding {
    pub fn validate(&self) -> Result<()> {
        if !valid_revision(&self.revision) {
            return Err("invalid-scene-context");
        }
        validate_ids(&self.scene_ids)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Set {
    pub item_id: Uuid,
    pub expected_revision: Option<String>,
    pub scene_ids: Vec<Uuid>,
}
fn guarded_changes(s: &Set, current: Option<&Binding>) -> Result<Value> {
    validate_ids(&s.scene_ids)?;
    if let Some(b) = current {
        b.validate()?;
    }
    if s.expected_revision.as_deref() != current.map(|b| b.revision.as_str()) {
        return Err("stale-context");
    }
    if s.expected_revision
        .as_ref()
        .is_some_and(|r| !valid_revision(r))
    {
        return Err("invalid-scene-context");
    }
    let revision = current
        .map_or(Ok(1), |b| {
            b.revision
                .parse::<u64>()
                .unwrap()
                .checked_add(1)
                .ok_or("revision-exhausted")
        })?
        .to_string();
    Ok(
        json!({"changes":[{"operation":"set-property","item":s.item_id,"key":{"id":"rintawa.scenes.selection","version":1},"data":Binding{revision,scene_ids:s.scene_ids.clone()}}]}),
    )
}
pub fn property_schema() -> Value {
    json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},"sceneIds":{"type":"array","maxItems":4,"uniqueItems":true,"items":{"type":"string","format":"uuid"}}},"required":["revision","sceneIds"],"additionalProperties":false})
}
pub fn command_schema() -> Value {
    json!({"type":"object","properties":{"itemId":{"type":"string","format":"uuid"},"expectedRevision":{"type":["string","null"],"pattern":"^[1-9][0-9]{0,19}$"},"sceneIds":property_schema()["properties"]["sceneIds"]},"required":["itemId","expectedRevision","sceneIds"],"additionalProperties":false})
}

pub fn read(g: &impl Graph, item: Uuid) -> Result<Option<Binding>> {
    if g.item(item)?.is_none_or(|v| v["kind"] != "object") {
        return Err("not-found");
    }
    let value = g
        .property(item, KEY)?
        .map(|v| serde_json::from_value::<Binding>(v).map_err(|_| "invalid-stored-data"))
        .transpose()?;
    if let Some(b) = &value {
        b.validate()?;
    }
    Ok(value)
}
pub fn changes(g: &impl Graph, s: &Set) -> Result<Value> {
    let current = read(g, s.item_id)?;
    for id in &s.scene_ids {
        model::scene(g, *id)?;
    }
    guarded_changes(s, current.as_ref())
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Store {
        items: Vec<Uuid>,
        props: BTreeMap<(Uuid, String), Value>,
    }
    impl Graph for Store {
        fn item(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self.items.contains(&id).then(|| json!({"kind":"object"})))
        }
        fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
            Ok(self.props.get(&(id, key.into())).cloned())
        }
    }
    #[test]
    fn selection_on_arbitrary_object_is_revision_guarded_and_checks_scene_targets() {
        let item = Uuid::from_u128(1);
        let scene = Uuid::from_u128(2);
        let mut g = Store {
            items: vec![item, scene],
            ..Store::default()
        };
        g.props.insert(
            (scene, model::CONTEXT.into()),
            json!({"revision":"1","title":"Room","description":""}),
        );
        let set = Set {
            item_id: item,
            expected_revision: None,
            scene_ids: vec![scene],
        };
        let tx = changes(&g, &set).unwrap();
        assert_eq!(tx["changes"][0]["item"], json!(item));
        assert_eq!(tx["changes"][0]["key"]["id"], "rintawa.scenes.selection");
        g.props
            .insert((item, KEY.into()), tx["changes"][0]["data"].clone());
        assert_eq!(changes(&g, &set).unwrap_err(), "stale-context");
        let set = Set {
            expected_revision: Some("1".into()),
            scene_ids: vec![Uuid::from_u128(99)],
            ..set
        };
        assert_eq!(changes(&g, &set).unwrap_err(), "not-found");
    }
}
