//! Reuse validation of exactly unchanged owner data, never a stale World read.
use rintawa_execution_contracts as x;
use serde_json::Value;
use uuid::Uuid;

pub(crate) fn decode_profile(raw: &str) -> Result<x::Profile, &'static str> {
    let mut value = x::decode::<Value>(raw.as_bytes())?;
    let data = value
        .as_object_mut()
        .and_then(|v| v.remove("data"))
        .ok_or("invalid-profile")?;
    let profile: x::Profile = serde_json::from_value(data).map_err(|_| "invalid-profile")?;
    profile.validate()?;
    Ok(profile)
}

#[derive(Default)]
pub(crate) struct ValidatedRevision {
    // One entry per activated execution service, bounded by the existing
    // profile message limit. Identity and exact serialized data both matter.
    entry: Option<(Uuid, String, String)>,
}
impl ValidatedRevision {
    pub(crate) fn revision(&mut self, id: Uuid, raw: String) -> Result<String, &'static str> {
        if let Some((cached_id, cached_raw, revision)) = &self.entry
            && *cached_id == id
            && *cached_raw == raw
        {
            return Ok(revision.clone());
        }
        // Even a changed profile with the same revision must be fully
        // validated again. Nothing is reused based on revision alone.
        self.entry = None;
        let profile = decode_profile(&raw)?;
        self.entry = Some((id, raw, profile.revision.clone()));
        Ok(profile.revision)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn raw(revision: &str) -> String {
        json!({"data":x::Profile { revision:revision.into(), policy:x::Binding {
            instance_id:"policy".into(),component_id:"backend".into(),point:"example/policy/v1".into(),
            contract:x::Contract{id:"example.policy".into(),version:1}},bindings:vec![],limits:x::Limits::default() }}).to_string()
    }
    #[test]
    fn only_exact_validated_data_and_identity_reuse_validation() {
        let one = Uuid::from_u128(1);
        let two = Uuid::from_u128(2);
        let mut cache = ValidatedRevision::default();
        let first = raw("1");
        assert_eq!(cache.revision(one, first.clone()), Ok("1".into()));
        assert_eq!(cache.revision(one, first.clone()), Ok("1".into()));
        let mut invalid: Value = serde_json::from_str(&first).unwrap();
        invalid["data"]["limits"]["batch"] = json!(0);
        assert_eq!(
            cache.revision(one, invalid.to_string()),
            Err("invalid-profile")
        );
        assert!(cache.entry.is_none());
        assert_eq!(cache.revision(two, first.clone()), Ok("1".into()));
        assert_eq!(cache.entry.as_ref().unwrap().0, two);
        assert_eq!(cache.revision(two, raw("2")), Ok("2".into()));
        assert!(
            cache
                .revision(two, "{\"data\":{},\"data\":{}}".into())
                .is_err()
        );
        assert!(cache.entry.is_none());
    }
}
