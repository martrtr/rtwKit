//! Per-subscription opt-in for best-effort post-response processing.
use crate::model::{self, Graph, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
pub const STATE: &str = "rintawa.memory.automatic@1";
pub const COMMAND: &str = "rintawa.memory.automatic-author@1";
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct Flag {
    pub enabled: bool,
    pub after_entry_id: Option<Uuid>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Configure {
    pub subscription_id: Uuid,
    pub expected_revision: String,
    pub enabled: bool,
    pub after_entry_id: Option<Uuid>,
}
pub fn state(g: &impl Graph, id: Uuid) -> Result<Option<Flag>> {
    g.property(id, STATE)?
        .map(|v| model::decode(v, "invalid-stored-data"))
        .transpose()
}
pub fn enabled(g: &impl Graph, id: Uuid) -> Result<bool> {
    Ok(state(g, id)?.is_some_and(|flag| flag.enabled))
}
/// Source heads are monotonically ordered Chat entry IDs. No inference or writes here.
pub fn pending(flag: &Flag, head: Option<Uuid>) -> bool {
    flag.enabled && head.is_some_and(|head| flag.after_entry_id.is_none_or(|after| head > after))
}
/// Validate the source owner's recent page against the separately captured head.
pub fn assistant_head(recent: &Value, head: Uuid) -> Result<bool> {
    if recent["conversation"]["lastEntryId"] != json!(head) || recent["head"] != json!(head) {
        return Err("source-changed");
    }
    let row = recent["items"]
        .as_array()
        .and_then(|rows| rows.last())
        .ok_or("invalid-source-response")?;
    if row["entryId"] != json!(head) {
        return Err("source-changed");
    }
    match row["message"]["role"].as_str() {
        Some("assistant") => Ok(true),
        Some("user" | "system") => Ok(false),
        _ => Err("invalid-source-response"),
    }
}

pub fn schema() -> Value {
    json!({"type":"object","properties":{"enabled":{"type":"boolean"},"afterEntryId":{"type":["string","null"],"format":"uuid"}},"required":["enabled","afterEntryId"],"additionalProperties":false})
}
pub fn command_schema() -> Value {
    json!({"type":"object","properties":{"subscriptionId":{"type":"string","format":"uuid"},"expectedRevision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},"enabled":{"type":"boolean"},"afterEntryId":{"type":["string","null"],"format":"uuid"}},"required":["subscriptionId","expectedRevision","enabled","afterEntryId"],"additionalProperties":false})
}
pub fn configure(g: &impl Graph, c: Configure) -> Result<Value> {
    let mut sub = model::subscription(g, c.subscription_id)?;
    sub.revision = model::next(&sub.revision, &c.expected_revision)?;
    Ok(
        json!({"changes":[{"operation":"set-property","item":c.subscription_id,"key":{"id":"rintawa.memory.subscription","version":2},"data":sub},{"operation":"set-property","item":c.subscription_id,"key":{"id":"rintawa.memory.automatic","version":1},"data":{"enabled":c.enabled,"afterEntryId":c.after_entry_id}}]}),
    )
}

pub const POLICY: &str = "rintawa.memory.automatic-policy@1";
pub const POLICY_COMMAND: &str = "rintawa.memory.automatic-policy-author@1";
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Policy {
    target_messages: u32,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigurePolicy {
    pub subscription_id: Uuid,
    pub expected_revision: String,
    pub target_messages: u32,
}
pub fn target(g: &impl Graph, id: Uuid) -> Result<u32> {
    let Some(v) = g.property(id, POLICY)? else {
        return Ok(1);
    };
    let policy: Policy = model::decode(v, "invalid-stored-data")?;
    if !(1..=8).contains(&policy.target_messages) {
        return Err("invalid-stored-data");
    }
    Ok(policy.target_messages)
}
pub fn policy_schema() -> Value {
    json!({"type":"object","properties":{"targetMessages":{"type":"integer","minimum":1,"maximum":8}},"required":["targetMessages"],"additionalProperties":false})
}
pub fn policy_command_schema() -> Value {
    let mut schema = command_schema();
    schema["properties"]
        .as_object_mut()
        .unwrap()
        .remove("enabled");
    schema["properties"]
        .as_object_mut()
        .unwrap()
        .remove("afterEntryId");
    schema["properties"]["targetMessages"] = json!({"type":"integer","minimum":1,"maximum":8});
    schema["required"] = json!(["subscriptionId", "expectedRevision", "targetMessages"]);
    schema
}
pub fn configure_policy(g: &impl Graph, c: ConfigurePolicy) -> Result<Value> {
    if !(1..=8).contains(&c.target_messages) {
        return Err("invalid-settings");
    }
    let mut sub = model::subscription(g, c.subscription_id)?;
    sub.revision = model::next(&sub.revision, &c.expected_revision)?;
    Ok(
        json!({"changes":[{"operation":"set-property","item":c.subscription_id,"key":{"id":"rintawa.memory.subscription","version":2},"data":sub},{"operation":"set-property","item":c.subscription_id,"key":{"id":"rintawa.memory.automatic-policy","version":1},"data":{"targetMessages":c.target_messages}}]}),
    )
}
/// A capacity-bounded window is allowed through to avoid starving large messages.
pub fn ready(available: usize, complete: bool, target: u32) -> bool {
    available >= target as usize || !complete
}

/// Pause the scan cursor while an automatic operation owns the single slot.
/// Manual processing is not subject to that slot.
pub fn scan_due(now: u64, scan_at: &mut u64, automatic_pending: bool) -> bool {
    if automatic_pending || now < *scan_at {
        return false;
    }
    *scan_at = now.saturating_add(1000);
    true
}

/// Prepare a durable claim only for an eligible, already validated window.
pub fn claim(
    subscription_id: Uuid,
    sub: &model::Subscription,
    head: Uuid,
    window: &model::Window,
    target: u32,
) -> Option<Configure> {
    (!window.items.is_empty() && ready(window.items.len(), window.complete, target)).then(|| {
        Configure {
            subscription_id,
            expected_revision: sub.revision.clone(),
            enabled: true,
            after_entry_id: Some(head),
        }
    })
}

/// Non-authoritative short-window observation. Expire even at an unchanged head,
/// since a message edit can change the byte-limited window without moving the head.
#[derive(Clone)]
pub struct Observation {
    head: Uuid,
    revision: String,
    expires: u64,
}
impl Observation {
    pub fn new(head: Uuid, revision: String, now: u64) -> Self {
        Self {
            head,
            revision,
            expires: now.saturating_add(30_000),
        }
    }
    pub fn matches(&self, head: Uuid, revision: &str, now: u64) -> bool {
        self.head == head && self.revision == revision && now < self.expires
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    struct Store(BTreeMap<(Uuid, String), Value>);
    impl Graph for Store {
        fn item(&self, _: Uuid) -> Result<Option<Value>> {
            Ok(Some(json!({"kind":"object"})))
        }
        fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
            Ok(self.0.get(&(id, key.into())).cloned())
        }
        fn page(&self, _: &str, _: Option<Uuid>) -> Result<Vec<Uuid>> {
            Ok(vec![])
        }
    }
    #[test]
    fn opt_in_is_absent_by_default_and_revisions_guard_disable() {
        let id = Uuid::from_u128(1);
        let sub = model::Subscription::new(Uuid::from_u128(2), Uuid::from_u128(3));
        let mut g = Store(BTreeMap::from([(
            (id, model::SUBSCRIPTION.into()),
            json!(sub.clone()),
        )]));
        assert!(!enabled(&g, id).unwrap());
        let tx = configure(
            &g,
            Configure {
                subscription_id: id,
                expected_revision: "1".into(),
                enabled: true,
                after_entry_id: None,
            },
        )
        .unwrap();
        assert_eq!(tx["changes"].as_array().unwrap().len(), 2);
        assert_eq!(tx["changes"][0]["data"]["lastEntryId"], Value::Null);
        for c in tx["changes"].as_array().unwrap() {
            g.0.insert(
                (
                    id,
                    format!(
                        "{}@{}",
                        c["key"]["id"].as_str().unwrap(),
                        c["key"]["version"]
                    ),
                ),
                c["data"].clone(),
            );
        }
        assert!(enabled(&g, id).unwrap());
        assert_eq!(
            configure(
                &g,
                Configure {
                    subscription_id: id,
                    expected_revision: "1".into(),
                    enabled: false,
                    after_entry_id: None
                }
            ),
            Err("revision-conflict")
        );
        let tx = configure(
            &g,
            Configure {
                subscription_id: id,
                expected_revision: "2".into(),
                enabled: false,
                after_entry_id: None,
            },
        )
        .unwrap();
        assert_eq!(tx["changes"][0]["data"]["revision"], "3");
        assert_eq!(tx["changes"][1]["data"]["enabled"], false);
    }
    #[test]
    fn malformed_flag_is_not_silently_disabled() {
        let id = Uuid::from_u128(1);
        let g = Store(BTreeMap::from([(
            (id, STATE.into()),
            json!({"enabled":true,"extra":1}),
        )]));
        assert_eq!(enabled(&g, id), Err("invalid-stored-data"));
    }
    #[test]
    fn target_policy_defaults_and_save_does_not_enable_or_consume() {
        let id = Uuid::from_u128(1);
        let sub = model::Subscription::new(Uuid::from_u128(2), Uuid::from_u128(3));
        let mut g = Store(BTreeMap::from([(
            (id, model::SUBSCRIPTION.into()),
            json!(sub),
        )]));
        assert_eq!(target(&g, id), Ok(1));
        for n in [0, 9] {
            assert_eq!(
                configure_policy(
                    &g,
                    ConfigurePolicy {
                        subscription_id: id,
                        expected_revision: "1".into(),
                        target_messages: n
                    }
                ),
                Err("invalid-settings")
            );
        }
        let tx = configure_policy(
            &g,
            ConfigurePolicy {
                subscription_id: id,
                expected_revision: "1".into(),
                target_messages: 4,
            },
        )
        .unwrap();
        assert_eq!(tx["changes"].as_array().unwrap().len(), 2);
        for c in tx["changes"].as_array().unwrap() {
            g.0.insert(
                (
                    id,
                    format!(
                        "{}@{}",
                        c["key"]["id"].as_str().unwrap(),
                        c["key"]["version"]
                    ),
                ),
                c["data"].clone(),
            );
        }
        assert_eq!(target(&g, id), Ok(4));
        assert!(!enabled(&g, id).unwrap());
        assert_eq!(model::subscription(&g, id).unwrap().last_entry_id, None);
        assert_eq!(
            configure_policy(
                &g,
                ConfigurePolicy {
                    subscription_id: id,
                    expected_revision: "1".into(),
                    target_messages: 8
                }
            ),
            Err("revision-conflict")
        );
    }
    #[test]
    fn partial_batch_waits_but_capacity_bound_does_not_starve() {
        assert!(!ready(3, true, 4));
        assert!(ready(4, true, 4));
        assert!(ready(3, false, 8));
        assert!(ready(8, false, 8));
    }
    #[test]
    fn short_window_has_no_claim_and_eligible_window_guards_revision() {
        let id = Uuid::from_u128(1);
        let sub = model::Subscription::new(Uuid::from_u128(2), Uuid::from_u128(3));
        let head = Uuid::from_u128(3);
        let mut w = model::Window {
            format: model::FORMAT.into(),
            conversation_id: sub.conversation_id,
            head_entry_id: Some(head),
            items: (1..=3)
                .map(|n| model::Entry {
                    entry_id: Uuid::from_u128(n),
                    message_id: Uuid::from_u128(n + 100),
                    message: model::Message {
                        revision: "1".into(),
                        role: model::Role::Assistant,
                        text: "reply".into(),
                        attachments: vec![],
                    },
                    attribution: None,
                })
                .collect(),
            next_entry_id: Some(Uuid::from_u128(3)),
            complete: true,
        };
        let cap = model::SourceState {
            format: model::FORMAT.into(),
            conversation_id: sub.conversation_id,
            head_entry_id: Some(head),
        };
        w.validate(&cap, &sub).unwrap();
        assert!(claim(id, &sub, head, &w, 4).is_none());
        assert!(claim(id, &sub, head, &w, 3).is_some());
        let head = Uuid::from_u128(20);
        w.complete = false;
        w.head_entry_id = Some(head);
        let cap = model::SourceState {
            head_entry_id: Some(head),
            ..cap
        };
        w.validate(&cap, &sub).unwrap();
        let c = claim(id, &sub, head, &w, 8).unwrap();
        assert_eq!(c.subscription_id, id);
        assert_eq!(c.expected_revision, sub.revision);
        assert_eq!(c.after_entry_id, Some(head));
        assert!(c.enabled);
    }

    #[test]
    fn scan_waits_for_single_automatic_slot_without_consuming_cursor_time() {
        let mut at = 0;
        assert!(scan_due(0, &mut at, false));
        assert!(!scan_due(999, &mut at, false));
        assert!(!scan_due(2000, &mut at, true));
        assert!(!scan_due(3000, &mut at, true));
        assert_eq!(at, 1000);
        assert!(scan_due(3000, &mut at, false));
        assert_eq!(at, 4000);
    }

    #[test]
    fn observation_is_invalidated_by_head_revision_or_expiration() {
        let head = Uuid::from_u128(20);
        let observation = Observation::new(head, "1".into(), 100);
        assert!(observation.matches(head, "1", 101));
        assert!(!observation.matches(Uuid::from_u128(21), "1", 101));
        assert!(!observation.matches(head, "2", 101));
        assert!(!observation.matches(head, "1", 30_100));
    }

    #[test]
    fn malformed_policy_does_not_fall_back_to_default() {
        let id = Uuid::from_u128(1);
        for value in [
            json!({"targetMessages":9}),
            json!({"targetMessages":1.5}),
            json!({"targetMessages":4,"extra":true}),
        ] {
            let g = Store(BTreeMap::from([((id, POLICY.into()), value)]));
            assert_eq!(target(&g, id), Err("invalid-stored-data"));
        }
    }
}

#[cfg(test)]
mod cursor_tests {
    use super::*;
    #[test]
    fn boundary_is_required_and_not_silently_migrated() {
        assert!(model::decode::<Flag>(json!({"enabled":true}), "invalid-stored-data").is_err());
        assert!(
            model::decode::<Flag>(
                json!({"enabled":true,"afterEntryId":"00000000000000000000000000000001"}),
                "invalid-stored-data"
            )
            .is_err()
        );
        assert!(
            model::decode::<Flag>(
                json!({"enabled":true,"afterEntryId":null}),
                "invalid-stored-data"
            )
            .is_ok()
        );
    }
    #[test]
    fn enabled_boundary_survives_restart_and_claim_never_replays_head() {
        let old = Uuid::from_u128(1);
        let new = Uuid::from_u128(2);
        let initial = Flag {
            enabled: true,
            after_entry_id: Some(old),
        };
        assert!(!pending(&initial, Some(old)));
        assert!(!pending(&initial, None));
        assert!(pending(&initial, Some(new)));
        // These are precisely the persisted bytes read after restarting/importing.
        let claimed: Flag = model::decode(
            json!({"enabled":true,"afterEntryId":new}),
            "invalid-stored-data",
        )
        .unwrap();
        assert!(!pending(&claimed, Some(new)));
        assert!(!pending(
            &Flag {
                enabled: false,
                after_entry_id: Some(old)
            },
            Some(new)
        ));
    }
    #[test]
    fn user_messages_group_sources_and_racing_pages_do_not_trigger() {
        let head = Uuid::from_u128(2);
        let mut recent = json!({"conversation":{"lastEntryId":head},"head":head,"items":[{"entryId":head,"message":{"role":"user"}}]});
        assert_eq!(assistant_head(&recent, head), Ok(false));
        recent["items"][0]["message"]["role"] = json!("assistant");
        assert_eq!(assistant_head(&recent, head), Ok(true));
        recent["head"] = json!(Uuid::from_u128(3));
        assert_eq!(assistant_head(&recent, head), Err("source-changed"));
    }
}
