//! Native narrator and one-shot World setup. No external card DTOs at runtime.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const ROOT: &str = "d855f299-69ac-44a6-85b3-60145af62bdd";
pub const MODE: &str = "rintawa.narrator.mode@1";
pub const WORLD: &str = "rintawa.narrator.world@1";
pub const SETUP: &str = "rintawa.narrator.setup@1";
pub const PROFILE: &str = "rintawa.narrator.profile@1";
pub const WRITE: &str = "rintawa.narrator.write@1";
pub type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asset {
    pub digest: String,
    pub size: String,
    pub media_type: String,
}
impl Asset {
    pub fn validate_reference(&self) -> Result<()> {
        if self.media_type.len() > 128
            || self.media_type.split('/').count() != 2
            || !self
                .media_type
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"/+-._".contains(&c))
        {
            return Err("invalid-asset");
        }
        self.validate(&self.media_type, 512 * 1024 * 1024)
    }
    pub fn validate(&self, kind: &str, max: u64) -> Result<()> {
        let size = self.size.parse::<u64>().map_err(|_| "invalid-asset")?;
        if size == 0
            || size > max
            || size.to_string() != self.size
            || self.media_type != kind
            || !self.digest.strip_prefix("sha256:").is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            })
        {
            return Err("invalid-asset");
        }
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Character {
    pub revision: String,
    pub name: String,
    pub description: Option<Asset>,
    pub personality: Option<Asset>,
    pub portrait: Option<Asset>,
}
impl Character {
    pub fn validate(&self) -> Result<()> {
        if self.revision != "0" || self.name.trim().is_empty() || self.name.len() > 512 {
            return Err("invalid-character");
        }
        for a in [&self.description, &self.personality].into_iter().flatten() {
            a.validate("text/plain", 4 * 1024 * 1024)?;
        }
        if let Some(a) = &self.portrait {
            a.validate("image/png", 512 * 1024 * 1024)?;
        }
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Narrator {
    pub name: String,
    pub description: Option<Asset>,
    pub personality: Option<Asset>,
    pub portrait: Option<Asset>,
    pub prompt_name: Option<String>,
    pub instructions: Option<Asset>,
    pub post_history_instructions: Option<Asset>,
    pub dialogue_examples: Option<Asset>,
}
impl Narrator {
    pub fn character(&self) -> Character {
        Character {
            revision: "0".into(),
            name: self.name.clone(),
            description: self.description.clone(),
            personality: self.personality.clone(),
            portrait: self.portrait.clone(),
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Opening {
    pub id: String,
    pub text: Option<Asset>,
    pub group_only: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Story {
    pub narrator: Narrator,
    pub scenario: Option<Asset>,
    pub openings: Vec<Opening>,
    pub lore: Vec<Value>,
    pub source: Value,
    pub report: Value,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    #[serde(default)]
    pub narration: Narration,
    pub title: String,
    pub story: Story,
    pub player: Character,
    pub opening_id: Option<String>,
    pub scene_description: String,
    pub accepted_limitations: bool,
    #[serde(default)]
    pub analysis: Option<crate::analysis::Review>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Narration {
    #[default]
    Classic,
    Group,
}
impl Draft {
    /// Core scans property JSON for refs, not bytes inside opaque JSON assets.
    pub fn references(&self) -> Result<Vec<Asset>> {
        fn walk(
            value: &Value,
            refs: &mut std::collections::BTreeMap<(String, String, String), Asset>,
        ) -> Result<()> {
            match value {
                Value::Object(fields)
                    if fields.len() == 3
                        && fields.contains_key("digest")
                        && fields.contains_key("mediaType")
                        && fields.contains_key("size") =>
                {
                    let asset: Asset =
                        serde_json::from_value(value.clone()).map_err(|_| "invalid-asset")?;
                    asset.validate_reference()?;
                    refs.insert(
                        (
                            asset.digest.clone(),
                            asset.size.clone(),
                            asset.media_type.clone(),
                        ),
                        asset,
                    );
                    if refs.len() > 4096 {
                        return Err("too-many-assets");
                    }
                }
                Value::Object(fields) => {
                    for value in fields.values() {
                        walk(value, refs)?
                    }
                }
                Value::Array(values) => {
                    for value in values {
                        walk(value, refs)?
                    }
                }
                _ => {}
            }
            Ok(())
        }
        let mut refs = std::collections::BTreeMap::new();
        walk(
            &serde_json::to_value(self).map_err(|_| "invalid-draft")?,
            &mut refs,
        )?;
        Ok(refs.into_values().collect())
    }
    pub fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty()
            || self.title.len() > 256
            || self.scene_description.len() > 8192
            || self.story.lore.len() > 1024
            || self.story.openings.len() > 1024
        {
            return Err("invalid-draft");
        }
        if let Some(review) = &self.analysis {
            review.validate(self)?;
        }
        self.player.validate()?;
        self.story.narrator.character().validate()?;
        validate_source(&self.story.source, true)?;
        let report = self.story.report.as_object().ok_or("invalid-draft")?;
        let unsupported = report
            .get("unsupported")
            .and_then(Value::as_array)
            .ok_or("invalid-draft")?;
        if unsupported.len() > 1024
            || unsupported
                .iter()
                .any(|v| v.as_str().is_none_or(|s| s.is_empty() || s.len() > 512))
        {
            return Err("invalid-draft");
        }
        if report
            .get("requiresReview")
            .is_some_and(|v| !v.is_boolean())
        {
            return Err("invalid-draft");
        }
        if self
            .story
            .narrator
            .prompt_name
            .as_ref()
            .is_some_and(|s| s.len() > 512)
        {
            return Err("invalid-draft");
        }
        for a in [
            &self.story.scenario,
            &self.story.narrator.instructions,
            &self.story.narrator.post_history_instructions,
            &self.story.narrator.dialogue_examples,
        ]
        .into_iter()
        .flatten()
        {
            a.validate("text/plain", 4 * 1024 * 1024)?;
        }
        let mut ids = std::collections::BTreeSet::new();
        for o in &self.story.openings {
            if o.id.is_empty() || o.id.len() > 128 || !ids.insert(&o.id) {
                return Err("invalid-opening");
            }
            if let Some(a) = &o.text {
                a.validate("text/plain", 4 * 1024 * 1024)?;
            }
        }
        if self.opening_id.as_ref().is_some_and(|id| {
            !self
                .story
                .openings
                .iter()
                .any(|o| &o.id == id && o.text.is_some() && !o.group_only)
        }) {
            return Err("invalid-opening");
        }
        if (!unsupported.is_empty() || report.get("requiresReview") == Some(&Value::Bool(true)))
            && !self.accepted_limitations
        {
            return Err("unsupported-semantics");
        }
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub revision: String,
    pub prompt_name: Option<String>,
    pub instructions: Option<Asset>,
    pub post_history_instructions: Option<Asset>,
    pub dialogue_examples: Option<Asset>,
    pub openings_ref: Option<Asset>,
    pub source: Value,
}
impl Profile {
    pub fn validate(&self) -> Result<()> {
        revision(&self.revision)?;
        if self.prompt_name.as_ref().is_some_and(|s| s.len() > 512) {
            return Err("invalid-profile");
        }
        for a in [
            &self.instructions,
            &self.post_history_instructions,
            &self.dialogue_examples,
        ]
        .into_iter()
        .flatten()
        {
            a.validate("text/plain", 4 * 1024 * 1024)?;
        }
        if let Some(a) = &self.openings_ref {
            a.validate("application/json", 4 * 1024 * 1024)?;
        }
        validate_source(&self.source, true)
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct World {
    pub revision: String,
    pub narrator_id: Uuid,
    pub player_id: Uuid,
    pub initial_context_id: Uuid,
    pub scenario: Option<Asset>,
}
impl World {
    pub fn validate(&self) -> Result<()> {
        revision(&self.revision)?;
        if [self.narrator_id, self.player_id, self.initial_context_id]
            .iter()
            .any(Uuid::is_nil)
            || self.narrator_id == self.player_id
            || self.narrator_id == self.initial_context_id
            || self.player_id == self.initial_context_id
        {
            return Err("invalid-world");
        }
        if let Some(a) = &self.scenario {
            a.validate("text/plain", 4 * 1024 * 1024)?;
        }
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reserved {
    pub narrator: Uuid,
    pub player: Uuid,
    pub context: Uuid,
    pub message: Uuid,
    pub entry: Uuid,
    pub lore: Vec<Uuid>,
    pub entities: Vec<Uuid>,
}
impl Reserved {
    pub fn validate(&self) -> Result<()> {
        if self.lore.len() > 1024 || self.entities.len() > 12 {
            return Err("invalid-setup");
        }
        let mut ids = std::collections::BTreeSet::new();
        for id in [
            self.narrator,
            self.player,
            self.context,
            self.message,
            self.entry,
        ]
        .into_iter()
        .chain(self.lore.iter().chain(&self.entities).copied())
        {
            if id.is_nil() || !ids.insert(id) {
                return Err("invalid-setup");
            }
        }
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Setup {
    pub revision: String,
    pub phase: String,
    pub setup_id: Uuid,
    pub draft_ref: Option<Asset>,
    pub frozen_snapshot_ref: Option<Asset>,
    pub reserved_ids: Option<Reserved>,
    pub receipts: Vec<String>,
    pub assets: Vec<Asset>,
}
impl Setup {
    pub fn validate(&self) -> Result<()> {
        revision(&self.revision)?;
        if self.assets.len() > 4096 {
            return Err("too-many-assets");
        }
        for asset in &self.assets {
            asset.validate_reference()?;
        }
        if !matches!(self.phase.as_str(), "draft" | "finalizing" | "ready")
            || self.receipts.len() > 1032
            || self.receipts.iter().any(|s| s.is_empty() || s.len() > 128)
            || self.setup_id.is_nil()
        {
            return Err("invalid-setup");
        }
        if let Some(a) = &self.draft_ref {
            a.validate("application/json", 4 * 1024 * 1024)?;
        }
        if let Some(a) = &self.frozen_snapshot_ref {
            a.validate("application/json", 4 * 1024 * 1024)?;
        }
        if self.phase == "draft" {
            if self.frozen_snapshot_ref.is_some()
                || self.reserved_ids.is_some()
                || !self.receipts.is_empty()
            {
                return Err("invalid-setup");
            }
        } else {
            let Some(frozen) = &self.frozen_snapshot_ref else {
                return Err("invalid-setup");
            };
            if self.draft_ref.as_ref() != Some(frozen) {
                return Err("invalid-setup");
            }
            self.reserved_ids
                .as_ref()
                .ok_or("invalid-setup")?
                .validate()?;
        }
        Ok(())
    }
}
fn validate_source(source: &Value, require_original: bool) -> Result<()> {
    if source.is_null() {
        return Ok(());
    }
    let object = source.as_object().ok_or("invalid-source")?;
    let format = object
        .get("format")
        .and_then(Value::as_str)
        .ok_or("invalid-source")?;
    let version = object
        .get("version")
        .and_then(Value::as_str)
        .ok_or("invalid-source")?;
    if format.is_empty()
        || format.len() > 128
        || !format.bytes().all(|b| b.is_ascii_graphic())
        || version.is_empty()
        || version.len() > 128
        || !version.bytes().all(|b| b.is_ascii_graphic())
        || serde_json::to_vec(source)
            .map_err(|_| "invalid-source")?
            .len()
            > 32 * 1024
    {
        return Err("invalid-source");
    }
    let original = object.get("original").ok_or("invalid-source")?;
    if original.is_null() && !require_original {
        return Ok(());
    }
    let a: Asset = serde_json::from_value(original.clone()).map_err(|_| "invalid-source")?;
    let Some((kind, subtype)) = a.media_type.split_once('/') else {
        return Err("invalid-source");
    };
    if kind.is_empty()
        || subtype.is_empty()
        || a.media_type.len() > 128
        || !a
            .media_type
            .bytes()
            .all(|b| b.is_ascii_graphic() && b != b'\\')
    {
        return Err("invalid-source");
    }
    a.validate(&a.media_type, 32 * 1024 * 1024)
}
pub fn revision(s: &str) -> Result<u64> {
    s.parse::<u64>()
        .ok()
        .filter(|n| n.to_string() == s)
        .ok_or("invalid-revision")
}
pub fn set(id: Uuid, key: &str, data: impl Serialize) -> Value {
    let (name, version) = key.rsplit_once('@').unwrap();
    json!({"operation":"set-property","item":id,"key":{"id":name,"version":version.parse::<u32>().unwrap()},"data":data})
}
pub fn setup_changes(old: &Setup, new: &Setup) -> Result<Value> {
    old.validate()?;
    new.validate()?;
    if revision(&new.revision)?
        != revision(&old.revision)?
            .checked_add(1)
            .ok_or("revision-exhausted")?
        || old.setup_id != new.setup_id
    {
        return Err("stale-context");
    }
    if old.phase == "ready" {
        return Err("setup-closed");
    }
    match (old.phase.as_str(), new.phase.as_str()) {
        ("draft", "draft") => {}
        ("draft", "finalizing") => {
            if old.draft_ref.is_none()
                || old.draft_ref != new.draft_ref
                || old.draft_ref != new.frozen_snapshot_ref
                || old.assets != new.assets
                || !new.receipts.is_empty()
            {
                return Err("conflicting-initialization");
            }
        }
        ("finalizing", "finalizing" | "ready") => {
            if old.draft_ref != new.draft_ref
                || old.frozen_snapshot_ref != new.frozen_snapshot_ref
                || old.reserved_ids != new.reserved_ids
                || old.assets != new.assets
                || !new.receipts.starts_with(&old.receipts)
            {
                return Err("conflicting-initialization");
            }
        }
        _ => return Err("conflicting-initialization"),
    }
    Ok(json!({"changes":[set(Uuid::parse_str(ROOT).unwrap(),SETUP,new)]}))
}
pub fn schemas() -> Vec<(&'static str, Value)> {
    let id = json!({"type":"string","format":"uuid"});
    let rev = json!({"type":"string","pattern":"^(0|[1-9][0-9]*)$","maxLength":20});
    let asset = |media: &str| json!({"type":"object","properties":{"digest":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"},"size":{"type":"string","pattern":"^[1-9][0-9]*$"},"mediaType":{"const":media}},"required":["digest","size","mediaType"],"additionalProperties":false});
    let text = asset("text/plain");
    let json_asset = asset("application/json");
    let nullable = |schema: Value| json!({"anyOf":[schema,{"type":"null"}]});
    let reserved = json!({"type":"object","properties":{"narrator":id,"player":id,"context":id,"message":id,"entry":id,"entities":{"type":"array","maxItems":12,"items":id},"lore":{"type":"array","maxItems":1024,"items":id}},"required":["narrator","player","context","message","entry","lore","entities"],"additionalProperties":false});
    let profile = json!({"type":"object","properties":{"revision":rev,"promptName":{"type":["string","null"],"maxLength":512},"instructions":nullable(text.clone()),"postHistoryInstructions":nullable(text.clone()),"dialogueExamples":nullable(text.clone()),"openingsRef":nullable(json_asset.clone()),"source":{"anyOf":[{"type":"null"},{"type":"object","required":["format","version","original"]}]}},"required":["revision","promptName","instructions","postHistoryInstructions","dialogueExamples","openingsRef","source"],"additionalProperties":false});
    let world = json!({"type":"object","properties":{"revision":rev,"narratorId":id,"playerId":id,"initialContextId":id,"scenario":nullable(text)},"required":["revision","narratorId","playerId","initialContextId","scenario"],"additionalProperties":false});
    let setup = json!({"type":"object","properties":{"revision":rev,"phase":{"type":"string","enum":["draft","finalizing","ready"]},"setupId":id,"draftRef":nullable(json_asset.clone()),"frozenSnapshotRef":nullable(json_asset),"reservedIds":nullable(reserved),"receipts":{"type":"array","maxItems":1032,"items":{"type":"string","minLength":1,"maxLength":128}}},"required":["revision","phase","setupId","draftRef","frozenSnapshotRef","reservedIds","receipts"],"additionalProperties":false});
    let mut setup = setup;
    setup["properties"]["assets"] = json!({"type":"array","maxItems":4096,"items":{"type":"object","properties":{"digest":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"},"size":{"type":"string","pattern":"^[1-9][0-9]*$"},"mediaType":{"type":"string","maxLength":128}},"required":["digest","size","mediaType"],"additionalProperties":false}});
    setup["required"]
        .as_array_mut()
        .unwrap()
        .push(json!("assets"));
    // The Host persists the exact property definitions in every started World.
    // Keep world@1 unchanged when adding a new setting.
    vec![
        (WORLD, world),
        (SETUP, setup),
        (PROFILE, profile),
        (MODE, json!({"type":"string","enum":["classic","group"]})),
    ]
}

pub fn write_schema() -> Value {
    let id = json!({"type":"string","format":"uuid"});
    let rev = json!({"type":"string","pattern":"^(0|[1-9][0-9]*)$","maxLength":20});
    let properties: std::collections::BTreeMap<_, _> = schemas().into_iter().collect();
    let (world, setup, profile, mode) = (
        &properties[WORLD],
        &properties[SETUP],
        &properties[PROFILE],
        &properties[MODE],
    );
    let asset = json!({"type":"object","properties":{"digest":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"},"size":{"type":"string","pattern":"^[1-9][0-9]*$"},"mediaType":{"const":"text/plain"}},"required":["digest","size","mediaType"],"additionalProperties":false});
    json!({"oneOf":[
        {"type":"object","properties":{"action":{"const":"setup"},"expectedRevision":rev,"setup":setup},"required":["action","expectedRevision","setup"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"ensure-native"},"narratorId":id,"profile":profile,"world":world,"narration":mode},"required":["action","narratorId","profile","world","narration"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"configure"},"narratorId":id,"expectedRevision":rev,"profile":profile,"narration":mode,"expectedWorldRevision":rev,"scenario":{"anyOf":[asset,{"type":"null"}]}},"required":["action","narratorId","expectedRevision","profile","expectedWorldRevision","scenario"],"additionalProperties":false}
    ]})
}

#[cfg(test)]
mod tests {
    #[test]
    fn narration_preserves_the_existing_world_vocabulary() {
        let props: std::collections::BTreeMap<_, _> = schemas().into_iter().collect();
        assert_eq!(props[WORLD]["properties"].as_object().unwrap().len(), 5);
        assert!(props[WORLD]["properties"].get("narration").is_none());
        assert_eq!(props[MODE]["enum"], json!(["classic", "group"]));
        assert_eq!(Narration::default(), Narration::Classic);
    }

    use super::*;
    fn setup() -> Setup {
        Setup {
            revision: "0".into(),
            phase: "draft".into(),
            setup_id: Uuid::from_u128(1),
            draft_ref: None,
            frozen_snapshot_ref: None,
            reserved_ids: None,
            receipts: vec![],
            assets: vec![],
        }
    }
    #[test]
    fn draft_dependencies_include_nested_openings_and_lore_without_duplicates() {
        let text = Asset {
            digest: format!("sha256:{}", "1".repeat(64)),
            size: "4".into(),
            media_type: "text/plain".into(),
        };
        let opening = Asset {
            digest: format!("sha256:{}", "2".repeat(64)),
            size: "5".into(),
            media_type: "text/plain".into(),
        };
        let lore = Asset {
            digest: format!("sha256:{}", "3".repeat(64)),
            size: "6".into(),
            media_type: "text/plain".into(),
        };
        let draft:Draft=serde_json::from_value(json!({"title":"Story","story":{"narrator":{"name":"Guide","description":text,"personality":null,"portrait":null,"promptName":null,"instructions":text,"postHistoryInstructions":null,"dialogueExamples":null},"scenario":text,"openings":[{"id":"primary","text":opening,"groupOnly":false}],"lore":[{"content":lore}],"source":null,"report":{"unsupported":[]}},"player":{"revision":"0","name":"Player","description":null,"personality":null,"portrait":null},"openingId":"primary","sceneDescription":"","acceptedLimitations":false})).unwrap();
        assert_eq!(draft.references().unwrap(), vec![text, opening, lore]);
    }
    #[test]
    fn ready_cannot_reopen_import() {
        let mut old = setup();
        old.phase = "ready".into();
        old.frozen_snapshot_ref = Some(Asset {
            digest: format!("sha256:{}", "0".repeat(64)),
            size: "1".into(),
            media_type: "application/json".into(),
        });
        old.draft_ref = old.frozen_snapshot_ref.clone();
        old.reserved_ids = Some(Reserved {
            narrator: Uuid::from_u128(2),
            player: Uuid::from_u128(3),
            context: Uuid::from_u128(4),
            message: Uuid::from_u128(5),
            entry: Uuid::from_u128(6),
            entities: vec![],
            lore: vec![],
        });
        let mut new = old.clone();
        new.revision = "1".into();
        assert_eq!(setup_changes(&old, &new), Err("setup-closed"));
    }
    #[test]
    fn canonical_assets_and_revision_are_required() {
        assert!(revision("00").is_err());
        let a = Asset {
            digest: format!("sha256:{}", "f".repeat(64)),
            size: "01".into(),
            media_type: "text/plain".into(),
        };
        assert!(a.validate("text/plain", 100).is_err());
    }
    #[test]
    fn finalization_freezes_exact_draft_and_distinct_ids() {
        let mut old = setup();
        let reference = Asset {
            digest: format!("sha256:{}", "a".repeat(64)),
            size: "123".into(),
            media_type: "application/json".into(),
        };
        old.draft_ref = Some(reference.clone());
        let mut next = old.clone();
        next.revision = "1".into();
        next.phase = "finalizing".into();
        next.frozen_snapshot_ref = Some(reference.clone());
        next.reserved_ids = Some(Reserved {
            narrator: Uuid::from_u128(2),
            player: Uuid::from_u128(3),
            context: Uuid::from_u128(4),
            message: Uuid::from_u128(5),
            entry: Uuid::from_u128(6),
            entities: vec![],
            lore: vec![Uuid::from_u128(7)],
        });
        assert!(setup_changes(&old, &next).is_ok());
        let mut changed = next.clone();
        changed.frozen_snapshot_ref = Some(Asset {
            size: "124".into(),
            ..reference
        });
        assert!(setup_changes(&old, &changed).is_err());
        let mut duplicate = next.clone();
        duplicate.reserved_ids.as_mut().unwrap().lore[0] = Uuid::from_u128(3);
        assert_eq!(duplicate.validate(), Err("invalid-setup"));
        let mut reopened = next.clone();
        reopened.phase = "draft".into();
        reopened.revision = "2".into();
        assert!(setup_changes(&next, &reopened).is_err());
    }
    #[test]
    fn profile_and_world_reject_malformed_native_references() {
        let mut p = Profile {
            revision: "0".into(),
            prompt_name: None,
            instructions: None,
            post_history_instructions: None,
            dialogue_examples: None,
            openings_ref: None,
            source: Value::Null,
        };
        assert!(p.validate().is_ok());
        p.source = json!({"format":"chara_card_v3","version":"3.0","original":null});
        assert_eq!(p.validate(), Err("invalid-source"));
        p.source = json!({"format":"another-story-source","version":"1.0","original":{"digest":format!("sha256:{}","c".repeat(64)),"size":"1024","mediaType":"application/vnd.story+json"}});
        assert!(p.validate().is_ok());
        p.source = Value::Null;
        p.instructions = Some(Asset {
            digest: format!("sha256:{}", "b".repeat(64)),
            size: "0".into(),
            media_type: "text/plain".into(),
        });
        assert_eq!(p.validate(), Err("invalid-asset"));
        let w = World {
            revision: "0".into(),
            narrator_id: Uuid::from_u128(2),
            player_id: Uuid::from_u128(2),
            initial_context_id: Uuid::from_u128(3),
            scenario: None,
        };
        assert_eq!(w.validate(), Err("invalid-world"));
    }
}
