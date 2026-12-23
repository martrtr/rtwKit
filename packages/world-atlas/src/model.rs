//! Atlas-owned location records. Contextual membership belongs to Scenes.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const LOCATION: &str = "rintawa.world-atlas.location@1";
pub const AUTHOR: &str = "rintawa.world-atlas.author@1";
pub type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub revision: String,
    pub name: String,
    pub description: String,
    pub archived: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub background: Option<crate::lore::Asset>,
}
pub fn revision(s: &str) -> Option<u64> {
    s.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == s)
}
impl Record {
    pub fn valid(&self) -> bool {
        revision(&self.revision).is_some()
            && !self.name.trim().is_empty()
            && self.name.len() <= 512
            && self.description.len() <= 8192
            && self.background.as_ref().is_none_or(|asset| {
                asset.valid_ref(64 * 1024 * 1024)
                    && matches!(
                        asset.media_type.as_str(),
                        "image/png" | "image/jpeg" | "image/webp"
                    )
            })
            && serde_json::to_vec(self).is_ok_and(|v| v.len() <= 60 * 1024)
    }
}
pub fn record_schema() -> Value {
    let background = json!({"type":"object","properties":{
        "digest":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"},
        "size":{"type":"string","pattern":"^[1-9][0-9]{0,7}$"},
        "mediaType":{"enum":["image/png","image/jpeg","image/webp"]}
    },"required":["digest","size","mediaType"],"additionalProperties":false});
    json!({"type":"object","properties":{"background":background,"revision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},"name":{"type":"string","minLength":1,"maxLength":512},"description":{"type":"string","maxLength":8192},"archived":{"type":"boolean"}},"required":["revision","name","description","archived"],"additionalProperties":false})
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Mutation {
    BeginCreateLocation {
        item_id: Uuid,
        record: Record,
    },
    BeginUpdateLocation {
        item_id: Uuid,
        expected_revision: String,
        record: Record,
    },
}
impl Mutation {
    pub fn item_ids(&self) -> Vec<Uuid> {
        match self {
            Self::BeginCreateLocation { item_id, .. }
            | Self::BeginUpdateLocation { item_id, .. } => vec![*item_id],
        }
    }
}
pub fn author_schema() -> Value {
    let id = json!({"type":"string","pattern":"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"});
    let make = |method: &str, expected: bool| {
        let mut props = json!({"method":{"const":method},"itemId":id,"record":record_schema()});
        if expected {
            props["expectedRevision"] = json!({"type":"string","pattern":"^[1-9][0-9]{0,19}$"});
        }
        let required: Vec<_> = props.as_object().unwrap().keys().cloned().collect();
        json!({"type":"object","properties":props,"required":required,"additionalProperties":false})
    };
    json!({"oneOf":[make("begin-create-location",false),make("begin-update-location",true)]})
}

/// Both read surfaces implement this interface; authoring uses the pinned System snapshot.
pub trait Graph {
    fn item(&self, id: Uuid) -> Result<Option<Value>>;
    fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>>;
}
pub fn record(g: &impl Graph, id: Uuid) -> Result<Record> {
    let value = g.property(id, LOCATION)?.ok_or("not-found")?;
    if g.item(id)?.is_none_or(|v| v["kind"] != "object") {
        return Err("invalid-stored-data");
    }
    let rec: Record = serde_json::from_value(value).map_err(|_| "invalid-stored-data")?;
    if !rec.valid() {
        return Err("invalid-stored-data");
    }
    Ok(rec)
}
pub fn dto(g: &impl Graph, id: Uuid, summary: bool) -> Result<Value> {
    let mut v = serde_json::to_value(record(g, id)?).map_err(|_| "unavailable")?;
    v["id"] = json!(id);
    if summary {
        v.as_object_mut().unwrap().remove("description");
    }
    Ok(v)
}
fn fresh(g: &impl Graph, id: Uuid) -> Result<()> {
    if g.item(id)?.is_some() {
        Err("item-exists")
    } else {
        Ok(())
    }
}
fn next(old: &Record, expected: &str) -> Result<String> {
    let rev = revision(expected).ok_or("invalid-revision")?;
    if old.revision != expected {
        return Err("revision-conflict");
    }
    Ok(rev.checked_add(1).ok_or("invalid-revision")?.to_string())
}
fn set(id: Uuid, data: Value) -> Value {
    json!({"operation":"set-property","item":id,"key":{"id":"rintawa.world-atlas.location","version":1},"data":data})
}
fn create(id: Uuid) -> Value {
    json!({"operation":"create-object","id":id})
}
fn verify_new(rec: &Record, rev: &str) -> Result<()> {
    if !rec.valid() {
        return Err("invalid-record");
    }
    if rec.revision != rev {
        return Err("invalid-revision");
    }
    Ok(())
}
pub fn changes(g: &impl Graph, m: Mutation) -> Result<Value> {
    let tx = match m {
        Mutation::BeginCreateLocation {
            item_id,
            record: rec,
        } => {
            fresh(g, item_id)?;
            verify_new(&rec, "1")?;
            vec![create(item_id), set(item_id, json!(rec))]
        }
        Mutation::BeginUpdateLocation {
            item_id,
            expected_revision,
            record: rec,
        } => {
            let old = record(g, item_id)?;
            verify_new(&rec, &next(&old, &expected_revision)?)?;
            vec![set(item_id, json!(rec))]
        }
    };
    let v = json!({"changes":tx});
    if v.to_string().len() > 65536 {
        return Err("message-too-large");
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Fixture {
        items: BTreeMap<Uuid, Value>,
        properties: BTreeMap<Uuid, Value>,
    }
    impl Graph for Fixture {
        fn item(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self.items.get(&id).cloned())
        }
        fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
            assert_eq!(key, LOCATION);
            Ok(self.properties.get(&id).cloned())
        }
    }
    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }
    fn rec() -> Record {
        Record {
            revision: "1".into(),
            name: "Harbor".into(),
            description: "Dock".into(),
            archived: false,
            background: None,
        }
    }
    #[test]
    fn record_validation_and_schema() {
        let mut r = rec();
        r.name = "é".repeat(256);
        r.description = "🦉".repeat(2048);
        assert!(r.valid());
        r.name.push('x');
        assert!(!r.valid());
        r.name = " ".into();
        assert!(!r.valid());
        r.name = "Harbor".into();
        r.description.push('x');
        assert!(!r.valid());
        for invalid in ["0", "01", "+1", "18446744073709551616", ""] {
            assert!(revision(invalid).is_none());
        }
        assert_eq!(revision("18446744073709551615"), Some(u64::MAX));
        assert_eq!(record_schema()["additionalProperties"], false);
        assert!(serde_json::from_value::<Record>(json!({"name":"x","description":"","revision":"1","archived":false,"locationId":id(1)})).is_err());
    }
    #[test]
    fn create_and_update_location() {
        let mut f = Fixture::default();
        let tx = changes(
            &f,
            Mutation::BeginCreateLocation {
                item_id: id(1),
                record: rec(),
            },
        )
        .unwrap();
        assert_eq!(tx["changes"][0], create(id(1)));
        assert_eq!(tx["changes"][1]["data"]["name"], "Harbor");
        f.items.insert(id(1), json!({"id":id(1),"kind":"object"}));
        f.properties.insert(id(1), json!(rec()));
        assert_eq!(
            changes(
                &f,
                Mutation::BeginCreateLocation {
                    item_id: id(1),
                    record: rec()
                }
            ),
            Err("item-exists")
        );
        assert_eq!(dto(&f, id(1), true).unwrap().get("description"), None);
        assert_eq!(dto(&f, id(1), false).unwrap()["description"], "Dock");
        let mut changed = rec();
        changed.revision = "2".into();
        changed.archived = true;
        assert_eq!(
            changes(
                &f,
                Mutation::BeginUpdateLocation {
                    item_id: id(1),
                    expected_revision: "2".into(),
                    record: changed.clone()
                }
            ),
            Err("revision-conflict")
        );
        let tx = changes(
            &f,
            Mutation::BeginUpdateLocation {
                item_id: id(1),
                expected_revision: "1".into(),
                record: changed,
            },
        )
        .unwrap();
        assert_eq!(tx["changes"][0]["data"]["archived"], true);
    }
    #[test]
    fn background_is_optional_and_only_accepts_bounded_raster_assets() {
        let mut place = rec();
        assert!(json!(place).get("background").is_none());
        let mut asset = crate::lore::Asset {
            digest: format!("sha256:{}", "a".repeat(64)),
            size: "12500".into(),
            media_type: "image/webp".into(),
        };
        place.background = Some(asset.clone());
        assert!(place.valid());
        assert_eq!(
            serde_json::from_value::<Record>(json!(place)).unwrap(),
            place
        );
        asset.media_type = "image/svg+xml".into();
        place.background = Some(asset.clone());
        assert!(!place.valid());
        asset.media_type = "image/jpeg".into();
        asset.size = "67108865".into();
        place.background = Some(asset);
        assert!(!place.valid());
    }
}
