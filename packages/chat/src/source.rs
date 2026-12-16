//! Pure captured-window assembly. The host supplies tagged, ordered relation facts.
use crate::{
    attribution::{Attribution, Kind},
    history::Entry,
    model::{self, Message},
};
use serde_json::{Value, json};
use uuid::Uuid;

pub const FORMAT: &str = "rintawa.chat.source@4";
pub const MAX_ROWS: usize = 32;
pub const MAX_REPLY: usize = 64 * 1024;

pub fn state(conversation: Uuid, head: Option<Uuid>) -> Value {
    json!({"format": FORMAT, "conversationId": conversation, "headEntryId": head})
}

/// Validate boundary ordering before consulting storage for membership.
pub fn validate_boundary(head: Option<Uuid>, after: Option<Uuid>) -> Result<(), &'static str> {
    if after.is_some_and(|id| head.is_none_or(|head| id > head)) {
        return Err("invalid-source-boundary");
    }
    Ok(())
}

fn value(
    conversation: Uuid,
    head: Option<Uuid>,
    items: &[Value],
    next: Option<Uuid>,
    complete: bool,
) -> Value {
    json!({"format": FORMAT, "conversationId": conversation, "headEntryId": head,
        "items": items, "nextEntryId": next, "complete": complete})
}

/// The scan is capped at MAX_ROWS. A short scan ending before the head is
/// inconsistent even if the byte budget would have ended this response earlier.
pub fn window(
    conversation: Uuid,
    head: Option<Uuid>,
    after: Option<Uuid>,
    entries: &[Entry],
    mut load_message: impl FnMut(Uuid) -> Result<(Message, Option<Attribution>), &'static str>,
) -> Result<Value, &'static str> {
    validate_boundary(head, after)?;
    if head == after {
        return Ok(value(conversation, head, &[], None, true));
    }
    let head_id = head.ok_or("invalid-source-boundary")?;
    if entries.len() > MAX_ROWS {
        return Err("invalid-stored-data");
    }
    let mut previous = after;
    let mut in_window = 0;
    let mut reached = false;
    for entry in entries {
        if previous.is_some_and(|id| entry.entry_id <= id) {
            return Err("invalid-stored-data");
        }
        previous = Some(entry.entry_id);
        if entry.entry_id > head_id {
            if !reached {
                return Err("source-changed");
            }
            break;
        }
        in_window += 1;
        reached = entry.entry_id == head_id;
    }
    if !reached && entries.len() < MAX_ROWS {
        return Err("source-changed");
    }
    let mut items = Vec::new();
    let mut last = None;
    let mut budget =
        crate::page_budget::PageBudget::new(value(conversation, head, &[], Some(head_id), false))?;
    for entry in &entries[..in_window] {
        let (message, attribution) = load_message(entry.message_id)?;
        if !matches!(message.role.as_str(), "user" | "assistant")
            || message.validate().is_err()
            || model::revision(&message.revision).is_err()
        {
            return Err("invalid-stored-data");
        }
        let attribution = attribution
            .map(|a| {
                a.validate().map_err(|_| "invalid-stored-data")?;
                if (a.kind == Kind::Player) != (message.role == "user") {
                    return Err("invalid-stored-data");
                }
                // Copy the historical snapshot, not the current profile name.
                Ok(json!({"subject":a.actor_id,"label":a.name,"kind":a.kind}))
            })
            .transpose()?;
        // source@4 exposes only the transcript fields, never Chat UI state.
        let row = json!({"entryId": entry.entry_id, "messageId": entry.message_id,
            "message": {"revision":message.revision, "role":message.role,
                "text":message.text, "attachments":message.attachments}, "attribution": attribution});
        // `complete:true` is precisely one byte shorter than `false`.
        // Count its final row against the same exact original wire bound.
        if !budget.try_push(&row, MAX_REPLY + usize::from(entry.entry_id == head_id))? {
            if items.is_empty() {
                return Err("message-too-large");
            }
            break;
        }
        items.push(row);
        last = Some(entry.entry_id);
    }
    Ok(value(conversation, head, &items, last, last == head))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }
    fn rows(start: u128, end: u128) -> Vec<Entry> {
        (start..=end)
            .map(|n| Entry {
                entry_id: id(n),
                message_id: id(n + 100),
            })
            .collect()
    }
    fn body(text: String) -> (Message, Option<Attribution>) {
        (
            Message {
                interrupted: false,
                role: "user".into(),
                revision: "1".into(),
                text,
                attachments: vec![],
            },
            None,
        )
    }
    #[test]
    fn source_retains_snapshot_identity_and_explicit_null() {
        let page = window(id(99), Some(id(3)), None, &rows(1, 3), |message_id| {
            let (mut message, _) = body("hello".into());
            message.role = "assistant".into();
            message.interrupted = true;
            let attribution = (message_id != id(103)).then(|| Attribution {
                kind: Kind::Actor,
                actor_id: message_id,
                name: "Same Name".into(),
                generated_by: None,
            });
            Ok((message, attribution))
        })
        .unwrap();
        assert_eq!(page["format"], "rintawa.chat.source@4");
        assert!(page["items"][0]["message"].get("interrupted").is_none());
        assert_eq!(
            page["items"][0]["attribution"],
            json!({"subject":id(101),"label":"Same Name","kind":"actor"})
        );
        assert_eq!(
            page["items"][1]["attribution"],
            json!({"subject":id(102),"label":"Same Name","kind":"actor"})
        );
        assert_eq!(page["items"][2].get("attribution"), Some(&Value::Null));
    }
    #[test]
    fn inconsistent_attribution_is_not_treated_as_unknown() {
        for (kind, name) in [(Kind::Actor, "valid"), (Kind::Player, " ")] {
            assert_eq!(
                window(id(99), Some(id(1)), None, &rows(1, 1), |id| {
                    let (message, _) = body("hello".into());
                    Ok((
                        message,
                        Some(Attribution {
                            kind: kind.clone(),
                            actor_id: id,
                            name: name.into(),
                            generated_by: None,
                        }),
                    ))
                }),
                Err("invalid-stored-data")
            );
        }
    }
    #[test]
    fn attribution_counts_toward_escaped_reply_byte_budget() {
        let data = rows(1, 1);
        let text = "\0".repeat(10700);
        assert!(window(id(99), Some(id(1)), None, &data, |_| Ok(body(text.clone()))).is_ok());
        assert_eq!(
            window(id(99), Some(id(1)), None, &data, |id| {
                let (message, _) = body(text.clone());
                Ok((
                    message,
                    Some(Attribution {
                        kind: Kind::Player,
                        actor_id: id,
                        name: "\0".repeat(512),
                        generated_by: None,
                    }),
                ))
            }),
            Err("message-too-large")
        );
    }
    #[test]
    fn captured_head_is_the_end_even_after_appends() {
        let data = rows(1, 32);
        let first = window(id(99), Some(id(35)), None, &data, |_| {
            Ok(body("hello".into()))
        })
        .unwrap();
        assert_eq!(first["items"].as_array().unwrap().len(), 32);
        assert_eq!(first["nextEntryId"], json!(id(32)));
        assert_eq!(first["complete"], false);
        let second = window(id(99), Some(id(35)), Some(id(32)), &rows(33, 40), |_| {
            Ok(body("hello".into()))
        })
        .unwrap();
        assert_eq!(second["items"].as_array().unwrap().len(), 3);
        assert_eq!(second["nextEntryId"], json!(id(35)));
        assert_eq!(second["complete"], true);
        for head in [None, Some(id(35))] {
            let empty = window(id(99), head, head, &data, |_| {
                panic!("must not read bodies")
            })
            .unwrap();
            assert_eq!(empty["items"], json!([]));
            assert_eq!(empty["complete"], true);
            assert_eq!(empty["nextEntryId"], Value::Null);
        }
    }
    #[test]
    fn escaped_bytes_bound_response_and_resume_without_skips() {
        let text = "\0".repeat(7500);
        let data = rows(1, 3);
        let mut after = None;
        for n in 1..=3 {
            let page = window(
                id(99),
                Some(id(3)),
                after,
                &data[(n - 1) as usize..],
                |_| Ok(body(text.clone())),
            )
            .unwrap();
            assert!(json!({"ok":true,"value":page}).to_string().len() <= MAX_REPLY);
            assert_eq!(page["items"].as_array().unwrap().len(), 1);
            assert_eq!(page["items"][0]["entryId"], json!(id(n)));
            assert_eq!(page["nextEntryId"], json!(id(n)));
            assert_eq!(page["complete"], n == 3);
            after = Some(id(n));
        }
        assert_eq!(
            window(id(99), Some(id(1)), None, &rows(1, 1), |_| Ok(body(
                "\0".repeat(12000)
            ))),
            Err("message-too-large")
        );
    }
    #[test]
    fn final_complete_page_accepts_exact_wire_limit() {
        let data = rows(1, 1);
        let single =
            |text: String| window(id(99), Some(id(1)), None, &data, |_| Ok(body(text.clone())));
        let tiny = single("a".into()).unwrap();
        let overhead = json!({"ok":true,"value":tiny}).to_string().len() - 1;
        let payload = MAX_REPLY - overhead;
        let exact = "\0".repeat(payload / 6) + &"a".repeat(payload % 6);
        let page = single(exact.clone()).unwrap();
        assert_eq!(json!({"ok":true,"value":page}).to_string().len(), MAX_REPLY);
        assert_eq!(single(exact + "a"), Err("message-too-large"));
    }
    #[test]
    fn inconsistent_scan_or_invalid_body_is_not_a_successful_partial_page() {
        let load = |_| Ok(body("hello".into()));
        assert_eq!(
            window(id(99), Some(id(4)), None, &rows(1, 3), load),
            Err("source-changed")
        );
        assert_eq!(
            window(id(99), Some(id(4)), None, &rows(5, 5), load),
            Err("source-changed")
        );
        let mut out_of_order = rows(1, 3);
        out_of_order.swap(0, 1);
        assert_eq!(
            window(id(99), Some(id(3)), None, &out_of_order, load),
            Err("invalid-stored-data")
        );
        assert_eq!(
            window(id(99), Some(id(3)), None, &rows(1, 3), |id| {
                if id == Uuid::from_u128(102) {
                    Ok(body(" ".into()))
                } else {
                    load(id)
                }
            }),
            Err("invalid-stored-data")
        );
        assert_eq!(
            validate_boundary(None, Some(id(1))),
            Err("invalid-source-boundary")
        );
        assert_eq!(
            validate_boundary(Some(id(1)), Some(id(2))),
            Err("invalid-source-boundary")
        );
    }
}
