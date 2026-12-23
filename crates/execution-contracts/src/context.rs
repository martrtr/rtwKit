//! Generic owner dataflow DTOs; no domain entities or transport access.
use crate as x;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub const SOURCE_INPUT: &str = "rintawa.source.request@1";
pub const SOURCE: &str = "rintawa.source.result@1";
pub const CONTEXT_INPUT: &str = "rintawa.context.request@1";
pub const CONTEXT: &str = "rintawa.context.result@1";
pub const DIRECTION_INPUT: &str = "rintawa.direction.request@1";
pub const DIRECTION: &str = "rintawa.direction.selection@2";
pub const OUTPUT_INPUT: &str = "rintawa.output.request@1";
pub const OUTPUT: &str = "rintawa.output.receipt@1";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Page<T> {
    pub items: Vec<T>,
    #[serde(deserialize_with = "x::required_option")]
    pub next: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Capture {
    pub capture: Value,
    #[serde(deserialize_with = "x::codec::canonical_uuid_page")]
    pub subjects: Page<Uuid>,
    #[serde(deserialize_with = "x::codec::canonical_uuid_page")]
    pub context_refs: Page<Uuid>,
    /// Each page is chronological, starting with the newest page. A non-null
    /// cursor requests the immediately preceding (older) page.
    pub history: Page<Value>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contribution {
    pub id: String,
    pub schema: String,
    pub value: Value,
    pub provenance: Value,
    pub revision: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Collection {
    pub contributions: Vec<Contribution>,
    pub complete: bool,
    #[serde(deserialize_with = "x::required_option")]
    pub omitted_reason: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    pub finish: bool,
    pub continue_after_reply: bool,
    #[serde(deserialize_with = "x::codec::canonical_uuid_option")]
    pub subject: Option<Uuid>,
    pub attribution: Value,
    pub instruction: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn source_pages_and_selection_reject_uuid_aliases_and_missing_nullable_subject() {
        let alias = "00000000000000000000000000000001";
        let canonical = "00000000-0000-0000-0000-000000000001";
        let mut source = json!({"capture":{},"subjects":{"items":[alias],"next":null},"contextRefs":{"items":[],"next":null},"history":{"items":[],"next":null}});
        assert!(x::decode::<Capture>(&serde_json::to_vec(&source).unwrap()).is_err());
        source["subjects"]["items"][0] = json!(canonical);
        assert!(x::decode::<Capture>(&serde_json::to_vec(&source).unwrap()).is_ok());
        let mut selection = json!({"finish":false,"continueAfterReply":true,"subject":alias,"attribution":null,"instruction":""});
        assert!(x::decode::<Selection>(&serde_json::to_vec(&selection).unwrap()).is_err());
        selection["subject"] = Value::Null;
        assert!(x::decode::<Selection>(&serde_json::to_vec(&selection).unwrap()).is_ok());
        selection.as_object_mut().unwrap().remove("subject");
        assert!(x::decode::<Selection>(&serde_json::to_vec(&selection).unwrap()).is_err());
    }
}
