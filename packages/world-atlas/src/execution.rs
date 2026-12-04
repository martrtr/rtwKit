//! Native Atlas lore → before/after Character prompt sections.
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
fn history(input: &Input) -> Result<Vec<String>> {
    let _ = (&input.capture, &input.subjects, &input.context_refs);
    let Some(rows) = input.query.as_array() else {
        return Ok(vec![]);
    };
    if rows.len() > 256 {
        return Err("invalid-history");
    }
    rows.iter()
        .map(|r| {
            r["text"]
                .as_str()
                .map(str::to_owned)
                .ok_or("invalid-history")
        })
        .collect()
}
fn select(input: &Input) -> Result<lore::Selected> {
    lore::select(&Live, &history(input)?)
}
fn read_text(reference: &lore::Asset) -> Result<String> {
    if !reference.valid() {
        return Err("invalid-lore-asset");
    }
    let size = reference
        .size
        .parse::<u64>()
        .map_err(|_| "invalid-lore-asset")?;
    let native = asset_store::AssetRef {
        digest: reference.digest.clone(),
        size,
        media_type: reference.media_type.clone(),
    };
    let h = asset_store::open_asset(&native).map_err(|_| "lore-asset-unavailable")?;
    let result = (|| {
        let mut bytes = Vec::with_capacity(size as usize);
        loop {
            let chunk = asset_store::read_asset(h, 32768).map_err(|_| "lore-asset-unavailable")?;
            if chunk.is_empty() {
                break;
            }
            if bytes.len() + chunk.len() > size as usize {
                return Err("invalid-lore-asset");
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.len() != size as usize {
            return Err("invalid-lore-asset");
        }
        String::from_utf8(bytes).map_err(|_| "invalid-lore-asset")
    })();
    let close = asset_store::close_asset(h).map_err(|_| "lore-asset-unavailable");
    close?;
    result
}
pub(super) fn invoke(operation: &str, input: Value) -> Result<Value> {
    match operation {
        "collect" => {
            let input: Input = parse(&input)?;
            if input.budget_bytes == 0 || input.budget_bytes > 57344 {
                return Err("invalid-context-request");
            }
            let selected = select(&input)?;
            let mut before = Vec::new();
            let mut after = Vec::new();
            let mut refs = Vec::new();
            for (id, r) in &selected.entries {
                let text = read_text(r.content.as_ref().ok_or("invalid-stored-data")?)?;
                let section = format!("{}:\n{}", r.name, text);
                match r.position {
                    lore::Position::BeforeCharacter => before.push(section),
                    lore::Position::AfterCharacter => after.push(section),
                };
                refs.push(*id);
            }
            let value = json!({"contributions":[{"id":"world-lore","schema":"rintawa.context.lore@1","value":{"beforeCharacter":before.join("\n\n"),"afterCharacter":after.join("\n\n"),"sourceRefs":refs},"provenance":{"selection":lore::selection_dto(&selected)},"revision":"0"}],"complete":true,"omittedReason":if selected.omitted>0{Some("lore-token-budget")}else{None::<&str>}});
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
            let current = lore::selection_dto(&select(&projection)?);
            if current != captures[0]["provenance"]["selection"] {
                return Err("stale-context");
            }
            Ok(json!({"valid":true}))
        }
        _ => Err("unsupported-operation"),
    }
}
