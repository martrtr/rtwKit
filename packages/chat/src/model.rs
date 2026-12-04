//! Chat owns conversations, immutable message bodies, and occurrence relations.
//! Scenes and Character own the cast; Chat only records who authored each message.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const CONVERSATION: &str = "rintawa.chat.conversation@2";
pub const MESSAGE: &str = "rintawa.chat.message@1";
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
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Conversation {
    pub title: String,
    pub last_entry_id: Option<Uuid>,
    #[serde(deserialize_with = "deserialize_revision")]
    pub revision: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Message {
    #[serde(deserialize_with = "deserialize_revision")]
    pub revision: String,
    pub role: String,
    pub text: String,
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
    if !matches!(message.role.as_str(), "user" | "assistant") || message.text.trim().is_empty() {
        return Err("invalid-stored-data");
    }
    Ok(
        json!({"conversationId":conversation_id,"messageId":message_id,"revision":message.revision,"conversationRevision":conversation.revision,"role":message.role,"text":message.text}),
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
        revision: "1".into(),
        role: "user".into(),
        text: input.text.clone(),
    };
    if input.text.trim().is_empty()
        || input.text.len() > 16 * 1024
        || serde_json::to_vec(&message)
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
    updated.last_entry_id = Some(input.entry_id);
    updated.revision = revision(&conversation.revision)?
        .checked_add(1)
        .ok_or("revision-exhausted")?
        .to_string();
    Ok(json!({"changes":[
        {"operation":"create-object","id":input.message_id},
        {"operation":"set-property","item":input.message_id,"key":key("rintawa.chat.message",1),"data":message},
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
            json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$","maxLength":20},"title":{"type":"string","minLength":1,"maxLength":256},"lastEntryId":{"type":["string","null"],"format":"uuid"}},"required":["title","revision","lastEntryId"],"additionalProperties":false}),
        ),
        (
            "rintawa.chat.message",
            1,
            json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$","maxLength":20},"role":{"type":"string","enum":["user","assistant"]},"text":{"type":"string","minLength":1}},"required":["revision","role","text"],"additionalProperties":false}),
        ),
        (
            "rintawa.chat.entry",
            1,
            json!({"type":"object","properties":{},"additionalProperties":false}),
        ),
    ]
}
pub fn command_schemas() -> Vec<(&'static str, u32, Value)> {
    vec![(
        "rintawa.chat.create",
        2,
        json!({"type":"object","properties":{"conversationId":{"type":"string","format":"uuid"},"title":{"type":"string","minLength":1,"maxLength":256}},"required":["conversationId","title"],"additionalProperties":false}),
    )]
}

#[cfg(test)]
mod tests {
    use super::*;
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
