//! Chat owns conversations, immutable message bodies, and occurrence relations.
//! Scenes and Character own the cast; Chat only records who authored each message.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const CONVERSATION: &str = "rintawa.chat.conversation@2";
pub const MESSAGE: &str = "rintawa.chat.message@2";
pub const ENTRY: &str = "rintawa.chat.entry@1";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Create {
    pub conversation_id: Uuid,
    pub title: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Append {
    pub conversation_id: Uuid,
    pub message_id: Uuid,
    pub entry_id: Uuid,
    pub text: String,
    pub attachments: Vec<Attachment>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Conversation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash: Option<Trash>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<crate::history::Version>,
    pub title: String,
    pub last_entry_id: Option<Uuid>,
    #[serde(deserialize_with = "deserialize_revision")]
    pub revision: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Message {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub interrupted: bool,
    #[serde(deserialize_with = "deserialize_revision")]
    pub revision: String,
    pub role: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
}
/// The encoded text leaves room for message metadata in one source page.
pub const MAX_MESSAGE_TEXT_BYTES: usize = 44 * 1024;
pub const MAX_ASSET_BYTES: u64 = 512 * 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssetRef {
    pub digest: String,
    pub size: String,
    pub media_type: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attachment {
    pub id: Uuid,
    pub name: String,
    pub reference: AssetRef,
}
pub fn attachments_schema() -> Value {
    json!({"type":"array","maxItems":16,"items":{"type":"object","properties":{"id":{"type":"string","format":"uuid"},"name":{"type":"string","minLength":1,"maxLength":255},"reference":{"type":"object","properties":{"digest":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"},"size":{"type":"string","pattern":"^[1-9][0-9]{0,9}$"},"mediaType":{"type":"string","minLength":3,"maxLength":127}},"required":["digest","size","mediaType"],"additionalProperties":false}},"required":["id","name","reference"],"additionalProperties":false}})
}
impl Message {
    pub fn validate(&self) -> Result<(), &'static str> {
        let mut ids = std::collections::HashSet::new();
        if (self.text.trim().is_empty() && self.attachments.is_empty())
            || self.text.len() > MAX_MESSAGE_TEXT_BYTES
            || (self.text.len() > 16 * 1024
                && serde_json::to_vec(&self.text)
                    .map_or(true, |s| s.len() > MAX_MESSAGE_TEXT_BYTES))
            || self.attachments.len() > 16
            || self.attachments.iter().any(|a| {
                let r = &a.reference;
                a.id.is_nil()
                    || !ids.insert(a.id)
                    || a.name.trim().is_empty()
                    || a.name.len() > 255
                    || a.name.chars().any(char::is_control)
                    || r.digest.strip_prefix("sha256:").is_none_or(|v| {
                        v.len() != 64
                            || !v
                                .bytes()
                                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                    })
                    || r.size
                        .parse::<u64>()
                        .ok()
                        .is_none_or(|n| n == 0 || n > MAX_ASSET_BYTES || n.to_string() != r.size)
                    || r.media_type.len() > 127
                    || r.media_type.split_once('/').is_none_or(|(a, b)| {
                        a.is_empty()
                            || b.is_empty()
                            || !a.bytes().chain(b.bytes()).all(|c| {
                                c.is_ascii_lowercase()
                                    || c.is_ascii_digit()
                                    || b"!#$%&'*+-.^_`|~".contains(&c)
                            })
                    })
            })
        {
            return Err("invalid-message");
        }
        Ok(())
    }
}
pub fn revision(value: &str) -> Result<u64, &'static str> {
    let counter = value.parse::<u64>().map_err(|_| "invalid-revision")?;
    if counter.to_string() != value {
        return Err("invalid-revision");
    }
    Ok(counter)
}
pub fn deserialize_revision<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    revision(&value).map_err(serde::de::Error::custom)?;
    Ok(value)
}
fn key(id: &str, version: u32) -> Value {
    json!({"id":id,"version":version})
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Trash {
    pub trashed: bool,
    #[serde(deserialize_with = "deserialize_revision")]
    pub revision: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetTrash {
    pub conversation_id: Uuid,
    pub trashed: bool,
    #[serde(deserialize_with = "deserialize_revision")]
    pub expected_trash_revision: String,
}

pub fn trash_changes(input: SetTrash, mut root: Conversation) -> Result<Value, &'static str> {
    if root.version.is_some() {
        return Err("not-conversation-root");
    }
    let current = root.trash.as_ref();
    let rev = current.map_or("0", |v| &v.revision);
    if rev != input.expected_trash_revision || current.is_some_and(|v| v.trashed) == input.trashed {
        return Err("stale-context");
    }
    root.trash = Some(Trash {
        trashed: input.trashed,
        revision: revision(rev)?
            .checked_add(1)
            .ok_or("revision-exhausted")?
            .to_string(),
    });
    Ok(
        json!({"changes":[{"operation":"set-property","item":input.conversation_id,
        "key":key("rintawa.chat.conversation",2),"data":root}]}),
    )
}

pub fn message_context(
    conversation_id: Uuid,
    message_id: Uuid,
    expected_revision: &str,
    conversation: &Conversation,
    message: &Message,
    membership: Option<(Uuid, Uuid, bool)>,
) -> Result<Value, &'static str> {
    revision(expected_revision)?;
    revision(&conversation.revision)?;
    revision(&message.revision)?;
    if membership != Some((conversation_id, message_id, true)) {
        return Err("not-found");
    }
    if message.revision != expected_revision {
        return Err("stale-context");
    }
    if !matches!(message.role.as_str(), "user" | "assistant") || message.validate().is_err() {
        return Err("invalid-stored-data");
    }
    Ok(
        json!({"conversationId":conversation_id,"messageId":message_id,"revision":message.revision,"conversationRevision":conversation.revision,"role":message.role,"text":message.text,"attachments":message.attachments}),
    )
}
pub fn create_changes(
    input: &Create,
    item_exists: bool,
    conversation: Option<&Conversation>,
) -> Result<Option<Value>, &'static str> {
    if input.title.trim().is_empty() || input.title.len() > 256 {
        return Err("invalid-title");
    }
    if let Some(existing) = conversation {
        if existing.title == input.title && revision(&existing.revision).is_ok() {
            return Ok(None);
        }
        return Err("conflicting-initialization");
    }
    let data = Conversation {
        trash: None,
        version: None,
        title: input.title.clone(),
        last_entry_id: None,
        revision: "0".into(),
    };
    let mut changes = Vec::new();
    if !item_exists {
        changes.push(json!({"operation":"create-object","id":input.conversation_id}));
    }
    changes.push(json!({"operation":"set-property","item":input.conversation_id,"key":key("rintawa.chat.conversation",2),"data":data}));
    Ok(Some(json!({"changes":changes})))
}
pub fn append_changes(
    input: &Append,
    conversation: &Conversation,
    message_exists: bool,
    entry_exists: bool,
) -> Result<Value, &'static str> {
    let message = Message {
        interrupted: false,
        revision: "1".into(),
        role: "user".into(),
        text: input.text.clone(),
        attachments: input.attachments.clone(),
    };
    message.validate()?;
    if serde_json::to_vec(&message)
        .map_err(|_| "invalid-message")?
        .len()
        > 48 * 1024
    {
        return Err("invalid-message");
    }
    if input.conversation_id == input.message_id
        || input.conversation_id == input.entry_id
        || input.message_id == input.entry_id
        || message_exists
        || entry_exists
    {
        return Err("item-exists");
    }
    if conversation
        .last_entry_id
        .is_some_and(|last| input.entry_id <= last)
    {
        return Err("stale-entry-id");
    }
    let mut updated = conversation.clone();
    if let Some(version) = &mut updated.version
        && conversation.revision == "1"
        && matches!(
            version.action,
            crate::history::Action::Regenerate | crate::history::Action::Resume
        )
    {
        version.alternative = Some(input.message_id);
    }
    updated.last_entry_id = Some(input.entry_id);
    updated.revision = revision(&conversation.revision)?
        .checked_add(1)
        .ok_or("revision-exhausted")?
        .to_string();
    Ok(json!({"changes":[
        {"operation":"create-object","id":input.message_id},
        {"operation":"set-property","item":input.message_id,"key":key("rintawa.chat.message",2),"data":message},
        {"operation":"create-relation","id":input.entry_id,"subject":input.conversation_id,"object":input.message_id},
        {"operation":"set-property","item":input.entry_id,"key":key("rintawa.chat.entry",1),"data":{}},
        {"operation":"set-property","item":input.conversation_id,"key":key("rintawa.chat.conversation",2),"data":updated}
    ]}))
}
pub fn property_schemas() -> Vec<(&'static str, u32, Value)> {
    vec![
        (
            "rintawa.chat.conversation",
            2,
            json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$","maxLength":20},"title":{"type":"string","minLength":1,"maxLength":256},
                "trash":{"type":"object","properties":{"trashed":{"type":"boolean"},"revision":{"type":"string","pattern":"^[1-9][0-9]*$","maxLength":20}},"required":["trashed","revision"],"additionalProperties":false},
                "version":{
                "type":"object","properties":{
                "root":{"type":"string","format":"uuid"},"parent":{"type":"string","format":"uuid"},
                "target":{"type":"string","format":"uuid"},"alternative":{"type":["string","null"],"format":"uuid"},
                "action":{"type":"string","enum":["edit","regenerate","resume","delete","truncate"]}},
                "required":["root","parent","target","alternative","action"],"additionalProperties":false},
                "lastEntryId":{"type":["string","null"],"format":"uuid"}},"required":["title","revision","lastEntryId"],"additionalProperties":false}),
        ),
        (
            "rintawa.chat.message",
            2,
            json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$","maxLength":20},"interrupted":{"type":"boolean"},"role":{"type":"string","enum":["user","assistant"]},"text":{"type":"string"},"attachments":attachments_schema()},"required":["revision","role","text","attachments"],"additionalProperties":false}),
        ),
        (
            "rintawa.chat.entry",
            1,
            json!({"type":"object","properties":{},"additionalProperties":false}),
        ),
    ]
}
pub fn command_schemas() -> Vec<(&'static str, u32, Value)> {
    vec![
        (
            "rintawa.chat.set-trash",
            1,
            json!({"type":"object","properties":{"conversationId":{"type":"string","format":"uuid"},"trashed":{"type":"boolean"},"expectedTrashRevision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$","maxLength":20}},"required":["conversationId","trashed","expectedTrashRevision"],"additionalProperties":false}),
        ),
        (
            "rintawa.chat.create",
            2,
            json!({"type":"object","properties":{"conversationId":{"type":"string","format":"uuid"},"title":{"type":"string","minLength":1,"maxLength":256}},"required":["conversationId","title"],"additionalProperties":false}),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trash_checks_competing_changes_without_advancing_the_transcript() {
        let id = Uuid::from_u128(1);
        let root = Conversation {
            trash: None,
            version: None,
            title: "Story".into(),
            revision: "7".into(),
            last_entry_id: Some(Uuid::from_u128(3)),
        };
        let change = |trashed, rev: &str| SetTrash {
            conversation_id: id,
            trashed,
            expected_trash_revision: rev.into(),
        };
        let tx = trash_changes(change(true, "0"), root.clone()).unwrap();
        assert_eq!(tx["changes"].as_array().unwrap().len(), 1);
        assert_eq!(tx["changes"][0]["item"], json!(id));
        let hidden: Conversation =
            serde_json::from_value(tx["changes"][0]["data"].clone()).unwrap();
        assert!(hidden.trash.as_ref().unwrap().trashed);
        assert_eq!(
            trash_changes(change(false, "0"), hidden.clone()),
            Err("stale-context")
        );
        let tx = trash_changes(change(false, "1"), hidden).unwrap();
        let mut restored: Conversation =
            serde_json::from_value(tx["changes"][0]["data"].clone()).unwrap();
        assert_eq!(
            trash_changes(change(true, "0"), restored.clone()),
            Err("stale-context")
        );
        assert_eq!(
            restored.trash.take(),
            Some(Trash {
                trashed: false,
                revision: "2".into()
            })
        );
        assert_eq!(restored, root);
    }

    #[test]
    fn attachment_only_message_is_native_and_validates_size_and_identity() {
        let item = Attachment {
            id: Uuid::from_u128(10),
            name: "art.png".into(),
            reference: AssetRef {
                digest: format!("sha256:{}", "a".repeat(64)),
                size: MAX_ASSET_BYTES.to_string(),
                media_type: "image/png".into(),
            },
        };
        let input = Append {
            conversation_id: Uuid::from_u128(1),
            message_id: Uuid::from_u128(2),
            entry_id: Uuid::from_u128(3),
            text: String::new(),
            attachments: vec![item.clone()],
        };
        let c = Conversation {
            trash: None,
            version: None,
            title: "chat".into(),
            last_entry_id: None,
            revision: "0".into(),
        };
        let changes = append_changes(&input, &c, false, false).unwrap();
        let mut message: Message =
            serde_json::from_value(changes["changes"][1]["data"].clone()).unwrap();
        assert_eq!(message.attachments, vec![item.clone()]);
        assert!(message.text.is_empty());
        message.attachments.push(item);
        assert_eq!(message.validate(), Err("invalid-message"));
        message.attachments.pop();
        message.attachments[0].reference.size = (MAX_ASSET_BYTES + 1).to_string();
        assert_eq!(message.validate(), Err("invalid-message"));
        message.attachments.clear();
        assert_eq!(message.validate(), Err("invalid-message"));
    }
    #[test]
    fn create_can_attach_to_scene_and_repeat_exactly() {
        let id = Uuid::from_u128(1);
        let input = Create {
            conversation_id: id,
            title: "Story".into(),
        };
        let tx = create_changes(&input, true, None).unwrap().unwrap();
        assert_eq!(tx["changes"].as_array().unwrap().len(), 1);
        let existing = Conversation {
            trash: None,
            version: None,
            title: "Story".into(),
            last_entry_id: Some(Uuid::from_u128(2)),
            revision: "1".into(),
        };
        assert_eq!(create_changes(&input, true, Some(&existing)), Ok(None));
        let mut conflict = input.clone();
        conflict.title = "Other".into();
        assert_eq!(
            create_changes(&conflict, true, Some(&existing)),
            Err("conflicting-initialization")
        );
    }
}
