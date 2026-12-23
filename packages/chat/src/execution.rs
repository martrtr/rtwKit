//! Chat capture and publication use its own history revision. Scene/cast
//! revalidation belongs to the policy's owner contributions.
use crate::{
    attribution::{self, Attribution, GeneratedBy, Kind},
    model::{Conversation, Message},
};
use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
pub const EXPRESSION: &str = "rintawa.chat.expression@1";
pub const FINALIZE: &str = "rintawa.chat.finalize-execution@3";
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
    pub older: Option<Uuid>,
}
/// The caller supplies the already bounded, owner-generated page Value.
/// It has never crossed an untrusted JSON boundary after assembly.
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn recent_page(value: Value) -> Result<Recent, &'static str> {
    let recent: Recent = serde_json::from_value(value).map_err(|_| "invalid-history")?;
    recent.validate_boundary()?;
    Ok(recent)
}
impl Recent {
    pub(crate) fn validate_boundary(&self) -> Result<(), &'static str> {
        if self.items.len() > 32
            || self.items.last().map(|row| row.entry_id) != self.conversation.last_entry_id
            || self
                .older
                .is_some_and(|older| self.items.first().map(|r| r.entry_id) != Some(older))
            || self
                .items
                .windows(2)
                .any(|rows| rows[0].entry_id >= rows[1].entry_id)
        {
            return Err("stale-context");
        }
        Ok(())
    }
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expression: Option<rintawa_character_expression::Expression>,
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
        if self.format != "rintawa.chat.capture@2"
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
        user: Option<&Message>,
    ) -> Result<(), &'static str> {
        self.validate()?;
        if self.revision != conversation.revision || self.head != conversation.last_entry_id {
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
        let mut n = self.clone();
        n.revision = x::decimal(&self.revision)
            .ok_or("invalid-capture")?
            .checked_add(1)
            .ok_or("revision-exhausted")?
            .to_string();
        n.head = Some(entry);
        n.user_message_id = None;
        n.user_revision = None;
        Ok(n)
    }
}
pub fn capture(
    start: &Start,
    world: Uuid,
    run: Uuid,
    recent: &Recent,
) -> Result<Guard, &'static str> {
    recent.validate_boundary()?;
    let mut g = Guard {
        format: "rintawa.chat.capture@2".into(),
        world_id: world,
        run_id: run,
        conversation_id: start.conversation_id,
        revision: recent.conversation.revision.clone(),
        head: recent.conversation.last_entry_id,
        user_message_id: None,
        user_revision: None,
    };
    match &start.trigger {
        Trigger::Message { message_id } => {
            let r = recent.items.last().ok_or("stale-context")?;
            if r.message_id != *message_id || r.message.role != "user" || Some(r.entry_id) != g.head
            {
                return Err("stale-context");
            }
            g.user_message_id = Some(*message_id);
            g.user_revision = Some(r.message.revision.clone());
        }
        Trigger::Continue {
            expected_revision,
            expected_head,
        } => {
            if *expected_revision != g.revision || *expected_head != g.head {
                return Err("stale-context");
            }
        }
    }
    g.validate()?;
    Ok(g)
}
pub fn collection(name: &str, conversation: Uuid) -> Result<Vec<Value>, &'static str> {
    match name {
        "subjects" => Ok(vec![]),
        "contextRefs" => Ok(vec![json!(conversation)]),
        _ => Err("invalid-source-collection"),
    }
}
/// A chronological page of the newest available rows, with an opaque
/// exclusive cursor to the next older page. Never drop rows between pages.
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn history_page(recent: &Recent) -> Result<Value, &'static str> {
    let mut rows = Vec::new();
    let mut bytes = 2usize;
    let mut next = recent.older;
    let mut oldest = None;
    for r in recent.items.iter().rev() {
        if !matches!(r.message.role.as_str(), "user" | "assistant")
            || r.message.validate().is_err()
            || crate::model::revision(&r.message.revision).is_err()
        {
            return Err("invalid-history");
        }
        if let Some(a) = &r.attribution {
            a.validate()?;
        }
        if r.message.text.trim().is_empty() {
            oldest = Some(r.entry_id);
            continue;
        }
        let row = json!({"entryId":r.entry_id,"role":r.message.role,"subject":r.attribution.as_ref().map(|a|a.actor_id),"label":r.attribution.as_ref().map(|a|&a.name),"text":r.message.text});
        let n = serde_json::to_vec(&row)
            .map_err(|_| "invalid-history")?
            .len()
            + 1;
        if bytes + n > 54 * 1024 {
            next = oldest;
            if next.is_none() {
                return Err("history-too-large");
            }
            break;
        }
        bytes += n;
        oldest = Some(r.entry_id);
        rows.push(row);
    }
    rows.reverse();
    Ok(json!({"items":rows,"next":next}))
}
/// Validate older pages against an exclusive cursor and stable conversation.
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn older_page(value: Value, before: Uuid) -> Result<Recent, &'static str> {
    let recent: Recent = serde_json::from_value(value).map_err(|_| "invalid-history")?;
    if recent.items.len() > 32
        || recent.items.iter().any(|r| r.entry_id >= before)
        || recent
            .items
            .windows(2)
            .any(|r| r[0].entry_id >= r[1].entry_id)
        || recent
            .older
            .is_some_and(|older| recent.items.first().map(|r| r.entry_id) != Some(older))
    {
        return Err("stale-context");
    }
    Ok(recent)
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
pub fn decode_publish(input: &Value, schema: &str) -> Result<Publish, &'static str> {
    match schema {
        x::context::OUTPUT_INPUT if input.get("expression").is_some() => {
            return Err("invalid-request");
        }
        x::context::OUTPUT_INPUT | rintawa_character_expression::INPUT => (),
        _ => return Err("unsupported-schema"),
    }
    x::decode(&x::encode(input)?)
}
pub fn publication_changes(
    input: &Command,
    conversation: &Conversation,
    user: Option<&Message>,
    boundary: Option<(Uuid, Uuid, bool)>,
    message_exists: bool,
    entry_exists: bool,
) -> Result<Value, &'static str> {
    let p = &input.publish;
    p.capture.check(conversation, user)?;
    if p.capture
        .user_message_id
        .is_some_and(|id| boundary != Some((p.capture.conversation_id, id, true)))
    {
        return Err("stale-context");
    }
    let id = p.subject.ok_or("speaker-required")?;
    let name = p
        .attribution
        .get("label")
        .and_then(Value::as_str)
        .ok_or("invalid-attribution")?
        .to_owned();
    let generated_by = p
        .attribution
        .get("generatedBy")
        .filter(|v| !v.is_null())
        .map(|v| {
            serde_json::from_value::<GeneratedBy>(v.clone()).map_err(|_| "invalid-attribution")
        })
        .transpose()?;
    let a = Attribution {
        kind: Kind::Actor,
        actor_id: id,
        name,
        generated_by,
    };
    let mut tx = attribution::append_changes(
        &attribution::AttributedAppend {
            conversation_id: p.capture.conversation_id,
            message_id: input.message_id,
            entry_id: input.entry_id,
            expected_conversation_revision: p.capture.revision.clone(),
            expected_last_entry_id: p.capture.head,
            text: p.text.clone(),
            attachments: vec![],
            attribution: a,
        },
        conversation,
        message_exists,
        entry_exists,
    )?;
    if p.interrupted {
        tx["changes"][1]["data"]["interrupted"] = json!(true);
    }
    if let Some(expression) = p.expression.as_ref().filter(|cue| !cue.is_empty()) {
        if p.interrupted {
            return Err("invalid-expression");
        }
        tx["changes"]
            .as_array_mut()
            .ok_or("invalid-transaction")?
            .push(json!({
                "operation":"set-property", "item":input.message_id,
                "key":{"id":"rintawa.chat.expression","version":1}, "data":expression
            }));
    }
    Ok(tx)
}
pub fn command_schema() -> Value {
    json!({"type":"object","properties":{"publish":{"type":"object"},"messageId":{"type":"string","format":"uuid"},"entryId":{"type":"string","format":"uuid"}},"required":["publish","messageId","entryId"],"additionalProperties":false})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn owner_page_reuse_requires_exact_head_and_order() {
        fn row(n: u128) -> Value {
            json!({"entryId":Uuid::from_u128(n),"messageId":Uuid::from_u128(n+100),
            "message":{"revision":"1","role":"assistant","text":"Story","attachments":[]},"attribution":null})
        }
        let page = |head, items| json!({"conversation":{"title":"S","revision":"2","lastEntryId":head},"items":items});
        assert!(recent_page(page(Some(Uuid::from_u128(2)), vec![row(1), row(2)])).is_ok());
        assert!(recent_page(page(Some(Uuid::from_u128(2)), vec![row(1)])).is_err());
        assert!(recent_page(page(Some(Uuid::from_u128(1)), vec![row(2), row(1)])).is_err());
        assert!(recent_page(page(None, Vec::<Value>::new())).is_ok());
    }
    #[test]
    fn escaped_history_pages_advance_without_skipping_older_rows() {
        let row = |n: u128| {
            json!({
                "entryId":Uuid::from_u128(n),"messageId":Uuid::from_u128(n+100),
                "message":{"revision":"1","role":"assistant","text":format!("{n}:{}", "\"".repeat(20000)),"attachments":[]},"attribution":null
            })
        };
        let page = |items: Vec<Value>, older| json!({"conversation":{"title":"S","revision":"3","lastEntryId":Uuid::from_u128(3)},"items":items,"older":older});
        let newest = recent_page(page(vec![row(2), row(3)], Some(Uuid::from_u128(2)))).unwrap();
        let projected = history_page(&newest).unwrap();
        assert_eq!(projected["items"].as_array().unwrap().len(), 1);
        assert!(
            projected["items"][0]["text"]
                .as_str()
                .unwrap()
                .starts_with("3:")
        );
        assert_eq!(projected["next"], json!(Uuid::from_u128(3)));
        let older = older_page(page(vec![row(1), row(2)], None), Uuid::from_u128(3)).unwrap();
        let projected = history_page(&older).unwrap();
        assert!(
            projected["items"][0]["text"]
                .as_str()
                .unwrap()
                .starts_with("2:")
        );
        assert_eq!(projected["next"], json!(Uuid::from_u128(2)));
        let older = older_page(page(vec![row(1)], None), Uuid::from_u128(2)).unwrap();
        let projected = history_page(&older).unwrap();
        assert!(
            projected["items"][0]["text"]
                .as_str()
                .unwrap()
                .starts_with("1:")
        );
        assert!(projected["next"].is_null());
        assert!(older_page(page(vec![row(2), row(1)], None), Uuid::from_u128(3)).is_err());
        assert!(older_page(page(vec![row(3)], None), Uuid::from_u128(3)).is_err());
        assert!(
            older_page(
                page(vec![row(1)], Some(Uuid::from_u128(2))),
                Uuid::from_u128(3)
            )
            .is_err()
        );
    }
    #[test]
    fn character_expression_is_an_optional_atomic_message_property() {
        let cue = json!({"body":{"gesture":"wave"},"custom":["ear_twitch","tail_wag"]});
        let mut command:Command=serde_json::from_value(json!({
            "messageId":Uuid::from_u128(4), "entryId":Uuid::from_u128(5),
            "publish":{
                "capture":{"format":"rintawa.chat.capture@2","worldId":Uuid::from_u128(1),"runId":Uuid::from_u128(2),
                    "conversationId":Uuid::from_u128(3),"revision":"1","head":null,"userMessageId":null,"userRevision":null},
                "subject":Uuid::from_u128(6),"attribution":{"label":"Ada"},"text":"Hi","interrupted":false
            }
        })).unwrap();
        let conversation = Conversation {
            trash: None,
            version: None,
            title: "Story".into(),
            last_entry_id: None,
            revision: "1".into(),
        };
        let publish =
            |cmd: &Command| publication_changes(cmd, &conversation, None, None, false, false);
        let plain = publish(&command).unwrap();
        command.publish.expression = Some(serde_json::from_value(cue.clone()).unwrap());
        let input = json!(command.publish);
        assert!(decode_publish(&input, x::context::OUTPUT_INPUT).is_err());
        assert!(decode_publish(&input, rintawa_character_expression::INPUT).is_ok());
        let mut tx = publish(&command).unwrap();
        let property = tx["changes"].as_array_mut().unwrap().pop().unwrap();
        assert_eq!(property["data"], cue);
        assert_eq!(property["item"], json!(command.message_id));
        assert_eq!(property["key"]["id"], "rintawa.chat.expression");
        assert_eq!(tx, plain);
        command.publish.interrupted = true;
        assert_eq!(publish(&command), Err("invalid-expression"));
    }
    #[test]
    fn source_never_invents_roster_from_history() {
        let c = Uuid::from_u128(1);
        assert_eq!(collection("subjects", c), Ok(vec![]));
        assert_eq!(collection("contextRefs", c), Ok(vec![json!(c)]));
    }
}
