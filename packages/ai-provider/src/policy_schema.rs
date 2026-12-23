//! JSON Schemas shared by the guest declarations and portability manifest.
use serde_json::{Value, json};

fn subject_schema() -> Value {
    json!({"type":"object","properties":{"instanceId":{"type":"string","minLength":1,"maxLength":256},
        "componentId":{"type":"string","minLength":1,"maxLength":256}},
        "required":["instanceId","componentId"],"additionalProperties":false})
}
pub fn admission_schema() -> Value {
    let mut schema = rintawa_execution_contracts::acl_schema();
    schema["properties"]["entries"]["items"]["properties"]["target"] = subject_schema();
    schema["properties"]["entries"]["items"]["required"] =
        json!(["target", "subject", "operations"]);
    schema
}
pub fn choice_schema() -> Value {
    json!({"type":["object","null"],"properties":{
        "connectionId":{"type":["string","null"],"format":"uuid"},
        "model":{"type":["string","null"],"maxLength":160}},
        "additionalProperties":false})
}
pub fn defaults_schema() -> Value {
    json!({"type":"object","properties":{"revision":{"type":"string","pattern":"^[1-9][0-9]*$"},
        "entries":{"type":"array","maxItems":64,"items":{"type":"object","properties":{
            "target":subject_schema(),"modelChoice":choice_schema()},
            "required":["target","modelChoice"],"additionalProperties":false}}
    },"required":["revision","entries"],"additionalProperties":false})
}
