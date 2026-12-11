use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Subject {
    pub instance_id: String,
    pub component_id: String,
}
impl Subject {
    pub fn valid(&self) -> bool {
        !self.instance_id.is_empty()
            && self.instance_id.len() <= 256
            && !self.component_id.is_empty()
            && self.component_id.len() <= 256
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Admission {
    pub subject: Subject,
    pub operations: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Acl {
    pub revision: String,
    pub entries: Vec<Admission>,
}
impl Acl {
    pub fn validate(&self) -> Result<(), &'static str> {
        if crate::decimal(&self.revision).is_none_or(|v| v == 0) || self.entries.len() > 64 {
            return Err("invalid-admission");
        }
        let mut subjects = HashSet::new();
        for entry in &self.entries {
            if !entry.subject.valid()
                || !subjects.insert((&entry.subject.instance_id, &entry.subject.component_id))
                || !valid_operations(&entry.operations)
            {
                return Err("invalid-admission");
            }
        }
        crate::encode(self)?;
        Ok(())
    }
    /// Caller activation/scope must additionally be attested by Host at ingress.
    pub fn permits(&self, subject: &Subject, operation: &str) -> bool {
        self.entries
            .iter()
            .any(|e| e.subject == *subject && e.operations.iter().any(|o| o == operation))
    }
}
fn valid_operations(ops: &[String]) -> bool {
    let mut seen = HashSet::new();
    !ops.is_empty() && ops.len() <= 32 && ops.iter().all(|o| crate::identifier(o) && seen.insert(o))
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contract {
    pub id: String,
    pub version: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub instance_id: String,
    pub component_id: String,
    pub point: String,
    pub contract: Contract,
}
impl Binding {
    pub fn valid(&self) -> bool {
        Subject {
            instance_id: self.instance_id.clone(),
            component_id: self.component_id.clone(),
        }
        .valid()
            && !self.point.is_empty()
            && self.point.len() <= 256
            && self.point.split('/').count() <= 5
            && self.point.split('/').all(|s| {
                crate::identifier(s) && s.as_bytes()[0].is_ascii_alphanumeric() && !s.contains("..")
            })
            && crate::schema(&format!("{}@{}", self.contract.id, self.contract.version))
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effect {
    Read,
    Effect,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CallBinding {
    pub key: String,
    pub target: Binding,
    pub operations: Vec<String>,
    pub effect: Effect,
    pub input_schema: String,
    pub output_schema: String,
}
pub const MAX_STEPS: u32 = 1024;
pub const MAX_DEADLINE_MILLIS: u32 = 900_000;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    pub steps: u32,
    pub batch: u32,
    pub retained_bytes: u32,
    pub progress_bytes: u32,
    pub deadline_millis: u32,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            steps: 64,
            batch: 8,
            retained_bytes: 1024 * 1024,
            progress_bytes: 256 * 1024,
            deadline_millis: 120_000,
        }
    }
}
impl Limits {
    pub fn valid(&self) -> bool {
        self.steps > 0
            && self.steps <= MAX_STEPS
            && self.batch > 0
            && self.batch <= 8
            && self.retained_bytes > 0
            && self.retained_bytes <= 1024 * 1024
            && self.progress_bytes > 0
            && self.progress_bytes <= 256 * 1024
            && self.progress_bytes <= self.retained_bytes
            && self.deadline_millis > 0
            && self.deadline_millis <= MAX_DEADLINE_MILLIS
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub revision: String,
    pub policy: Binding,
    pub bindings: Vec<CallBinding>,
    pub limits: Limits,
}
impl Profile {
    pub fn validate(&self) -> Result<(), &'static str> {
        if crate::decimal(&self.revision).is_none_or(|v| v == 0)
            || !self.policy.valid()
            || self.bindings.len() > 64
            || !self.limits.valid()
        {
            return Err("invalid-profile");
        }
        let mut keys = HashSet::new();
        for b in &self.bindings {
            if !crate::identifier(&b.key)
                || !keys.insert(&b.key)
                || !b.target.valid()
                || !valid_operations(&b.operations)
                || !crate::schema(&b.input_schema)
                || !crate::schema(&b.output_schema)
            {
                return Err("invalid-profile");
            }
        }
        crate::encode(self)?;
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Configure {
    #[serde(deserialize_with = "crate::codec::canonical_uuid")]
    pub item_id: uuid::Uuid,
    #[serde(deserialize_with = "crate::required_option")]
    pub expected_revision: Option<String>,
    pub config: serde_json::Value,
}
/// A configuration command is an owner System operation, admitted only through
/// the Host's administrative ingress. An installed editor has no implicit grant.
pub fn configure_changes(
    key: &str,
    origin: &serde_json::Value,
    set: &Configure,
    current: Option<&serde_json::Value>,
    exists: bool,
    validate: impl Fn(&serde_json::Value) -> Result<(), &'static str>,
) -> Result<serde_json::Value, &'static str> {
    use serde_json::json;
    if origin != "administrative" {
        return Err("access-denied");
    }
    let revision = current
        .map(|v| v["revision"].as_str().ok_or("invalid-stored-data"))
        .transpose()?;
    if revision != set.expected_revision.as_deref() {
        return Err("stale-context");
    }
    let next = revision
        .map(|s| crate::decimal(s).ok_or("invalid-stored-data"))
        .transpose()?
        .unwrap_or(0)
        .checked_add(1)
        .ok_or("revision-exhausted")?;
    if set.config["revision"].as_str() != Some(next.to_string().as_str()) {
        return Err("invalid-revision");
    }
    validate(&set.config)?;
    let (id, version) = key.rsplit_once('@').ok_or("unsupported-schema")?;
    let version: u32 = version.parse().map_err(|_| "unsupported-schema")?;
    let mut changes = vec![];
    if !exists {
        changes.push(json!({"operation":"create-object","id":set.item_id}));
    }
    changes.push(json!({"operation":"set-property","item":set.item_id,"key":{"id":id,"version":version},"data":set.config}));
    Ok(json!({"changes":changes}))
}

pub fn acl_schema() -> serde_json::Value {
    serde_json::json!({"type":"object","properties":{
        "revision":{"type":"string","pattern":"^[1-9][0-9]*$"},
        "entries":{"type":"array","maxItems":64,"items":{"type":"object","properties":{
            "subject":{"type":"object","properties":{"instanceId":{"type":"string","minLength":1,"maxLength":256},"componentId":{"type":"string","minLength":1,"maxLength":256}},"required":["instanceId","componentId"],"additionalProperties":false},
            "operations":{"type":"array","minItems":1,"maxItems":32,"uniqueItems":true,"items":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[A-Za-z0-9._-]+$"}}
        },"required":["subject","operations"],"additionalProperties":false}}
    },"required":["revision","entries"],"additionalProperties":false})
}
pub fn configuration_command_schema(config: serde_json::Value) -> serde_json::Value {
    serde_json::json!({"type":"object","properties":{
        "itemId":{"type":"string","format":"uuid"},"expectedRevision":{"type":["string","null"]},"config":config
    },"required":["itemId","expectedRevision","config"],"additionalProperties":false})
}

pub fn profile_schema() -> serde_json::Value {
    use serde_json::json;
    let text = json!({"type":"string","minLength":1,"maxLength":256});
    let binding = json!({"type":"object","properties":{
        "instanceId":text,"componentId":text,"point":text,
        "contract":{"type":"object","properties":{"id":text,"version":{"type":"integer","minimum":1,"maximum":4294967295u64}},"required":["id","version"],"additionalProperties":false}
    },"required":["instanceId","componentId","point","contract"],"additionalProperties":false});
    json!({"type":"object","properties":{
        "revision":{"type":"string","pattern":"^[1-9][0-9]*$"},"policy":binding,
        "bindings":{"type":"array","maxItems":64,"items":{"type":"object","properties":{
            "key":{"type":"string","minLength":1,"maxLength":64},"target":binding,
            "operations":{"type":"array","minItems":1,"maxItems":32,"uniqueItems":true,"items":{"type":"string","minLength":1,"maxLength":64}},
            "effect":{"enum":["read","effect"]},"inputSchema":text,"outputSchema":text
        },"required":["key","target","operations","effect","inputSchema","outputSchema"],"additionalProperties":false}},
        "limits":{"type":"object","properties":{
            "steps":{"type":"integer","minimum":1,"maximum":MAX_STEPS},"batch":{"type":"integer","minimum":1,"maximum":8},
            "retainedBytes":{"type":"integer","minimum":1,"maximum":1048576},"progressBytes":{"type":"integer","minimum":1,"maximum":262144},
            "deadlineMillis":{"type":"integer","minimum":1,"maximum":u32::MAX}
        },"required":["steps","batch","retainedBytes","progressBytes","deadlineMillis"],"additionalProperties":false}
    },"required":["revision","policy","bindings","limits"],"additionalProperties":false})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn acl_is_exact_bounded_and_does_not_treat_installation_as_permission() {
        let subject = Subject {
            instance_id: "instance".into(),
            component_id: "backend".into(),
        };
        let mut acl = Acl {
            revision: "1".into(),
            entries: vec![Admission {
                subject: subject.clone(),
                operations: vec!["invoke".into()],
            }],
        };
        acl.validate().unwrap();
        assert!(acl.permits(&subject, "invoke"));
        assert!(!acl.permits(&subject, "describe"));
        let other = Subject {
            instance_id: "replacement".into(),
            component_id: "backend".into(),
        };
        assert!(!acl.permits(&other, "invoke"));
        acl.entries[0].operations.push("*".into());
        assert!(acl.validate().is_err());
    }
}

#[cfg(test)]
mod limit_tests {
    use super::*;
    #[test]
    fn persisted_duration_representation_and_runtime_budget_are_bounded() {
        let mut limits = Limits {
            deadline_millis: MAX_DEADLINE_MILLIS,
            ..Limits::default()
        };
        assert!(limits.valid());
        assert_eq!(
            profile_schema()["properties"]["limits"]["properties"]["deadlineMillis"]["maximum"],
            u32::MAX
        );
        limits.deadline_millis += 1;
        assert!(!limits.valid());
        limits.deadline_millis = 0;
        assert!(!limits.valid());
        assert_eq!(Limits::default().deadline_millis, 120000);
    }
    #[test]
    fn steps_schema_matches_runtime_bound() {
        let mut limits = Limits {
            steps: MAX_STEPS,
            ..Limits::default()
        };
        assert!(limits.valid());
        limits.steps = MAX_STEPS + 1;
        assert!(!limits.valid());
        assert_eq!(
            profile_schema()["properties"]["limits"]["properties"]["steps"]["maximum"],
            MAX_STEPS
        );
    }
}
