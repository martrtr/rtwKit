//! Native Character profile shared by players, narrators and scene actors.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const PROFILE: &str = "rintawa.character.profile@1";
pub const WRITE: &str = "rintawa.character.write-profile@1";
pub const MAX_TEXT: u64 = 4 * 1024 * 1024;
pub const MAX_PORTRAIT: u64 = 512 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asset {
    pub digest: String,
    pub size: String,
    pub media_type: String,
}
impl Asset {
    pub fn valid(&self, media_type: &str) -> bool {
        let Some(digest) = self.digest.strip_prefix("sha256:") else {
            return false;
        };
        let Ok(size) = self.size.parse::<u64>() else {
            return false;
        };
        digest.len() == 64
            && digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            && size > 0
            && size.to_string() == self.size
            && self.media_type == media_type
            && size
                <= if media_type == "image/png" {
                    MAX_PORTRAIT
                } else {
                    MAX_TEXT
                }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub revision: String,
    pub name: String,
    pub description: Option<Asset>,
    pub personality: Option<Asset>,
    pub portrait: Option<Asset>,
}
impl Profile {
    pub fn valid(&self) -> bool {
        revision(&self.revision).is_some()
            && !self.name.trim().is_empty()
            && self.name.len() <= 512
            && self
                .description
                .as_ref()
                .is_none_or(|a| a.valid("text/plain"))
            && self
                .personality
                .as_ref()
                .is_none_or(|a| a.valid("text/plain"))
            && self.portrait.as_ref().is_none_or(|a| a.valid("image/png"))
    }
}
pub fn revision(s: &str) -> Option<u64> {
    s.parse::<u64>().ok().filter(|n| n.to_string() == s)
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Write {
    Ensure {
        item_id: Uuid,
        profile: Profile,
    },
    Update {
        item_id: Uuid,
        expected_revision: String,
        profile: Profile,
    },
    Delete {
        item_id: Uuid,
        expected_revision: String,
    },
}
impl Write {
    pub fn item_id(&self) -> Uuid {
        match self {
            Self::Ensure { item_id, .. }
            | Self::Update { item_id, .. }
            | Self::Delete { item_id, .. } => *item_id,
        }
    }
}
fn set(id: Uuid, profile: &Profile) -> Value {
    json!({"operation":"set-property","item":id,"key":{"id":"rintawa.character.profile","version":1},"data":profile})
}
pub fn changes(
    input: &Write,
    item_exists: bool,
    current: Option<&Profile>,
) -> Result<Value, &'static str> {
    match input {
        Write::Ensure { item_id, profile } => {
            if !profile.valid() || profile.revision != "0" {
                return Err("invalid-profile");
            }
            if let Some(current) = current {
                if current == profile {
                    return Ok(json!({"changes":[]}));
                }
                return Err("conflicting-initialization");
            }
            let mut changes = vec![];
            if !item_exists {
                changes.push(json!({"operation":"create-object","id":item_id}));
            }
            changes.push(set(*item_id, profile));
            Ok(json!({"changes":changes}))
        }
        Write::Update {
            item_id,
            expected_revision,
            profile,
        } => {
            let current = current.ok_or("not-found")?;
            let next = revision(expected_revision)
                .and_then(|n| n.checked_add(1))
                .ok_or("invalid-revision")?;
            if current.revision != *expected_revision {
                return Err("stale-context");
            }
            if !profile.valid() || profile.revision != next.to_string() {
                return Err("invalid-profile");
            }
            Ok(json!({"changes":[set(*item_id,profile)]}))
        }
        Write::Delete {
            item_id,
            expected_revision,
        } => {
            let current = current.ok_or("not-found")?;
            revision(expected_revision).ok_or("invalid-revision")?;
            if current.revision != *expected_revision {
                return Err("stale-context");
            }
            Ok(
                json!({"changes":[{"operation":"remove-property","item":item_id,"key":{"id":"rintawa.character.profile","version":1}}]}),
            )
        }
    }
}
fn asset_schema(media_type: &str) -> Value {
    json!({"type":"object","properties":{"digest":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"},"size":{"type":"string","pattern":"^[1-9][0-9]*$"},"mediaType":{"const":media_type}},"required":["digest","size","mediaType"],"additionalProperties":false})
}
pub fn profile_schema() -> Value {
    let text = asset_schema("text/plain");
    let image = asset_schema("image/png");
    json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$"},"name":{"type":"string","minLength":1,"maxLength":512},"description":{"anyOf":[text.clone(),{"type":"null"}]},"personality":{"anyOf":[text,{"type":"null"}]},"portrait":{"anyOf":[image,{"type":"null"}]}},"required":["revision","name","description","personality","portrait"],"additionalProperties":false})
}
pub fn write_schema() -> Value {
    let id = json!({"type":"string","format":"uuid"});
    let profile = profile_schema();
    json!({"oneOf":[
        {"type":"object","properties":{"action":{"const":"ensure"},"itemId":id,"profile":profile},"required":["action","itemId","profile"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"update"},"itemId":id,"expectedRevision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$"},"profile":profile_schema()},"required":["action","itemId","expectedRevision","profile"],"additionalProperties":false},
        {"type":"object","properties":{"action":{"const":"delete"},"itemId":id,"expectedRevision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$"}},"required":["action","itemId","expectedRevision"],"additionalProperties":false}
    ]})
}
#[cfg(test)]
mod tests {
    use super::*;
    fn profile() -> Profile {
        Profile {
            revision: "0".into(),
            name: "Narrator".into(),
            description: None,
            personality: None,
            portrait: None,
        }
    }
    #[test]
    fn ensure_is_exact_and_reuses_preexisting_item() {
        let id = Uuid::from_u128(1);
        let p = profile();
        assert_eq!(
            changes(
                &Write::Ensure {
                    item_id: id,
                    profile: p.clone()
                },
                false,
                None
            )
            .unwrap()["changes"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            changes(
                &Write::Ensure {
                    item_id: id,
                    profile: p.clone()
                },
                true,
                None
            )
            .unwrap()["changes"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            changes(
                &Write::Ensure {
                    item_id: id,
                    profile: p.clone()
                },
                true,
                Some(&p)
            )
            .unwrap()["changes"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        let mut other = p.clone();
        other.name = "Other".into();
        assert_eq!(
            changes(
                &Write::Ensure {
                    item_id: id,
                    profile: other
                },
                true,
                Some(&p)
            ),
            Err("conflicting-initialization")
        );
    }
    #[test]
    fn delete_is_revision_guarded_and_removes_only_owned_profile() {
        let id = Uuid::from_u128(1);
        let p = profile();
        let input = Write::Delete {
            item_id: id,
            expected_revision: "0".into(),
        };
        assert_eq!(
            changes(&input, true, Some(&p)).unwrap(),
            json!({"changes":[{"operation":"remove-property","item":id,"key":{"id":"rintawa.character.profile","version":1}}]})
        );
        assert_eq!(changes(&input, true, None), Err("not-found"));
        let mut newer = p;
        newer.revision = "1".into();
        assert_eq!(changes(&input, true, Some(&newer)), Err("stale-context"));
    }
    #[test]
    fn profile_rejects_bad_assets_and_revision() {
        let mut p = profile();
        p.description = Some(Asset {
            digest: format!("sha256:{}", "a".repeat(64)),
            size: "4194305".into(),
            media_type: "text/plain".into(),
        });
        assert!(!p.valid());
        p.description = None;
        p.revision = "00".into();
        assert!(!p.valid());
    }
}
