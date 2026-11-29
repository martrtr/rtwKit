//! Default Chat execution binding. Generic runner/policy configuration stays data.
use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
pub const KEY: &str = "rintawa.chat.execution@1";
pub const COMMAND: &str = "rintawa.chat.configure-execution@1";
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Execution {
    pub revision: String,
    pub profile_id: Uuid,
    pub input_schema: String,
    pub config: Value,
}
impl Execution {
    pub fn validate(&self) -> Result<(), &'static str> {
        if x::decimal(&self.revision).is_none_or(|n| n == 0)
            || !x::schema(&self.input_schema)
            || !self.config.is_object()
            || x::encode(self)?.len() > 32768
        {
            return Err("invalid-execution-config");
        }
        Ok(())
    }
}
pub fn schema() -> Value {
    json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^[1-9][0-9]{0,19}$"},"profileId":{"type":"string","format":"uuid"},"inputSchema":{"type":"string","maxLength":128},"config":{"type":"object"}},"required":["revision","profileId","inputSchema","config"],"additionalProperties":false})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn config_keeps_policy_opaque_but_validates_public_boundary_and_size() {
        let mut c = Execution {
            revision: "1".into(),
            profile_id: Uuid::nil(),
            input_schema: "example.request@1".into(),
            config: json!({"thirdParty":"policy"}),
        };
        assert!(c.validate().is_ok());
        c.revision = "01".into();
        assert!(c.validate().is_err());
        c.revision = "1".into();
        c.config = json!({"value":"x".repeat(32768)});
        assert!(c.validate().is_err());
    }
}
