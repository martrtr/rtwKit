//! Immutable per-message speaker snapshots. Scene membership has one owner: Scenes.
use crate::model::{self, Append, Conversation, Message};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const ATTRIBUTION: &str = "rintawa.chat.attribution@2";
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Player,
    Actor,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GeneratedBy {
    pub narrator_id: Uuid,
    pub revision: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attribution {
    pub kind: Kind,
    pub actor_id: Uuid,
    pub name: String,
    pub generated_by: Option<GeneratedBy>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttributedAppend {
    pub conversation_id: Uuid,
    pub message_id: Uuid,
    pub entry_id: Uuid,
    #[serde(deserialize_with = "model::deserialize_revision")]
    pub expected_conversation_revision: String,
    pub expected_last_entry_id: Option<Uuid>,
    pub text: String,
    pub attachments: Vec<model::Attachment>,
    pub attribution: Attribution,
}
impl Attribution {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.name.trim().is_empty()
            || self.name.len() > 512
            || self
                .generated_by
                .as_ref()
                .is_some_and(|g| model::revision(&g.revision).is_err())
            || (self.kind == Kind::Player && self.generated_by.is_some())
        {
            return Err("invalid-attribution");
        }
        Ok(())
    }
}
pub fn attribution_change(item: Uuid, data: &Attribution) -> Value {
    json!({"operation":"set-property","item":item,"key":{"id":"rintawa.chat.attribution","version":2},"data":data})
}
pub fn append_changes(
    input: &AttributedAppend,
    conversation: &Conversation,
    message_exists: bool,
    entry_exists: bool,
) -> Result<Value, &'static str> {
    model::revision(&input.expected_conversation_revision)?;
    if conversation.revision != input.expected_conversation_revision
        || conversation.last_entry_id != input.expected_last_entry_id
    {
        return Err("stale-context");
    }
    input.attribution.validate()?;
    let mut tx = model::append_changes(
        &Append {
            conversation_id: input.conversation_id,
            message_id: input.message_id,
            entry_id: input.entry_id,
            text: input.text.clone(),
            attachments: input.attachments.clone(),
        },
        conversation,
        message_exists,
        entry_exists,
    )?;
    tx["changes"][1]["data"]["role"] = json!(if input.attribution.kind == Kind::Player {
        "user"
    } else {
        "assistant"
    });
    tx["changes"]
        .as_array_mut()
        .unwrap()
        .push(attribution_change(input.message_id, &input.attribution));
    Ok(tx)
}
pub fn ensure_exact(
    input: &AttributedAppend,
    conversation: &Conversation,
    message: &Message,
    attribution: &Attribution,
    entry: Option<(Uuid, Uuid, bool)>,
) -> Result<(), &'static str> {
    input.attribution.validate()?;
    attribution.validate()?;
    if entry != Some((input.conversation_id, input.message_id, true))
        || conversation.last_entry_id != Some(input.entry_id)
        || message.text != input.text
        || message.attachments != input.attachments
        || message.role
            != if input.attribution.kind == Kind::Player {
                "user"
            } else {
                "assistant"
            }
        || attribution != &input.attribution
    {
        return Err("conflicting-initialization");
    }
    Ok(())
}
pub fn property_schemas() -> Vec<(&'static str, u32, Value)> {
    vec![(
        "rintawa.chat.attribution",
        2,
        json!({"type":"object","properties":{"kind":{"type":"string","enum":["player","actor"]},"actorId":{"type":"string","format":"uuid"},"name":{"type":"string","minLength":1,"maxLength":512},"generatedBy":{"anyOf":[{"type":"object","properties":{"narratorId":{"type":"string","format":"uuid"},"revision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$"}},"required":["narratorId","revision"],"additionalProperties":false},{"type":"null"}]}},"required":["kind","actorId","name","generatedBy"],"additionalProperties":false}),
    )]
}
pub fn command_schemas() -> Vec<(&'static str, u32, Value)> {
    let schema = json!({"type":"object","properties":{"conversationId":{"type":"string","format":"uuid"},"messageId":{"type":"string","format":"uuid"},"entryId":{"type":"string","format":"uuid"},"expectedConversationRevision":{"type":"string","pattern":"^(0|[1-9][0-9]*)$"},"expectedLastEntryId":{"type":["string","null"],"format":"uuid"},"text":{"type":"string","maxLength":model::MAX_MESSAGE_TEXT_BYTES},"attachments":model::attachments_schema(),"attribution":property_schemas()[0].2},"required":["conversationId","messageId","entryId","expectedConversationRevision","expectedLastEntryId","text","attachments","attribution"],"additionalProperties":false});
    vec![
        ("rintawa.chat.attributed-append", 3, schema.clone()),
        ("rintawa.chat.ensure-attributed-append", 2, schema),
    ]
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn speaker_snapshot_requires_real_actor_and_bounded_revision() {
        let a = Attribution {
            kind: Kind::Actor,
            actor_id: Uuid::from_u128(1),
            name: "Narrator".into(),
            generated_by: Some(GeneratedBy {
                narrator_id: Uuid::from_u128(1),
                revision: "2".into(),
            }),
        };
        assert!(a.validate().is_ok());
        let mut b = a.clone();
        b.name = " ".into();
        assert_eq!(b.validate(), Err("invalid-attribution"));
    }
}
