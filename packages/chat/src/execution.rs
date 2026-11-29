//! Owner-local capture and publication guards. Captures carry preconditions, not
//! authority: the callable service checks admission on every new invocation.
use crate::{
    model::{self, Conversation, Message},
    participants::{self, Attribution, Participants},
};
use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const FINALIZE: &str = "rintawa.chat.finalize-execution@1";
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Trigger {
    Message {
        #[serde(deserialize_with = "x::codec::canonical_uuid")]
        message_id: Uuid,
    },
    Continue {
        expected_revision: String,
        #[serde(deserialize_with = "x::required_option")]
        expected_head: Option<Uuid>,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Start {
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub conversation_id: Uuid,
    pub trigger: Trigger,
}
/// This is an opaque domain value to the policy, never a capability or a resource.
/// World identity prevents accidentally applying a copied source to another World
/// whose template preserved the same conversation/item IDs.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Guard {
    pub format: String,
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub world_id: Uuid,
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub run_id: Uuid,
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub conversation_id: Uuid,
    pub revision: String,
    #[serde(deserialize_with = "x::required_option")]
    pub head: Option<Uuid>,
    #[serde(deserialize_with = "x::required_option")]
    pub user_message_id: Option<Uuid>,
    #[serde(deserialize_with = "x::required_option")]
    pub user_revision: Option<String>,
    pub group: bool,
    #[serde(deserialize_with = "x::required_option")]
    pub character_id: Option<Uuid>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub entry_id: Uuid,
    pub message_id: Uuid,
    pub message: Message,
    pub attribution: Option<Attribution>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recent {
    pub conversation: Conversation,
    pub items: Vec<Row>,
    pub context: Option<Value>,
}
/// Project our own enriched read response into the persistent Conversation DTO.
/// The public read always includes participants (including null); it is not a
/// field of the stored conversation property. Keep its strict validation intact.
pub fn recent_page(mut value: Value) -> Result<Recent, &'static str> {
    value
        .get_mut("conversation")
        .and_then(Value::as_object_mut)
        .ok_or("invalid-source-page")?
        .remove("participants")
        .ok_or("invalid-source-page")?;
    x::decode(&x::encode(&value)?)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Publish {
    pub capture: Guard,
    #[serde(deserialize_with = "x::required_option")]
    pub subject: Option<Uuid>,
    pub attribution: Value,
    pub text: String,
    pub interrupted: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Command {
    pub publish: Publish,
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub message_id: Uuid,
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub entry_id: Uuid,
}
impl Guard {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.format != "rintawa.chat.capture@1"
            || x::decimal(&self.revision).is_none()
            || self.user_message_id.is_some() != self.user_revision.is_some()
            || self
                .user_revision
                .as_ref()
                .is_some_and(|r| x::decimal(r).is_none())
        {
            return Err("invalid-capture");
        }
        Ok(())
    }
    pub fn require_scope(&self, world: Uuid, run: Uuid) -> Result<(), &'static str> {
        if self.world_id != world || self.run_id != run {
            return Err("foreign-capture");
        }
        Ok(())
    }
    pub fn check(
        &self,
        conversation: &Conversation,
        group: bool,
        user: Option<&Message>,
    ) -> Result<(), &'static str> {
        self.validate()?;
        if self.revision != conversation.revision
            || self.head != conversation.last_entry_id
            || self.group != group
            || self.character_id != conversation.character_id
        {
            return Err("stale-context");
        }
        if self.user_message_id.is_some()
            && user.is_none_or(|m| {
                m.role != "user" || Some(&m.revision) != self.user_revision.as_ref()
            })
        {
            return Err("stale-context");
        }
        Ok(())
    }
    pub fn next(&self, entry: Uuid) -> Result<Self, &'static str> {
        let mut next = self.clone();
        next.revision = x::decimal(&self.revision)
            .ok_or("invalid-capture")?
            .checked_add(1)
            .ok_or("revision-exhausted")?
            .to_string();
        next.head = Some(entry);
        next.user_message_id = None;
        next.user_revision = None;
        Ok(next)
    }
}
pub fn capture(
    start: &Start,
    world: Uuid,
    run: Uuid,
    recent: &Recent,
    roster: Option<&Participants>,
) -> Result<Guard, &'static str> {
    if recent.items.len() > 32 {
        return Err("invalid-history");
    }
    let mut guard = Guard {
        format: "rintawa.chat.capture@1".into(),
        world_id: world,
        run_id: run,
        conversation_id: start.conversation_id,
        revision: recent.conversation.revision.clone(),
        head: recent.conversation.last_entry_id,
        user_message_id: None,
        user_revision: None,
        group: roster.is_some(),
        character_id: recent.conversation.character_id,
    };
    if let Some(roster) = roster {
        roster.validate()?
    }
    match &start.trigger {
        Trigger::Message { message_id } => {
            let row = recent.items.last().ok_or("stale-context")?;
            if row.message_id != *message_id
                || row.message.role != "user"
                || Some(row.entry_id) != guard.head
            {
                return Err("stale-context");
            }
            guard.user_message_id = Some(*message_id);
            guard.user_revision = Some(row.message.revision.clone());
        }
        Trigger::Continue {
            expected_revision,
            expected_head,
        } => {
            if roster.is_none() {
                return Err("group-continuation-required");
            }
            if *expected_revision != guard.revision || *expected_head != guard.head {
                return Err("stale-context");
            }
        }
    }
    guard.validate()?;
    Ok(guard)
}
fn subjects(recent: &Recent, roster: Option<&Participants>) -> Vec<Uuid> {
    match roster {
        Some(roster) => roster.items.iter().map(|p| p.actor_id).collect(),
        None => recent.conversation.character_id.into_iter().collect(),
    }
}
pub fn collection(
    name: &str,
    recent: &Recent,
    roster: Option<&Participants>,
    conversation: Uuid,
) -> Result<Vec<Value>, &'static str> {
    match name {
        "subjects" => Ok(subjects(recent, roster)
            .into_iter()
            .map(|id| json!(id))
            .collect()),
        "contextRefs" => {
            let mut refs = vec![json!(conversation)];
            if let Some(id) = recent
                .context
                .as_ref()
                .and_then(|c| c["personaId"].as_str())
            {
                let id = Uuid::parse_str(id).map_err(|_| "invalid-stored-data")?;
                refs.push(json!(id));
            }
            Ok(refs)
        }
        "history" => {
            let mut history = Vec::new();
            if let Some(roster) = roster {
                history.push(json!({"role":"data","subject":null,"label":"Available subjects","text":json!(roster.items.iter().map(|p|json!({"id":p.actor_id,"label":p.name})).collect::<Vec<_>>()).to_string()}));
            }
            for row in &recent.items {
                if !matches!(row.message.role.as_str(), "user" | "assistant")
                    || row.message.text.trim().is_empty()
                    || model::revision(&row.message.revision).is_err()
                {
                    return Err("invalid-history");
                }
                if let Some(a) = &row.attribution {
                    a.validate()?
                }
                history.push(json!({"role":row.message.role,"subject":row.attribution.as_ref().and_then(|a|a.actor_id),"label":row.attribution.as_ref().map(|a|&a.name),"text":row.message.text}));
            }
            // Keep the captured head. Older public rows may be omitted to fit the
            // same prompt budget as the previous owner-local assembly.
            while json!(history).to_string().len() > 56 * 1024 {
                let index = history
                    .iter()
                    .position(|r| r["role"] != "data")
                    .ok_or("history-too-large")?;
                if index + 1 == history.len() {
                    return Err("history-too-large");
                }
                history.remove(index);
            }
            Ok(history)
        }
        _ => Err("invalid-source-collection"),
    }
}
pub fn page(items: &[Value], after: Option<&str>) -> Result<Value, &'static str> {
    let offset = after
        .map(|s| x::decimal(s).ok_or("invalid-cursor"))
        .transpose()?
        .unwrap_or(0);
    let offset = usize::try_from(offset).map_err(|_| "invalid-cursor")?;
    if offset > items.len() {
        return Err("invalid-cursor");
    }
    let end = offset.saturating_add(32).min(items.len());
    Ok(
        json!({"items":items[offset..end],"next":if end<items.len(){Some(end.to_string())}else{None}}),
    )
}
pub fn publication_changes(
    input: &Command,
    conversation: &Conversation,
    roster: Option<&Participants>,
    user: Option<&Message>,
    boundary: Option<(Uuid, Uuid, bool)>,
    message_exists: bool,
    entry_exists: bool,
) -> Result<Value, &'static str> {
    let p = &input.publish;
    p.capture.check(conversation, roster.is_some(), user)?;
    if p.capture
        .user_message_id
        .is_some_and(|id| boundary != Some((p.capture.conversation_id, id, true)))
    {
        return Err("stale-context");
    }
    let tx = if let Some(roster) = roster {
        let attribution = if let Some(id) = p.subject {
            let member = roster
                .items
                .iter()
                .find(|m| m.actor_id == id)
                .ok_or("speaker-not-participant")?;
            Attribution {
                kind: participants::Kind::Actor,
                actor_id: Some(id),
                name: member.name.clone(),
            }
        } else {
            let name = match p.attribution.get("label") {
                Some(Value::String(label)) => label.clone(),
                None | Some(Value::Null) => "Narrator".into(),
                _ => return Err("invalid-attribution"),
            };
            let attribution = Attribution {
                kind: participants::Kind::Narration,
                actor_id: None,
                name,
            };
            attribution.validate()?;
            attribution
        };
        participants::append_changes(
            &participants::AttributedAppend {
                conversation_id: p.capture.conversation_id,
                message_id: input.message_id,
                entry_id: input.entry_id,
                expected_conversation_revision: p.capture.revision.clone(),
                expected_last_entry_id: p.capture.head,
                text: p.text.clone(),
                attribution,
            },
            conversation,
            roster,
            message_exists,
            entry_exists,
        )?
    } else {
        if p.subject != conversation.character_id {
            return Err("speaker-not-participant");
        }
        let user_id = p
            .capture
            .user_message_id
            .ok_or("new-user-message-required")?;
        model::assistant_changes(
            &model::AssistantAppend {
                conversation_id: p.capture.conversation_id,
                message_id: input.message_id,
                entry_id: input.entry_id,
                user_message_id: user_id,
                expected_last_entry_id: p.capture.head.ok_or("stale-context")?,
                expected_conversation_revision: p.capture.revision.clone(),
                expected_user_revision: p.capture.user_revision.clone().ok_or("invalid-capture")?,
                text: p.text.clone(),
            },
            conversation,
            boundary,
            user,
            message_exists,
            entry_exists,
        )?
    };
    Ok(tx)
}
pub fn command_schema() -> Value {
    // Shape and canonical identities are additionally validated by the owner DTO.
    // This definition is not persisted state and does not add a World property.
    json!({"type":"object","properties":{"publish":{"type":"object"},"messageId":{"type":"string","format":"uuid"},"entryId":{"type":"string","format":"uuid"}},"required":["publish","messageId","entryId"],"additionalProperties":false})
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }
    fn recent() -> Recent {
        serde_json::from_value(json!({"conversation":{"title":"Story","revision":"2","characterId":id(4),"lastEntryId":id(3)},"context":{"personaId":id(5)},"items":[{"entryId":id(3),"messageId":id(2),"message":{"role":"user","revision":"1","text":"Hello"},"attribution":null}]})).unwrap()
    }
    fn guard() -> Guard {
        capture(
            &Start {
                conversation_id: id(1),
                trigger: Trigger::Message { message_id: id(2) },
            },
            id(8),
            id(9),
            &recent(),
            None,
        )
        .unwrap()
    }
    #[test]
    fn source_reads_the_actual_enriched_page_without_relaxing_stored_conversation() {
        let recent = recent();
        let page = json!({"conversation":{"title":recent.conversation.title,"characterId":recent.conversation.character_id,"lastEntryId":recent.conversation.last_entry_id,"revision":recent.conversation.revision,"participants":null},"items":[],"context":null,"older":null,"head":null,"greetingAvailable":false});
        assert!(x::decode::<Conversation>(&x::encode(&page["conversation"]).unwrap()).is_err());
        assert!(recent_page(page.clone()).is_ok());
        let mut group = page.clone();
        group["conversation"]["participants"] = json!({"items":[]});
        assert!(recent_page(group).is_ok());
        let mut corrupt = page;
        corrupt["conversation"]["unexpected"] = json!(true);
        assert!(recent_page(corrupt).is_err());
    }
    #[test]
    fn capture_keeps_owned_revision_and_only_public_generic_references() {
        let r = recent();
        let guard = guard();
        assert_eq!(guard.revision, "2");
        assert_eq!(guard.user_revision.as_deref(), Some("1"));
        assert_eq!(
            collection("subjects", &r, None, id(1)).unwrap(),
            vec![json!(id(4))]
        );
        assert_eq!(
            collection("contextRefs", &r, None, id(1)).unwrap(),
            vec![json!(id(1)), json!(id(5))]
        );
        assert_eq!(
            collection("history", &r, None, id(1)).unwrap()[0]["text"],
            "Hello"
        );
        assert!(guard.require_scope(id(10), id(9)).is_err());
        assert!(guard.require_scope(id(8), id(10)).is_err());
    }
    #[test]
    fn publication_uses_captured_preconditions_and_returns_the_successor_not_current_state() {
        let r = recent();
        let guard = guard();
        let command = Command {
            publish: Publish {
                capture: guard.clone(),
                subject: Some(id(4)),
                attribution: json!({"label":"Ada"}),
                text: "Hi".into(),
                interrupted: false,
            },
            message_id: id(6),
            entry_id: id(7),
        };
        let tx = publication_changes(
            &command,
            &r.conversation,
            None,
            Some(&r.items[0].message),
            Some((id(1), id(2), true)),
            false,
            false,
        )
        .unwrap();
        assert!(tx["changes"].as_array().unwrap().len() >= 5);
        let mut changed = r.conversation.clone();
        changed.revision = "3".into();
        assert!(
            publication_changes(
                &command,
                &changed,
                None,
                Some(&r.items[0].message),
                Some((id(1), id(2), true)),
                false,
                false
            )
            .is_err()
        );
        let next = guard.next(id(7)).unwrap();
        assert_eq!(next.revision, "3");
        assert_eq!(next.head, Some(id(7)));
        assert!(next.user_message_id.is_none());
        assert!(
            publication_changes(
                &command,
                &r.conversation,
                None,
                Some(&r.items[0].message),
                Some((id(99), id(2), true)),
                false,
                false
            )
            .is_err()
        );
    }
    #[test]
    fn group_attribution_is_not_round_robin_and_cannot_select_an_absent_subject() {
        let mut r = recent();
        r.conversation.character_id = None;
        let roster = Participants {
            items: vec![
                participants::Participant {
                    actor_id: id(4),
                    name: "Ada".into(),
                },
                participants::Participant {
                    actor_id: id(5),
                    name: "Bob".into(),
                },
            ],
        };
        let guard = capture(
            &Start {
                conversation_id: id(1),
                trigger: Trigger::Continue {
                    expected_revision: "2".into(),
                    expected_head: Some(id(3)),
                },
            },
            id(8),
            id(9),
            &r,
            Some(&roster),
        )
        .unwrap();
        let mut command = Command {
            publish: Publish {
                capture: guard,
                subject: Some(id(5)),
                attribution: json!({"label":"untrusted display label"}),
                text: "I interrupt".into(),
                interrupted: false,
            },
            message_id: id(6),
            entry_id: id(7),
        };
        publication_changes(
            &command,
            &r.conversation,
            Some(&roster),
            None,
            None,
            false,
            false,
        )
        .unwrap();
        command.publish.subject = Some(id(42));
        assert!(
            publication_changes(
                &command,
                &r.conversation,
                Some(&roster),
                None,
                None,
                false,
                false
            )
            .is_err()
        );
        let rows = collection("history", &r, Some(&roster), id(1)).unwrap();
        assert!(rows[0]["text"].as_str().unwrap().contains("Bob"));
    }
}
