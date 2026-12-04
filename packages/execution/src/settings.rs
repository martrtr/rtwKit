//! Narrow authoring operation: preserve every profile field except its deadline.
use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
pub const POINT: &str = "rintawa/execution-settings/v1";
pub const COMMAND: &str = "rintawa.execution.set-deadline@1";
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetDeadline {
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    pub profile_id: Uuid,
    pub expected_revision: String,
    pub deadline_millis: u32,
}
pub fn editor(owner_instance: &str, caller_instance: &str, component: &str) -> bool {
    owner_instance == caller_instance && component == "settings"
}
pub fn update(current: &x::Profile, set: &SetDeadline) -> Result<x::Profile, &'static str> {
    current.validate()?;
    if current.revision != set.expected_revision {
        return Err("stale-context");
    }
    let mut next = current.clone();
    next.revision = x::decimal(&current.revision)
        .and_then(|n| n.checked_add(1))
        .ok_or("revision-exhausted")?
        .to_string();
    next.limits.deadline_millis = set.deadline_millis;
    next.validate()?;
    Ok(next)
}
pub fn schema() -> Value {
    json!({"type":"object","properties":{"profileId":{"type":"string","format":"uuid"},"expectedRevision":{"type":"string","pattern":"^[1-9][0-9]*$"},"deadlineMillis":{"type":"integer","minimum":1,"maximum":x::MAX_DEADLINE_MILLIS}},"required":["profileId","expectedRevision","deadlineMillis"],"additionalProperties":false})
}
#[cfg(test)]
mod tests {
    use super::*;
    fn profile() -> x::Profile {
        x::Profile {
            revision: "1".into(),
            policy: x::Binding {
                instance_id: "policy".into(),
                component_id: "backend".into(),
                point: "example/policy/v1".into(),
                contract: x::Contract {
                    id: "example.policy".into(),
                    version: 1,
                },
            },
            bindings: vec![],
            limits: x::Limits::default(),
        }
    }
    #[test]
    fn deadline_edit_is_guarded_and_preserves_other_limits_and_bindings() {
        let current = profile();
        let mut set = SetDeadline {
            profile_id: Uuid::nil(),
            expected_revision: "1".into(),
            deadline_millis: 900000,
        };
        let next = update(&current, &set).unwrap();
        let mut actual = json!(next);
        let mut expected = json!(current);
        assert_eq!(actual["revision"], "2");
        assert_eq!(actual["limits"]["deadlineMillis"], 900000);
        actual.as_object_mut().unwrap().remove("revision");
        expected.as_object_mut().unwrap().remove("revision");
        actual["limits"]["deadlineMillis"] = expected["limits"]["deadlineMillis"].clone();
        assert_eq!(actual, expected);
        set.expected_revision = "0".into();
        assert!(update(&current, &set).is_err());
        set.expected_revision = "1".into();
        set.deadline_millis = 900001;
        assert!(update(&current, &set).is_err());
        set.deadline_millis = 0;
        assert!(update(&current, &set).is_err());
    }
    #[test]
    fn only_the_same_instances_settings_component_is_an_editor() {
        assert!(editor("owner", "owner", "settings"));
        assert!(!editor("owner", "foreign", "settings"));
        assert!(!editor("owner", "owner", "backend"));
    }
}
