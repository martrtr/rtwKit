//! Owner-local selection of a provisional, immutable first message.
use crate::{
    attribution::{self, AttributedAppend, Attribution, Kind},
    history::Entry,
    model::{Conversation, Message},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const KEY: &str = "rintawa.chat.opening@1";
pub const COMMAND: &str = "rintawa.chat.select-opening@1";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Opening {
    pub id: String,
    pub entry_id: Uuid,
    pub message_id: Uuid,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    pub conversation_id: Uuid,
    pub expected_conversation_revision: String,
    pub expected_last_entry_id: Option<Uuid>,
    pub message_id: Uuid,
    pub entry_id: Uuid,
    pub opening_id: String,
    pub text: String,
    pub attribution: Attribution,
}
impl Selection {
    pub fn marker(&self) -> Opening {
        Opening {
            id: self.opening_id.clone(),
            entry_id: self.entry_id,
            message_id: self.message_id,
        }
    }
    pub fn append(&self) -> AttributedAppend {
        AttributedAppend {
            conversation_id: self.conversation_id,
            message_id: self.message_id,
            entry_id: self.entry_id,
            expected_conversation_revision: self.expected_conversation_revision.clone(),
            expected_last_entry_id: self.expected_last_entry_id,
            text: self.text.clone(),
            attachments: vec![],
            attribution: self.attribution.clone(),
        }
    }
}
pub fn property_schema() -> Value {
    json!({"type":"object","properties":{"id":{"type":"string","minLength":1,"maxLength":128},"entryId":{"type":"string","format":"uuid"},"messageId":{"type":"string","format":"uuid"}},"required":["id","entryId","messageId"],"additionalProperties":false})
}
pub fn command_schema() -> Value {
    let mut s = attribution::command_schemas().remove(0).2;
    let properties = s["properties"].as_object_mut().unwrap();
    properties.remove("attachments");
    properties.insert(
        "openingId".into(),
        json!({"type":"string","minLength":1,"maxLength":128}),
    );
    s["required"] = json!([
        "conversationId",
        "messageId",
        "entryId",
        "expectedConversationRevision",
        "expectedLastEntryId",
        "text",
        "attribution",
        "openingId"
    ]);
    s
}

pub fn changes(
    input: &Selection,
    conversation: &Conversation,
    entries: &[Entry],
    previous: Option<(&Message, &Attribution)>,
    marker: Option<&Opening>,
    message_exists: bool,
    entry_exists: bool,
) -> Result<Value, &'static str> {
    if input.opening_id.trim().is_empty()
        || input.opening_id.len() > 128
        || input.attribution.kind != Kind::Actor
        || input.attribution.generated_by.is_some()
        || input.text.trim().is_empty()
    {
        return Err("invalid-opening");
    }
    if conversation.revision != input.expected_conversation_revision
        || conversation.last_entry_id != input.expected_last_entry_id
    {
        return Err("stale-context");
    }
    let old = match (entries, conversation.last_entry_id) {
        ([], None) if conversation.revision == "0" && marker.is_none() => None,
        ([entry], Some(head)) if entry.entry_id == head => {
            let (message, attribution) = previous.ok_or("invalid-opening")?;
            if message.role != "assistant"
                || !message.attachments.is_empty()
                || attribution.kind != Kind::Actor
                || attribution.generated_by.is_some()
                || attribution.actor_id != input.attribution.actor_id
                || marker.is_none_or(|m| m.entry_id != head || m.message_id != entry.message_id)
            {
                return Err("opening-closed");
            }
            Some(entry.entry_id)
        }
        _ => return Err("opening-closed"),
    };
    let mut result =
        attribution::append_changes(&input.append(), conversation, message_exists, entry_exists)?;
    let changes = result["changes"].as_array_mut().unwrap();
    if let Some(old) = old {
        changes.insert(0, json!({"operation":"delete-item","id":old}));
    }
    changes.push(json!({"operation":"set-property","item":input.conversation_id,"key":{"id":"rintawa.chat.opening","version":1},"data":input.marker()}));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }
    fn author() -> Attribution {
        Attribution {
            kind: Kind::Actor,
            actor_id: id(50),
            name: "Guide".into(),
            generated_by: None,
        }
    }
    fn input(rev: &str, head: Option<Uuid>) -> Selection {
        Selection {
            conversation_id: id(1),
            expected_conversation_revision: rev.into(),
            expected_last_entry_id: head,
            message_id: id(20),
            entry_id: id(21),
            opening_id: "alternate:1".into(),
            text: "Hello".into(),
            attribution: author(),
        }
    }
    #[test]
    fn opening_selection_requires_an_empty_or_sole_marked_head() {
        let empty = Conversation {
            trash: None,
            version: None,
            title: "Chat".into(),
            revision: "0".into(),
            last_entry_id: None,
        };
        let started = changes(&input("0", None), &empty, &[], None, None, false, false).unwrap();
        assert_eq!(
            started["changes"].as_array().unwrap().last().unwrap()["data"]["id"],
            "alternate:1"
        );
        let first = Entry {
            entry_id: id(10),
            message_id: id(9),
        };
        let marker = Opening {
            id: "primary".into(),
            entry_id: first.entry_id,
            message_id: first.message_id,
        };
        let conversation = Conversation {
            trash: None,
            version: None,
            title: "Chat".into(),
            revision: "1".into(),
            last_entry_id: Some(first.entry_id),
        };
        let message = Message {
            interrupted: false,
            revision: "1".into(),
            role: "assistant".into(),
            text: "Original".into(),
            attachments: vec![],
        };
        let attribution = author();
        let tx = changes(
            &input("1", Some(first.entry_id)),
            &conversation,
            &[first],
            Some((&message, &attribution)),
            Some(&marker),
            false,
            false,
        )
        .unwrap();
        assert_eq!(
            tx["changes"][0],
            json!({"operation":"delete-item","id":first.entry_id})
        );
        assert_eq!(message.text, "Original");
        assert_eq!(
            changes(
                &input("0", Some(first.entry_id)),
                &conversation,
                &[first],
                Some((&message, &attribution)),
                Some(&marker),
                false,
                false
            ),
            Err("stale-context")
        );
        assert_eq!(
            changes(
                &input("1", Some(first.entry_id)),
                &conversation,
                &[first],
                Some((&message, &attribution)),
                None,
                false,
                false
            ),
            Err("opening-closed")
        );
        let next = Entry {
            entry_id: id(11),
            message_id: id(12),
        };
        let started = Conversation {
            revision: "2".into(),
            last_entry_id: Some(next.entry_id),
            ..conversation
        };
        assert_eq!(
            changes(
                &input("2", Some(next.entry_id)),
                &started,
                &[first, next],
                None,
                Some(&marker),
                false,
                false
            ),
            Err("opening-closed")
        );
    }
}
