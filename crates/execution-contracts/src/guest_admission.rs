//! Included by domain guests so Host/WIT types stay local to their component.
use super::{runtime_context, world_data, world_registration, world_system_snapshot};
use rintawa_execution_contracts as x;
use serde_json::Value;
pub const ITEM: &str = "d855f299-69ac-44a6-85b3-60145af62bdd";
pub fn key(namespace: &str) -> String {
    format!("{namespace}.admission@1")
}
pub fn command(namespace: &str) -> String {
    format!("{namespace}.configure-admission@1")
}
pub fn register(namespace: &str) {
    let id = format!("{namespace}.admission");
    world_registration::register_world_schema(
        &id,
        1,
        world_registration::SchemaKind::Property,
        world_registration::SchemaOwnership::Exclusive,
        &x::acl_schema().to_string(),
    )
    .expect("admission property");
    world_registration::register_world_schema(
        &format!("{namespace}.configure-admission"),
        1,
        world_registration::SchemaKind::Command,
        world_registration::SchemaOwnership::Exclusive,
        &x::configuration_command_schema(x::acl_schema()).to_string(),
    )
    .expect("admission command");
}
pub fn permits(namespace: &str, caller: &runtime_context::Principal, operation: &str) -> bool {
    let Ok(context) = runtime_context::current() else {
        return false;
    };
    if context.world_id.is_none() {
        return false;
    }
    let Ok(Some(raw)) = world_data::load_property(ITEM, &key(namespace)) else {
        return false;
    };
    let Ok(v) = x::decode::<Value>(raw.as_bytes()) else {
        return false;
    };
    let Ok(acl) = serde_json::from_value::<x::Acl>(v["data"].clone()) else {
        return false;
    };
    acl.validate().is_ok()
        && acl.permits(
            &x::Subject {
                instance_id: caller.instance_id.clone(),
                component_id: caller.component_id.clone(),
            },
            operation,
        )
}
pub fn evaluate(namespace: &str, envelope: &Value) -> Result<Option<Value>, &'static str> {
    if envelope["schema"] != command(namespace) {
        return Ok(None);
    }
    let set: x::Configure =
        serde_json::from_value(envelope["payload"].clone()).map_err(|_| "invalid-command")?;
    if set.item_id.to_string() != ITEM {
        return Err("invalid-admission-object");
    }
    let item = world_system_snapshot::load_item(ITEM).map_err(|_| "snapshot-unavailable")?;
    if let Some(raw) = &item
        && x::decode::<Value>(raw.as_bytes())?["kind"] != "object"
    {
        return Err("invalid-admission-object");
    }
    let exists = item.is_some();
    let current = world_system_snapshot::load_property(ITEM, &key(namespace))
        .map_err(|_| "snapshot-unavailable")?
        .map(|s| x::decode::<Value>(s.as_bytes()).map(|v| v["data"].clone()))
        .transpose()?;
    x::configure_changes(
        &key(namespace),
        &envelope["origin"],
        &set,
        current.as_ref(),
        exists,
        |v| {
            serde_json::from_value::<x::Acl>(v.clone())
                .map_err(|_| "invalid-admission")?
                .validate()
        },
    )
    .map(Some)
}
