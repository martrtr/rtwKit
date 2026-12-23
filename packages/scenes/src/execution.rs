//! Generic scene context: exact candidate membership + independently paged refs.
use super::*;
use rintawa_execution_contracts as x;
use std::collections::{BTreeMap, BTreeSet};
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
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Root {
    item: Uuid,
    selection: Value,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SceneStamp {
    id: Uuid,
    revision: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Capture {
    roots: Vec<Root>,
    scenes: Vec<SceneStamp>,
}
fn decode<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    x::decode(&x::encode(v)?)
}
fn properties(ids: &[Uuid], key: &str) -> Result<BTreeMap<Uuid, Value>> {
    let mut result = BTreeMap::new();
    for chunk in ids.chunks(64) {
        let raw = world_data::read(
            &chunk.iter().map(ToString::to_string).collect::<Vec<_>>(),
            &[key.into()],
        )
        .map_err(err)?;
        let batch: Value = x::decode(raw.as_bytes())?;
        for prop in batch["properties"]
            .as_array()
            .ok_or("invalid-stored-data")?
        {
            result.insert(decode(&prop["item"])?, prop["data"].clone());
        }
    }
    Ok(result)
}
fn captured(roots: &[Uuid]) -> Result<(Capture, Vec<model::Scene>)> {
    let roots = roots
        .iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let props = properties(&roots, crate::selection::KEY)?;
    let mut ids = BTreeSet::new();
    let mut stamps = vec![];
    for item in roots {
        let value = props.get(&item).cloned().unwrap_or(Value::Null);
        if !value.is_null() {
            let selected: crate::selection::Binding = decode(&value)?;
            selected.validate()?;
            ids.extend(selected.scene_ids);
        }
        stamps.push(Root {
            item,
            selection: value,
        });
    }
    let mut scenes = vec![];
    let mut metadata = vec![];
    for id in ids {
        let s = model::scene(&Live, id)?;
        scenes.push(SceneStamp {
            id,
            revision: s.revision.clone(),
        });
        metadata.push(s);
    }
    Ok((
        Capture {
            roots: stamps,
            scenes,
        },
        metadata,
    ))
}
fn valid(c: &Capture) -> Result<bool> {
    let roots = c.roots.iter().map(|r| r.item).collect::<Vec<_>>();
    let current = properties(&roots, crate::selection::KEY)?;
    for root in &c.roots {
        if current.get(&root.item).cloned().unwrap_or(Value::Null) != root.selection {
            return Ok(false);
        }
    }
    for scene in &c.scenes {
        if model::scene(&Live, scene.id)?.revision != scene.revision {
            return Ok(false);
        }
    }
    Ok(true)
}
fn eligible(c: &Capture, subjects: &[Uuid]) -> Result<Vec<Uuid>> {
    if c.scenes.is_empty() {
        return Ok(subjects.to_vec());
    }
    let mut found = BTreeSet::new();
    // Check only candidate relation IDs. Thousands of unrelated members cannot
    // hide a participant behind a whole-scene scan limit.
    for scene in &c.scenes {
        for candidates in subjects.chunks(64) {
            let ids = candidates
                .iter()
                .map(|id| model::member_id(scene.id, *id))
                .collect::<Vec<_>>();
            let raw = world_data::read(
                &ids.iter().map(ToString::to_string).collect::<Vec<_>>(),
                &[MEMBER.into()],
            )
            .map_err(err)?;
            let rows: Value = x::decode(raw.as_bytes())?;
            let items = rows["items"].as_array().ok_or("invalid-stored-data")?;
            let props = rows["properties"].as_array().ok_or("invalid-stored-data")?;
            for (candidate, id) in candidates.iter().zip(ids) {
                if let Some(row) = items.iter().find(|row| row["id"] == json!(id)) {
                    if row["kind"] != "relation"
                        || row["subject"] != json!(scene.id)
                        || row["object"] != json!(candidate)
                        || !props
                            .iter()
                            .any(|p| p["item"] == json!(id) && p["data"] == json!({}))
                    {
                        return Err("invalid-membership");
                    }
                    found.insert(*candidate);
                }
            }
        }
    }
    Ok(subjects
        .iter()
        .copied()
        .filter(|id| found.contains(id))
        .collect())
}
fn references(c: &Capture, after: Option<&str>) -> Result<Value> {
    let after = after
        .map(|s| {
            let id = s.parse::<Uuid>().map_err(|_| "invalid-cursor")?;
            if id.to_string() != s {
                return Err("invalid-cursor");
            }
            Ok(id)
        })
        .transpose()?;
    let mut rows = BTreeMap::new();
    let mut more = false;
    for chunk in c.scenes.chunks(64) {
        let page = world_data::find_relations(
            &chunk.iter().map(|s| s.id.to_string()).collect::<Vec<_>>(),
            world_system_snapshot::Direction::Outgoing,
            Some(MEMBER),
            after.map(|id| id.to_string()).as_deref(),
            32,
        )
        .map_err(err)?;
        more |= page.len() == 32;
        for row in page {
            let row: Value = x::decode(row.as_bytes())?;
            let id: Uuid = decode(&row["id"])?;
            let object: Uuid = decode(&row["object"])?;
            if row["kind"] != "relation"
                || !chunk.iter().any(|s| row["subject"] == json!(s.id))
                || after.is_some_and(|a| a >= id)
            {
                return Err("invalid-membership");
            }
            rows.insert(id, object);
        }
    }
    more |= rows.len() > 32;
    let page = rows.into_iter().take(32).collect::<Vec<_>>();
    Ok(
        json!({"items":page.iter().map(|(_,item)|item).collect::<Vec<_>>(),"next":if more{page.last().map(|(id,_)|id.to_string())}else{None}}),
    )
}
pub(super) fn invoke(operation: &str, input: Value) -> Result<Value> {
    match operation {
        "collect" => {
            let input: Input = decode(&input)?;
            let _ = (&input.capture, &input.query);
            if input.budget_bytes == 0 || input.budget_bytes > 57344 {
                return Err("invalid-context-request");
            }
            let (capture, metadata) = captured(&input.context_refs)?;
            let candidates = eligible(&capture, &input.subjects)?;
            let provenance = json!({"sceneCapture":capture});
            let mut contributions = vec![];
            if candidates.is_empty() {
                contributions.push(json!({"id":"scene-eligibility-0","schema":"rintawa.context.eligibility@1","value":{"subjects":[],"restricted":!capture.scenes.is_empty()},"provenance":provenance,"revision":"0"}));
            }
            for (i, chunk) in candidates.chunks(32).enumerate() {
                contributions.push(json!({"id":format!("scene-eligibility-{i}"),"schema":"rintawa.context.eligibility@1","value":{"subjects":chunk,"restricted":!capture.scenes.is_empty()},"provenance":provenance,"revision":"0"}));
            }
            let text = metadata
                .iter()
                .map(|s| format!("{}: {}", s.title, s.description))
                .collect::<Vec<_>>()
                .join("\n");
            contributions.push(json!({"id":"scene-facts","schema":"rintawa.context.facts@1","value":{"text":text,"sourceRefs":capture.scenes.iter().map(|s|s.id).collect::<Vec<_>>()},"provenance":provenance,"revision":"0"}));
            contributions.push(json!({"id":"scene-references","schema":"rintawa.context.references@1","value":references(&capture,None)?,"provenance":provenance,"revision":"0"}));
            if contributions.len() > 32 || !valid(&capture)? {
                return Err("stale-context");
            }
            let value = json!({"contributions":contributions,"complete":true,"omittedReason":null});
            if x::encode(&value)?.len() > input.budget_bytes as usize {
                return Err("context-budget-exhausted");
            }
            Ok(value)
        }
        "page" => {
            let c: Capture = decode(&input["provenance"]["sceneCapture"])?;
            if !valid(&c)? {
                return Err("stale-context");
            }
            let after = input["after"].as_str().ok_or("invalid-cursor")?;
            let value = references(&c, Some(after))?;
            if !valid(&c)? {
                return Err("stale-context");
            }
            Ok(
                json!({"contributions":[{"id":"scene-references","schema":"rintawa.context.references@1","value":value,"provenance":input["provenance"],"revision":"0"}],"complete":true,"omittedReason":null}),
            )
        }
        "revalidate" => {
            let captures = input["captures"].as_array().ok_or("invalid-captures")?;
            if captures.is_empty() || captures.len() > 32 {
                return Err("invalid-captures");
            }
            for item in captures {
                let c: Capture = decode(&item["provenance"]["sceneCapture"])?;
                if item["revision"] != "0" || !valid(&c)? {
                    return Err("stale-context");
                }
            }
            Ok(json!({"valid":true}))
        }
        _ => Err("unsupported-operation"),
    }
}
