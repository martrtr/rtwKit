//! World-owned default enrollment; initializes missing character state and sources.
use crate::{
    automatic, cognition, extraction,
    model::{self, Graph, Result, SourceState, Subscription},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const POLICY: &str = "rintawa.memory.enrollment-policy@2";
pub const CONFIGURE: &str = "rintawa.memory.enrollment-author@2";
pub const ENROLL: &str = "rintawa.memory.enroll-pair@2";
pub const ROOT: Uuid = Uuid::from_u128(0xd855f29969ac44a685b360145af62bdd);
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub revision: String,
    pub enabled: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Configure {
    pub expected_revision: Option<String>,
    pub enabled: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Enroll {
    pub subscription_id: Uuid,
    pub observer_id: Uuid,
    pub conversation_id: Uuid,
    pub expected_policy_revision: String,
    pub captured: SourceState,
    pub after_entry_id: Option<Uuid>,
}
pub fn policy(g: &impl Graph) -> Result<Option<Policy>> {
    let Some(v) = g.property(ROOT, POLICY)? else {
        return Ok(None);
    };
    let p: Policy = model::decode(v, "invalid-stored-data")?;
    if model::revision(&p.revision).is_none() {
        return Err("invalid-stored-data");
    }
    Ok(Some(p))
}
pub fn inspect(g: &impl Graph) -> Result<Value> {
    let p = policy(g)?;
    Ok(
        json!({"revision":p.as_ref().map(|p|&p.revision),"enabled":p.as_ref().is_some_and(|p|p.enabled)}),
    )
}
pub fn configure(g: &impl Graph, c: Configure) -> Result<Value> {
    let old = policy(g)?;
    if old.as_ref().map(|p| &p.revision) != c.expected_revision.as_ref() {
        return Err("revision-conflict");
    }
    let revision = match old {
        Some(p) => model::next(&p.revision, &p.revision)?,
        None => "1".into(),
    };
    let mut changes = Vec::new();
    match g.item(ROOT)? {
        None => changes.push(json!({"operation":"create-object","id":ROOT})),
        Some(row) if row["kind"] != "object" => return Err("invalid-stored-data"),
        Some(_) => {}
    }
    changes.push(model::set(
        ROOT,
        POLICY,
        Policy {
            revision,
            enabled: c.enabled,
        },
    ));
    Ok(json!({"changes":changes}))
}
pub fn enroll(g: &impl Graph, c: Enroll) -> Result<Value> {
    let p = policy(g)?
        .filter(|v| v.enabled)
        .ok_or("enrollment-disabled")?;
    if p.revision != c.expected_policy_revision {
        return Err("revision-conflict");
    }
    let mut sub = Subscription::new(c.observer_id, c.conversation_id);
    sub.last_entry_id = c.after_entry_id;
    c.captured.validate(&sub)?;
    // Reuse the owner's existing snapshot uniqueness check; never mutate a
    // previously configured pair, including a paused one.
    let mut tx = model::create_subscription(g, c.subscription_id, sub)?;
    tx["changes"].as_array_mut().unwrap().extend([
        model::set(
            c.subscription_id,
            extraction::STATE,
            extraction::State {
                settings: extraction::Settings {
                    enabled: true,
                    ..Default::default()
                },
                recent_ids: vec![],
            },
        ),
        model::set(c.subscription_id, model::NARRATION, json!({"enabled":true})),
        model::set(
            c.subscription_id,
            automatic::STATE,
            automatic::Flag {
                enabled: true,
                after_entry_id: c.captured.head_entry_id,
            },
        ),
        model::set(
            c.subscription_id,
            automatic::POLICY,
            json!({"targetMessages":8}),
        ),
    ]);
    if g.property(c.observer_id, cognition::STATE)?.is_none() {
        tx["changes"].as_array_mut().unwrap().push(model::set(
            c.observer_id,
            cognition::STATE,
            cognition::State {
                revision: "1".into(),
                enabled: true,
                value: cognition::Cognition::default(),
            },
        ));
    }
    Ok(tx)
}
fn obj(properties: Value) -> Value {
    let required: Vec<_> = properties.as_object().unwrap().keys().cloned().collect();
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}
fn rev() -> Value {
    json!({"type":"string","pattern":"^[1-9][0-9]{0,19}$"})
}
fn id() -> Value {
    json!({"type":"string","format":"uuid"})
}
pub fn policy_schema() -> Value {
    obj(json!({"revision":rev(),"enabled":{"type":"boolean"}}))
}
pub fn configure_schema() -> Value {
    obj(json!({"expectedRevision":{"oneOf":[rev(),{"type":"null"}]},"enabled":{"type":"boolean"}}))
}
pub fn enroll_schema() -> Value {
    obj(
        json!({"subscriptionId":id(),"observerId":id(),"conversationId":id(),"expectedPolicyRevision":rev(),
          "afterEntryId":{"oneOf":[id(),{"type":"null"}]}, "captured":obj(json!({"format":{"const":model::FORMAT},"conversationId":id(),"headEntryId":{"oneOf":[id(),{"type":"null"}]}}))
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Mutation;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Store(BTreeMap<(Uuid, String), Value>);
    impl Graph for Store {
        fn item(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self
                .0
                .keys()
                .any(|(item, _)| *item == id)
                .then(|| json!({"kind":"object"})))
        }
        fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
            Ok(self.0.get(&(id, key.into())).cloned())
        }
        fn page(&self, key: &str, after: Option<Uuid>) -> Result<Vec<Uuid>> {
            Ok(self
                .0
                .keys()
                .filter(|(id, k)| k == key && after.is_none_or(|a| *id > a))
                .map(|(id, _)| *id)
                .take(model::PAGE as usize)
                .collect())
        }
    }
    fn apply(g: &mut Store, tx: Value) {
        for c in tx["changes"].as_array().unwrap() {
            if c["operation"] == "set-property" {
                let id = serde_json::from_value(c["item"].clone()).unwrap();
                let key = format!(
                    "{}@{}",
                    c["key"]["id"].as_str().unwrap(),
                    c["key"]["version"]
                );
                g.0.insert((id, key), c["data"].clone());
            }
        }
    }
    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }
    fn request() -> Enroll {
        Enroll {
            subscription_id: id(1),
            observer_id: id(2),
            conversation_id: id(3),
            expected_policy_revision: "1".into(),
            after_entry_id: None,
            captured: SourceState {
                format: model::FORMAT.into(),
                conversation_id: id(3),
                head_entry_id: Some(id(4)),
            },
        }
    }
    #[test]
    fn discovered_observer_starts_at_first_encounter() {
        let mut g = Store::default();
        let tx = configure(
            &g,
            Configure {
                expected_revision: None,
                enabled: true,
            },
        )
        .unwrap();
        apply(&mut g, tx);
        let mut late = request();
        late.after_entry_id = Some(id(5));
        assert_eq!(enroll(&g, late), Err("source-unavailable"));
        let mut first = request();
        first.after_entry_id = Some(id(3));
        let tx = enroll(&g, first).unwrap();
        apply(&mut g, tx);
        assert_eq!(
            model::subscription(&g, id(1)).unwrap().last_entry_id,
            Some(id(3))
        );
    }

    #[test]
    fn atomic_defaults_only_for_absent_pair_under_current_enabled_policy() {
        let mut g = Store::default();
        assert_eq!(
            inspect(&g).unwrap(),
            json!({"revision":null,"enabled":false})
        );
        assert_eq!(enroll(&g, request()), Err("enrollment-disabled"));
        let tx = configure(
            &g,
            Configure {
                expected_revision: None,
                enabled: true,
            },
        )
        .unwrap();
        apply(&mut g, tx);
        assert_eq!(inspect(&g).unwrap(), json!({"revision":"1","enabled":true}));
        let tx = enroll(&g, request()).unwrap();
        assert_eq!(tx["changes"].as_array().unwrap().len(), 7);
        apply(&mut g, tx);
        let sub = model::subscription(&g, id(1)).unwrap();
        assert!(sub.enabled && sub.last_entry_id.is_none());
        assert_eq!(sub.revision, "1");
        assert!(model::narration_enabled(&g, id(1)).unwrap());
        let state = cognition::state(&g, id(1)).unwrap().unwrap();
        assert!(state.enabled);
        assert_eq!(state.value, cognition::Cognition::default());
        let extraction = extraction::state(&g, id(1)).unwrap();
        assert!(extraction.settings.enabled && extraction.recent_ids.is_empty());
        assert_eq!(automatic::target(&g, id(1)), Ok(8));
        let flag = automatic::state(&g, id(1)).unwrap().unwrap();
        assert!(flag.enabled && flag.after_entry_id == Some(id(4)));
        assert!(!automatic::pending(&flag, Some(id(4))));
        assert!(automatic::pending(&flag, Some(id(5))));
        let tx = model::changes(
            &g,
            Mutation::SetEnabled {
                subscription_id: id(1),
                expected_revision: "1".into(),
                enabled: false,
            },
        )
        .unwrap();
        apply(&mut g, tx);
        let saved = g.0.clone();
        let mut duplicate = request();
        duplicate.subscription_id = id(6);
        assert_eq!(enroll(&g, duplicate), Err("duplicate-subscription"));
        assert_eq!(g.0, saved);
        let tx = configure(
            &g,
            Configure {
                expected_revision: Some("1".into()),
                enabled: false,
            },
        )
        .unwrap();
        apply(&mut g, tx);
        assert_eq!(enroll(&g, request()), Err("enrollment-disabled"));
        let tx = configure(
            &g,
            Configure {
                expected_revision: Some("2".into()),
                enabled: true,
            },
        )
        .unwrap();
        apply(&mut g, tx);
        assert_eq!(enroll(&g, request()), Err("revision-conflict"));
        assert!(!model::subscription(&g, id(1)).unwrap().enabled);
        let mut branch = request();
        branch.subscription_id = id(7);
        branch.conversation_id = id(8);
        branch.captured.conversation_id = id(8);
        branch.expected_policy_revision = "3".into();
        let tx = enroll(&g, branch).unwrap();
        apply(&mut g, tx);
        assert!(model::subscription(&g, id(7)).unwrap().enabled);
        assert!(!model::subscription(&g, id(1)).unwrap().enabled);
    }
}
