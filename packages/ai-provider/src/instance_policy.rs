//! Shared AI World policy. The verified artifact's copies share storage; the
//! endpoint checks an exact target before performing a paid operation.
use super::{Choice, runtime_context, world_data, world_registration, world_system_snapshot};
use crate::policy_schema::{admission_schema, choice_schema, defaults_schema};
use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

pub const ITEM: &str = "d855f299-69ac-44a6-85b3-60145af62bdd";
pub const ADMISSION: &str = "rintawa.ai-provider.admission@2";
pub const DEFAULTS: &str = "rintawa.ai-provider.defaults@1";
pub const CONFIGURE_ADMISSION: &str = "rintawa.ai-provider.configure-admission@2";
pub const CONFIGURE_DEFAULTS: &str = "rintawa.ai-provider.configure-defaults@1";
pub const CONFIGURE_GROUP: &str = "rintawa.ai-provider.configure-group@1";
pub const SET_DEFAULT: &str = "rintawa.ai-provider.set-instance-default@1";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Subject {
    pub instance_id: String,
    pub component_id: String,
}
impl Subject {
    fn valid(&self) -> bool {
        !self.instance_id.is_empty()
            && self.instance_id.len() <= 256
            && !self.component_id.is_empty()
            && self.component_id.len() <= 256
    }
    fn of(p: &runtime_context::Principal) -> Self {
        Self {
            instance_id: p.instance_id.clone(),
            component_id: p.component_id.clone(),
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Grant {
    pub target: Subject,
    pub subject: Subject,
    pub operations: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Acl {
    pub revision: String,
    pub entries: Vec<Grant>,
}
impl Acl {
    pub fn validate(&self) -> Result<(), &'static str> {
        if x::decimal(&self.revision).is_none_or(|n| n == 0) || self.entries.len() > 64 {
            return Err("invalid-admission");
        }
        let mut pairs = HashSet::new();
        for entry in &self.entries {
            let mut ops = HashSet::new();
            if !entry.target.valid()
                || !entry.subject.valid()
                || !pairs.insert((&entry.target, &entry.subject))
                || entry.operations.is_empty()
                || entry.operations.len() > 32
                || !entry
                    .operations
                    .iter()
                    .all(|op| x::identifier(op) && op != "*" && ops.insert(op))
            {
                return Err("invalid-admission");
            }
        }
        x::encode(self).map(|_| ())
    }
    pub fn permits(&self, target: &Subject, subject: &Subject, operation: &str) -> bool {
        self.entries.iter().any(|entry| {
            &entry.target == target
                && &entry.subject == subject
                && entry.operations.iter().any(|op| op == operation)
        })
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DefaultEntry {
    pub target: Subject,
    pub model_choice: Option<Choice>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Defaults {
    pub revision: String,
    pub entries: Vec<DefaultEntry>,
}
impl Defaults {
    pub fn validate(&self) -> Result<(), &'static str> {
        if x::decimal(&self.revision).is_none_or(|n| n == 0) || self.entries.len() > 64 {
            return Err("invalid-defaults");
        }
        let mut targets = HashSet::new();
        for entry in &self.entries {
            if !entry.target.valid()
                || !targets.insert(&entry.target)
                || entry
                    .model_choice
                    .as_ref()
                    .is_some_and(|choice| !choice.valid())
            {
                return Err("invalid-defaults");
            }
        }
        if x::encode(self)?.len() > 64 * 1024 {
            return Err("limit-exceeded");
        }
        Ok(())
    }
    pub fn for_target(&self, target: &Subject) -> Option<&Choice> {
        self.entries
            .iter()
            .find(|entry| &entry.target == target)
            .and_then(|entry| entry.model_choice.as_ref())
    }
}
pub fn register() {
    use world_registration::{SchemaKind as K, SchemaOwnership as O};
    for (key, kind, schema) in [
        (ADMISSION, K::Property, admission_schema()),
        (DEFAULTS, K::Property, defaults_schema()),
        (
            CONFIGURE_ADMISSION,
            K::Command,
            x::configuration_command_schema(admission_schema()),
        ),
        (
            CONFIGURE_DEFAULTS,
            K::Command,
            x::configuration_command_schema(defaults_schema()),
        ),
        (
            CONFIGURE_GROUP,
            K::Command,
            json!({"type":"object","properties":{
            "itemId":{"type":"string","format":"uuid"},
            "expectedAdmissionRevision":{"type":["string","null"]},"expectedDefaultsRevision":{"type":["string","null"]},
            "admission":admission_schema(),"defaults":defaults_schema()},
            "required":["itemId","expectedAdmissionRevision","expectedDefaultsRevision","admission","defaults"],"additionalProperties":false}),
        ),
        (
            SET_DEFAULT,
            K::Command,
            json!({"type":"object","properties":{
            "expectedRevision":{"type":["string","null"]},"modelChoice":choice_schema()},
            "required":["expectedRevision","modelChoice"],"additionalProperties":false}),
        ),
    ] {
        let (id, version) = key.rsplit_once('@').expect("schema key");
        world_registration::register_world_schema(
            id,
            version.parse().expect("version"),
            kind,
            O::SharedArtifactComponent,
            &schema.to_string(),
        )
        .expect("shared AI schema");
    }
}
fn load_live<T: for<'de> Deserialize<'de>>(key: &str) -> Result<Option<T>, &'static str> {
    world_data::load_property(ITEM, key)
        .map_err(|_| "world-unavailable")?
        .map(|raw| {
            x::decode::<Value>(raw.as_bytes()).and_then(|v| x::decode::<T>(&x::encode(&v["data"])?))
        })
        .transpose()
}
fn load_snapshot<T: for<'de> Deserialize<'de>>(key: &str) -> Result<Option<T>, &'static str> {
    world_system_snapshot::load_property(ITEM, key)
        .map_err(|_| "snapshot-unavailable")?
        .map(|raw| {
            x::decode::<Value>(raw.as_bytes()).and_then(|v| x::decode::<T>(&x::encode(&v["data"])?))
        })
        .transpose()
}
pub fn permits(
    target: &runtime_context::Principal,
    caller: &runtime_context::Principal,
    operation: &str,
) -> bool {
    let Ok(Some(acl)) = load_live::<Acl>(ADMISSION) else {
        return false;
    };
    acl.validate().is_ok() && acl.permits(&Subject::of(target), &Subject::of(caller), operation)
}
pub fn own_default(
    target: &runtime_context::Principal,
) -> Result<(Option<String>, Option<Choice>), &'static str> {
    let Some(defaults) = load_live::<Defaults>(DEFAULTS)? else {
        return Ok((None, None));
    };
    defaults.validate()?;
    Ok((
        Some(defaults.revision.clone()),
        defaults.for_target(&Subject::of(target)).cloned(),
    ))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetDefault {
    #[serde(deserialize_with = "x::required_option")]
    expected_revision: Option<String>,
    #[serde(deserialize_with = "x::required_option")]
    model_choice: Option<Choice>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConfigureGroup {
    #[serde(deserialize_with = "x::codec::canonical_uuid")]
    item_id: uuid::Uuid,
    #[serde(deserialize_with = "x::required_option")]
    expected_admission_revision: Option<String>,
    #[serde(deserialize_with = "x::required_option")]
    expected_defaults_revision: Option<String>,
    admission: Acl,
    defaults: Defaults,
}
fn next_revision(current: Option<&str>, expected: Option<&str>) -> Result<String, &'static str> {
    if current != expected {
        return Err("stale-context");
    }
    current
        .map(|v| x::decimal(v).ok_or("invalid-stored-data"))
        .transpose()?
        .unwrap_or(0)
        .checked_add(1)
        .map(|n| n.to_string())
        .ok_or("revision-exhausted")
}
fn changes(exists: bool, values: &[(&str, Value)]) -> Value {
    let mut all = Vec::with_capacity(values.len() + 1);
    if !exists {
        all.push(json!({"operation":"create-object","id":ITEM}));
    }
    for (key, data) in values {
        let (id, version) = key.rsplit_once('@').expect("schema key");
        all.push(json!({"operation":"set-property","item":ITEM,
            "key":{"id":id,"version":version.parse::<u32>().expect("version")},"data":data}));
    }
    json!({"changes":all})
}
pub fn evaluate(envelope: &Value) -> Result<Option<Value>, &'static str> {
    let schema = envelope["schema"].as_str().ok_or("invalid-command")?;
    if ![
        CONFIGURE_ADMISSION,
        CONFIGURE_DEFAULTS,
        CONFIGURE_GROUP,
        SET_DEFAULT,
    ]
    .contains(&schema)
    {
        return Ok(None);
    }
    let item = world_system_snapshot::load_item(ITEM).map_err(|_| "snapshot-unavailable")?;
    if let Some(raw) = &item
        && x::decode::<Value>(raw.as_bytes())?["kind"] != "object"
    {
        return Err("invalid-admission-object");
    }
    let exists = item.is_some();
    let admin = envelope["origin"] == "administrative";
    let payload = &envelope["payload"];
    let value = match schema {
        CONFIGURE_ADMISSION | CONFIGURE_DEFAULTS => {
            if !admin {
                return Err("access-denied");
            }
            let set: x::Configure =
                serde_json::from_value(payload.clone()).map_err(|_| "invalid-command")?;
            if set.item_id.to_string() != ITEM {
                return Err("invalid-admission-object");
            }
            if schema == CONFIGURE_ADMISSION {
                let current = load_snapshot::<Acl>(ADMISSION)?;
                if let Some(stored) = current.as_ref() {
                    stored.validate().map_err(|_| "invalid-stored-data")?;
                }
                if set.config["revision"].as_str()
                    != Some(
                        next_revision(
                            current.as_ref().map(|v| v.revision.as_str()),
                            set.expected_revision.as_deref(),
                        )?
                        .as_str(),
                    )
                {
                    return Err("invalid-revision");
                }
                let proposed: Acl =
                    serde_json::from_value(set.config).map_err(|_| "invalid-admission")?;
                proposed.validate()?;
                changes(exists, &[(ADMISSION, json!(proposed))])
            } else {
                let current = load_snapshot::<Defaults>(DEFAULTS)?;
                if let Some(stored) = current.as_ref() {
                    stored.validate().map_err(|_| "invalid-stored-data")?;
                }
                if set.config["revision"].as_str()
                    != Some(
                        next_revision(
                            current.as_ref().map(|v| v.revision.as_str()),
                            set.expected_revision.as_deref(),
                        )?
                        .as_str(),
                    )
                {
                    return Err("invalid-revision");
                }
                let proposed: Defaults =
                    serde_json::from_value(set.config).map_err(|_| "invalid-defaults")?;
                proposed.validate()?;
                changes(exists, &[(DEFAULTS, json!(proposed))])
            }
        }
        CONFIGURE_GROUP => {
            if !admin {
                return Err("access-denied");
            }
            let set: ConfigureGroup =
                serde_json::from_value(payload.clone()).map_err(|_| "invalid-command")?;
            if set.item_id.to_string() != ITEM {
                return Err("invalid-admission-object");
            }
            let admission = load_snapshot::<Acl>(ADMISSION)?;
            let defaults = load_snapshot::<Defaults>(DEFAULTS)?;
            if let Some(stored) = admission.as_ref() {
                stored.validate().map_err(|_| "invalid-stored-data")?;
            }
            if let Some(stored) = defaults.as_ref() {
                stored.validate().map_err(|_| "invalid-stored-data")?;
            }
            if set.admission.revision
                != next_revision(
                    admission.as_ref().map(|v| v.revision.as_str()),
                    set.expected_admission_revision.as_deref(),
                )?
                || set.defaults.revision
                    != next_revision(
                        defaults.as_ref().map(|v| v.revision.as_str()),
                        set.expected_defaults_revision.as_deref(),
                    )?
            {
                return Err("invalid-revision");
            }
            set.admission.validate()?;
            set.defaults.validate()?;
            changes(
                exists,
                &[
                    (ADMISSION, json!(set.admission)),
                    (DEFAULTS, json!(set.defaults)),
                ],
            )
        }
        SET_DEFAULT => {
            if admin || envelope["origin"] != "system" {
                return Err("access-denied");
            }
            let context = runtime_context::current().map_err(|_| "access-not-active")?;
            if context.world_id.is_none() || context.principal.component_id != "backend" {
                return Err("access-denied");
            }
            let set: SetDefault =
                serde_json::from_value(payload.clone()).map_err(|_| "invalid-command")?;
            if set
                .model_choice
                .as_ref()
                .is_some_and(|choice| !choice.valid())
            {
                return Err("invalid-defaults");
            }
            let current = load_snapshot::<Defaults>(DEFAULTS)?;
            if let Some(stored) = current.as_ref() {
                stored.validate().map_err(|_| "invalid-stored-data")?;
            }
            let revision = next_revision(
                current.as_ref().map(|v| v.revision.as_str()),
                set.expected_revision.as_deref(),
            )?;
            let mut entries = current.map(|v| v.entries).unwrap_or_default();
            let target = Subject::of(&context.principal);
            entries.retain(|entry| entry.target != target);
            if let Some(choice) = set.model_choice {
                entries.push(DefaultEntry {
                    target,
                    model_choice: Some(choice),
                });
            }
            let next = Defaults { revision, entries };
            next.validate()?;
            changes(exists, &[(DEFAULTS, json!(next))])
        }
        _ => unreachable!(),
    };
    Ok(Some(value))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn acl_addresses_one_target_even_in_shared_data() {
        let a = Subject {
            instance_id: "a".into(),
            component_id: "backend".into(),
        };
        let b = Subject {
            instance_id: "b".into(),
            component_id: "backend".into(),
        };
        let caller = Subject {
            instance_id: "runner".into(),
            component_id: "backend".into(),
        };
        let acl = Acl {
            revision: "1".into(),
            entries: vec![Grant {
                target: a.clone(),
                subject: caller.clone(),
                operations: vec!["generate".into()],
            }],
        };
        acl.validate().unwrap();
        assert!(acl.permits(&a, &caller, "generate"));
        assert!(!acl.permits(&b, &caller, "generate"));
        let mut malformed = json!(acl);
        malformed["entries"][0]
            .as_object_mut()
            .unwrap()
            .remove("target");
        assert!(serde_json::from_value::<Acl>(malformed).is_err());
    }
    #[test]
    fn stale_group_revision_rejects_before_a_change_set() {
        assert_eq!(next_revision(Some("2"), Some("1")), Err("stale-context"));
        assert_eq!(next_revision(None, None), Ok("1".into()));
    }
}
