//! Native World lore authored in Atlas and selected by explicit contextual rules.
use crate::model::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const KEY: &str = "rintawa.world-atlas.lore@2";
pub const AUTHOR: &str = "rintawa.world-atlas.lore-author@2";
pub const MAX_ENTRIES: usize = 1024;
pub trait Graph {
    fn item(&self, id: Uuid) -> Result<Option<Value>>;
    fn property(&self, id: Uuid) -> Result<Option<Value>>;
    fn ids(&self) -> Result<Vec<Uuid>>;
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asset {
    pub digest: String,
    pub size: String,
    pub media_type: String,
}
impl Asset {
    pub fn valid(&self) -> bool {
        self.valid_ref(65536) && self.media_type == "text/plain"
    }
    pub(crate) fn valid_ref(&self, max: u64) -> bool {
        let Some(hex) = self.digest.strip_prefix("sha256:") else {
            return false;
        };
        let Ok(size) = self.size.parse::<u64>() else {
            return false;
        };
        hex.len() == 64
            && hex
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            && size > 0
            && size <= max
            && self.size == size.to_string()
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Position {
    BeforeCharacter,
    AfterCharacter,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Record {
    pub revision: String,
    pub name: String,
    pub content: Option<Asset>,
    pub keys: Vec<String>,
    pub secondary_keys: Vec<String>,
    pub enabled: bool,
    pub constant: bool,
    pub selective: bool,
    pub case_sensitive: bool,
    pub priority: i32,
    pub order: i32,
    pub position: Position,
    pub scan_depth: u32,
    pub token_budget: u32,
}
impl Record {
    pub fn valid(&self) -> bool {
        let terms = |v: &Vec<String>| {
            v.len() <= 32 && v.iter().all(|s| !s.trim().is_empty() && s.len() <= 256)
        };
        crate::model::revision(&self.revision).is_some()
            && self.name.len() <= 256
            && terms(&self.keys)
            && terms(&self.secondary_keys)
            && self.content.as_ref().is_none_or(Asset::valid)
            && (!self.enabled || self.content.is_some())
            && (-10000..=10000).contains(&self.priority)
            && (-1000000..=1000000).contains(&self.order)
            && self.scan_depth <= 256
            && self.token_budget <= 65536
            && serde_json::to_vec(self).is_ok_and(|b| b.len() < 65536)
    }
}
pub fn schema() -> Value {
    let asset = json!({"type":"object","properties":{"digest":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"},"size":{"type":"string","pattern":"^[1-9][0-9]*$"},"mediaType":{"const":"text/plain"}},"required":["digest","size","mediaType"],"additionalProperties":false});
    let terms = json!({"type":"array","maxItems":32,"items":{"type":"string","minLength":1,"maxLength":256}});
    json!({"type":"object","properties":{
        "revision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},"name":{"type":"string","maxLength":256},
        "content":{"anyOf":[asset,{"type":"null"}]},"keys":terms,"secondaryKeys":terms,"enabled":{"type":"boolean"},
        "constant":{"type":"boolean"},"selective":{"type":"boolean"},"caseSensitive":{"type":"boolean"},
        "priority":{"type":"integer","minimum":-10000,"maximum":10000},
        "order":{"type":"integer","minimum":-1000000,"maximum":1000000},
        "position":{"enum":["before-character","after-character"]},
        "scanDepth":{"type":"integer","minimum":0,"maximum":256},"tokenBudget":{"type":"integer","minimum":0,"maximum":65536}},
        "required":["revision","name","content","keys","secondaryKeys","enabled","constant","selective","caseSensitive","priority","order","position","scanDepth","tokenBudget"],"additionalProperties":false})
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Mutation {
    BeginEnsureNativeLore {
        item_id: Uuid,
        lore: Record,
    },
    BeginCreateLore {
        item_id: Uuid,
        record: Record,
    },
    BeginUpdateLore {
        item_id: Uuid,
        expected_revision: String,
        record: Record,
    },
}
impl Mutation {
    pub fn id(&self) -> Uuid {
        match self {
            Self::BeginEnsureNativeLore { item_id, .. }
            | Self::BeginCreateLore { item_id, .. }
            | Self::BeginUpdateLore { item_id, .. } => *item_id,
        }
    }
}
pub fn author_schema() -> Value {
    let id = json!({"type":"string","format":"uuid"});
    let rev = json!({"type":"string","pattern":"^[1-9][0-9]{0,19}$"});
    let record = schema();
    json!({"oneOf":[
        {"type":"object","properties":{"method":{"const":"begin-ensure-native-lore"},"itemId":id,"lore":record},"required":["method","itemId","lore"],"additionalProperties":false},
        {"type":"object","properties":{"method":{"const":"begin-create-lore"},"itemId":id,"record":record},"required":["method","itemId","record"],"additionalProperties":false},
        {"type":"object","properties":{"method":{"const":"begin-update-lore"},"itemId":id,"expectedRevision":rev,"record":record},"required":["method","itemId","expectedRevision","record"],"additionalProperties":false}
    ]})
}
pub fn record(g: &impl Graph, id: Uuid) -> Result<Record> {
    let value = g.property(id)?.ok_or("not-found")?;
    if g.item(id)?.is_none_or(|i| i["kind"] != "object") {
        return Err("invalid-stored-data");
    }
    let r: Record = serde_json::from_value(value).map_err(|_| "invalid-stored-data")?;
    if !r.valid() {
        return Err("invalid-stored-data");
    }
    Ok(r)
}
pub fn dto(g: &impl Graph, id: Uuid, summary: bool) -> Result<Value> {
    let mut v = json!(record(g, id)?);
    v["id"] = json!(id);
    if summary {
        v["hasContent"] = json!(!v["content"].is_null());
        v.as_object_mut().unwrap().remove("content");
    }
    Ok(v)
}
pub(crate) fn set(id: Uuid, record: &Record) -> Value {
    json!({"operation":"set-property","item":id,"key":{"id":"rintawa.world-atlas.lore","version":2},"data":record})
}
pub fn changes(g: &impl Graph, m: Mutation) -> Result<Value> {
    let id = m.id();
    let (r, create, ensure) = match m {
        Mutation::BeginEnsureNativeLore { lore, .. } => (lore, true, true),
        Mutation::BeginCreateLore { record, .. } => (record, true, false),
        Mutation::BeginUpdateLore {
            expected_revision,
            record,
            ..
        } => {
            let old = self::record(g, id)?;
            let n = crate::model::revision(&expected_revision).ok_or("invalid-revision")?;
            if old.revision != expected_revision {
                return Err("revision-conflict");
            }
            if record.revision != n.checked_add(1).ok_or("revision-exhausted")?.to_string() {
                return Err("invalid-revision");
            }
            (record, false, false)
        }
    };
    if !r.valid() {
        return Err("invalid-record");
    }
    if create && r.revision != "1" {
        return Err("invalid-revision");
    }
    if create {
        if let Some(existing) = g.property(id)? {
            if ensure && g.item(id)?.is_some_and(|i| i["kind"] == "object") && existing == json!(r)
            {
                return Ok(json!({"changes":[]}));
            }
            return Err("item-exists");
        }
        if g.ids()?.len() >= MAX_ENTRIES {
            return Err("limit-exceeded");
        }
    }
    let mut steps = vec![];
    if create && g.item(id)?.is_none() {
        steps.push(json!({"operation":"create-object","id":id}));
    }
    if create && !ensure && steps.len() != 1 {
        return Err("item-exists");
    }
    steps.push(set(id, &r));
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
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Selected {
    pub entries: Vec<(Uuid, Record)>,
    pub omitted: usize,
}
fn match_terms(terms: &[String], text: &str, case: bool) -> bool {
    if case {
        terms.iter().any(|s| text.contains(s))
    } else {
        let text = text.to_lowercase();
        terms.iter().any(|s| text.contains(&s.to_lowercase()))
    }
}
pub fn select(g: &impl Graph, history: &[String]) -> Result<Selected> {
    if history.len() > 256 || history.iter().map(String::len).sum::<usize>() > 65536 {
        return Err("invalid-history");
    }
    let ids = g.ids()?;
    if ids.len() > MAX_ENTRIES {
        return Err("limit-exceeded");
    }
    let mut matches = Vec::new();
    for id in ids {
        let r = record(g, id)?;
        if !r.enabled {
            continue;
        }
        let text = history
            .iter()
            .rev()
            .take(r.scan_depth as usize)
            .rev()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        let primary = match_terms(&r.keys, &text, r.case_sensitive);
        let secondary = !r.selective || match_terms(&r.secondary_keys, &text, r.case_sensitive);
        if r.constant || (primary && secondary) {
            matches.push((id, r));
        }
    }
    matches.sort_by(|a, b| {
        b.1.priority
            .cmp(&a.1.priority)
            .then(a.1.order.cmp(&b.1.order))
            .then(a.0.cmp(&b.0))
    });
    let total = matches.len();
    let cap = matches
        .iter()
        .map(|(_, r)| r.token_budget as usize)
        .min()
        .unwrap_or(65536);
    let mut selected = Vec::new();
    let mut spent: usize = 0;
    for (id, r) in matches {
        let size = r
            .content
            .as_ref()
            .map(|a| a.size.parse::<usize>().unwrap_or(usize::MAX))
            .unwrap_or(0);
        if spent.saturating_add(size) > cap {
            continue;
        }
        spent += size;
        selected.push((id, r));
    }
    Ok(Selected {
        omitted: total - selected.len(),
        entries: selected,
    })
}
pub fn selection_dto(s: &Selected) -> Value {
    json!({"entries":s.entries.iter().map(|(id,r)|json!({"id":id,"revision":r.revision,"name":r.name,"content":r.content,"position":r.position})).collect::<Vec<_>>(),"truncated":s.omitted>0,"omitted":s.omitted})
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Store(BTreeMap<Uuid, Record>);
    impl Graph for Store {
        fn item(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self.0.contains_key(&id).then(|| json!({"kind":"object"})))
        }
        fn property(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self.0.get(&id).map(|r| json!(r)))
        }
        fn ids(&self) -> Result<Vec<Uuid>> {
            Ok(self.0.keys().copied().collect())
        }
    }
    fn record() -> Record {
        Record {
            revision: "1".into(),
            name: "Court".into(),
            content: Some(Asset {
                digest: format!("sha256:{}", "a".repeat(64)),
                size: "10".into(),
                media_type: "text/plain".into(),
            }),
            keys: vec!["castle".into()],
            secondary_keys: vec!["king".into()],
            enabled: true,
            constant: false,
            selective: true,
            case_sensitive: false,
            priority: 2,
            order: 1,
            position: Position::BeforeCharacter,
            scan_depth: 4,
            token_budget: 100,
        }
    }
    #[test]
    fn batch_is_revision_checked_and_only_removes_the_lore_property() {
        let a = Uuid::from_u128(7);
        let b = Uuid::from_u128(8);
        let store = Store(BTreeMap::from([(a, record()), (b, record())]));
        let change = |method: &str, entries: Value| {
            serde_json::from_value::<crate::lore_batch::Batch>(
                json!({"method":method,"entries":entries}),
            )
            .unwrap()
            .changes(&store)
        };
        let first = json!({"itemId":a,"expectedRevision":"1","patch":{"mode":"always"}});
        let mut second =
            json!({"itemId":b,"expectedRevision":"1","patch":{"secondaryKeys":["queen"]}});
        let result = change("begin-edit-lore", json!([first, second])).unwrap();
        assert_eq!(result["changes"][0]["data"]["constant"], true);
        assert_eq!(result["changes"][0]["data"]["revision"], "2");
        assert_eq!(
            result["changes"][1]["data"]["secondaryKeys"],
            json!(["queen"])
        );
        assert_eq!(result["changes"][1]["data"]["keys"], json!(["castle"]));
        second["expectedRevision"] = json!("2");
        assert_eq!(
            change("begin-edit-lore", json!([first, second])),
            Err("revision-conflict")
        );
        assert_eq!(
            change("begin-edit-lore", json!([first, first])),
            Err("invalid-request")
        );
        let remove = json!({"itemId":a,"expectedRevision":"1"});
        assert_eq!(
            change("begin-edit-lore", json!([remove])),
            Err("invalid-request")
        );
        assert_eq!(
            change("begin-remove-lore", json!([first])),
            Err("invalid-request")
        );
        assert_eq!(
            change("begin-remove-lore", json!([remove])).unwrap(),
            json!({"changes":[
                {"operation":"remove-property","item":a,"key":{"id":"rintawa.world-atlas.lore","version":2}}
            ]})
        );
    }

    #[test]
    fn selective_case_order_and_budget() {
        let mut store = Store::default();
        store.0.insert(Uuid::from_u128(1), record());
        assert_eq!(
            select(&store, &["CASTLE".into(), "the KING".into()])
                .unwrap()
                .entries
                .len(),
            1
        );
        assert_eq!(select(&store, &["CASTLE".into()]).unwrap().entries.len(), 0);
        store.0.get_mut(&Uuid::from_u128(1)).unwrap().case_sensitive = true;
        assert_eq!(
            select(&store, &["CASTLE".into(), "the KING".into()])
                .unwrap()
                .entries
                .len(),
            0
        );
        store.0.get_mut(&Uuid::from_u128(1)).unwrap().constant = true;
        assert_eq!(select(&store, &[]).unwrap().entries.len(), 1);
        store.0.get_mut(&Uuid::from_u128(1)).unwrap().token_budget = 9;
        assert_eq!(select(&store, &[]).unwrap().omitted, 1);
    }
    #[test]
    fn matching_lore_is_not_cut_off_at_eight_entries() {
        let mut store = Store::default();
        for n in 1..=16 {
            let mut row = record();
            row.constant = true;
            row.selective = false;
            row.token_budget = 1000;
            store.0.insert(Uuid::from_u128(n), row);
        }
        let selected = select(&store, &[]).unwrap();
        assert_eq!(selected.entries.len(), 16);
        assert_eq!(selected.omitted, 0);
    }
    #[test]
    fn ensure_exact_rejects_conflict() {
        let mut store = Store::default();
        let id = Uuid::from_u128(1);
        let r = record();
        assert_eq!(
            changes(
                &store,
                Mutation::BeginEnsureNativeLore {
                    item_id: id,
                    lore: r.clone()
                }
            )
            .unwrap()["changes"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        store.0.insert(id, r.clone());
        assert_eq!(
            changes(
                &store,
                Mutation::BeginEnsureNativeLore {
                    item_id: id,
                    lore: r.clone()
                }
            )
            .unwrap()["changes"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        let mut different = r;
        different.priority = 3;
        assert_eq!(
            changes(
                &store,
                Mutation::BeginEnsureNativeLore {
                    item_id: id,
                    lore: different
                }
            ),
            Err("item-exists")
        );
    }
}
