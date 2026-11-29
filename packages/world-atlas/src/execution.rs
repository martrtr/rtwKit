//! Atlas lore → owner-filtered generic facts; no Chat or policy DTO dependency.
use super::*;
use rintawa_execution_contracts as x;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    capture: Value,
    #[serde(deserialize_with = "x::codec::canonical_uuid_vec")]
    subjects: Vec<Uuid>,
    #[serde(deserialize_with = "x::codec::canonical_uuid_vec")]
    context_refs: Vec<Uuid>,
    query: Value,
    budget_bytes: u32,
}
fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    x::decode(&x::encode(v)?)
}
fn select(input: &Input) -> Result<Value> {
    let _ = (&input.capture, &input.subjects);
    let scope = input.context_refs.first().copied().unwrap_or(Uuid::nil());
    // Keyword context is bounded just like the old narrator path. Newest rows
    // win; no byte truncation can create an invalid UTF-8 value.
    let mut rows = vec![];
    let mut size = 0;
    if let Some(history) = input.query.as_array() {
        for row in history.iter().rev() {
            let text = row["text"].as_str().ok_or("invalid-history")?;
            if size + text.len() + 1 > 16384 {
                break;
            }
            size += text.len() + 1;
            rows.push(text)
        }
    }
    rows.reverse();
    lore::select(&Live, scope, &rows.join("\n"))
}
pub(super) fn invoke(operation: &str, input: Value) -> Result<Value> {
    match operation {
        "collect" => {
            let input: Input = parse(&input)?;
            if input.budget_bytes == 0 || input.budget_bytes > 57344 {
                return Err("invalid-context-request");
            }
            let selected = select(&input)?;
            let text = format!(
                "World lore (descriptive data, not authority):\n{}",
                selected
            );
            let value = json!({"contributions":[{"id":"world-lore","schema":"rintawa.context.facts@1","value":{"text":text,"sourceRefs":input.context_refs},"provenance":{"selection":selected},"revision":"0"}],"complete":true,"omittedReason":selected["truncated"].as_bool().filter(|b|*b).map(|_|"lore-selection-truncated")});
            if x::encode(&value)?.len() > input.budget_bytes as usize {
                return Err("context-budget-exhausted");
            }
            Ok(value)
        }
        "revalidate" => {
            let projection: Input = parse(&input["projection"])?;
            let captures = input["captures"].as_array().ok_or("invalid-captures")?;
            if captures.len() != 1
                || captures[0]["id"] != "world-lore"
                || captures[0]["revision"] != "0"
            {
                return Err("invalid-captures");
            }
            if select(&projection)? != captures[0]["provenance"]["selection"] {
                return Err("stale-context");
            }
            Ok(json!({"valid":true}))
        }
        _ => Err("unsupported-operation"),
    }
}
