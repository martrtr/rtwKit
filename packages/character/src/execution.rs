//! Character-owned generic context; one CAS buffer shared with the importer.
use super::replies;
use super::*;
use rintawa_execution_contracts::{self as x, context::*};
#[derive(Clone, Deserialize)]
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
#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Stamp {
    item: Uuid,
    key: String,
    digest: String,
}
struct Read {
    input: Input,
    stamps: Vec<Stamp>,
    card: Option<Card>,
    persona: Option<Persona>,
    reader: Option<u64>,
    bytes: Vec<u8>,
    deadline: u64,
    cancelled: bool,
}
struct Terminal {
    reply: x::ProviderReply,
    expires: u64,
}
#[derive(Default)]
pub(super) struct Service {
    replies: replies::Replies,
    declaration: Option<u64>,
    operations: Operations<Read, Terminal>,
    active: Option<String>,
}
fn property(id: Uuid, key: &str) -> Result<Value, &'static str> {
    world_data::load_property(&id.to_string(), key)
        .map_err(world_error)?
        .map(property_data)
        .transpose()
        .map(|v| v.unwrap_or(Value::Null))
}
fn stamp(id: Uuid, key: &str) -> Result<(Stamp, Value), &'static str> {
    let data = property(id, key)?;
    let digest = crate::context::fingerprint(&data)?;
    Ok((
        Stamp {
            item: id,
            key: key.into(),
            digest,
        },
        data,
    ))
}
fn stamps_valid(stamps: &[Stamp]) -> Result<bool, &'static str> {
    for s in stamps {
        if crate::context::fingerprint(&property(s.item, &s.key)?)? != s.digest {
            return Ok(false);
        }
    }
    Ok(true)
}
fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T, &'static str> {
    x::decode(&x::encode(v)?)
}
fn descriptor() -> Value {
    json!({"contract":"rintawa.execution-call@1","operations":(["collect","revalidate"].map(|op|json!({"operation":op,"inputSchema":CONTEXT_INPUT,"outputSchema":CONTEXT,"effect":"read","examples":[],"preconditions":["owner ACL; one selected output subject; bounded explicit refs"],"limits":{"sharedOperations":16,"selectedSubjects":1,"terminalTtlMillis":120000}})))})
}
fn failed(code: &str) -> x::ProviderReply {
    x::ProviderReply {
        status: x::Status::Failed,
        operation: None,
        output_schema: CONTEXT.into(),
        value: Value::Null,
        error: Some(x::Failure {
            code: code.into(),
            outcome: x::Outcome::NotStarted,
        }),
        receipt: Value::Null,
        progress: vec![],
        next: None,
    }
}
fn pending(token: &str) -> Value {
    json!({"status":"pending","operation":token,"outputSchema":CONTEXT,"value":null,"error":null,"receipt":null,"progress":[],"next":null})
}
impl Read {
    fn cleanup(&mut self) -> bool {
        if let Some(h) = self.reader {
            if matches!(
                asset_store::close_asset(h),
                Err(asset_store::Error::Unavailable)
            ) {
                return false;
            }
            self.reader = None;
        }
        self.bytes.clear();
        true
    }
    fn advance(&mut self) -> Result<Option<Value>, &'static str> {
        let normalized = if let Some(card) = &self.card {
            let reference = native_asset(&card.source)?;
            if self.reader.is_none() {
                self.reader = Some(asset_store::open_asset(&reference).map_err(asset_error)?)
            }
            for _ in 0..2 {
                let chunk = asset_store::read_asset(self.reader.unwrap(), 32 * 1024)
                    .map_err(asset_error)?;
                if chunk.is_empty() {
                    if self.bytes.len() as u64 != reference.size {
                        return Err("invalid-character-source");
                    }
                    let parsed = rintawa_character_library::import_tavern_v2(&self.bytes)
                        .map_err(|_| "invalid-character-source")?;
                    if !self.cleanup() {
                        return Ok(None);
                    }
                    return self.collection(Some(&parsed)).map(Some);
                }
                if self.bytes.len() as u64 + chunk.len() as u64 > reference.size {
                    return Err("invalid-character-source");
                }
                self.bytes.extend(chunk);
            }
            return Ok(None);
        } else {
            None
        };
        self.collection(normalized.as_ref()).map(Some)
    }
    fn collection(
        &self,
        card: Option<&rintawa_character_library::CharacterTemplate>,
    ) -> Result<Value, &'static str> {
        if !stamps_valid(&self.stamps)? {
            return Err("stale-context");
        }
        let text = crate::context::descriptive_context(card, self.persona.as_ref())?;
        let collection = Collection {
            contributions: vec![Contribution {
                id: "character-context".into(),
                schema: "rintawa.context.facts@1".into(),
                value: json!({"text":text,"sourceRefs":self.stamps.iter().map(|s|s.item).collect::<Vec<_>>()}),
                provenance: json!({"properties":self.stamps}),
                revision: "0".into(),
            }],
            complete: true,
            omitted_reason: None,
        };
        if x::encode(&collection)?.len() > self.input.budget_bytes as usize {
            return Err("context-budget-exhausted");
        }
        Ok(serde_json::to_value(collection).unwrap())
    }
}
impl Service {
    pub(super) fn len(&self) -> usize {
        self.operations.len()
    }
    pub(super) fn busy(&self) -> bool {
        self.active.is_some()
    }
    pub(super) fn tick(&mut self, now: Option<u64>, import_idle: bool, other_slots: usize) {
        if let Some(now) = now {
            self.operations.retain_terminal(|t| t.expires > now);
            if self.active.is_none() && import_idle {
                self.active = self.operations.pending_ids().first().cloned()
            }
            for token in self.operations.pending_ids() {
                let work = self.operations.work_mut(&token).unwrap();
                let result = if work.cancelled || now >= work.deadline {
                    Some(Err(if work.cancelled {
                        "cancelled"
                    } else {
                        "deadline-exhausted"
                    }))
                } else if self.active.as_ref() == Some(&token) {
                    match work.advance() {
                        Ok(None) => None,
                        Ok(Some(v)) => Some(Ok(v)),
                        Err(e) => Some(Err(e)),
                    }
                } else {
                    None
                };
                if let Some(result) = result {
                    if !work.cleanup() {
                        work.cancelled = true;
                        continue;
                    }
                    let reply = match result {
                        Ok(v) => x::ProviderReply::completed(CONTEXT, v, Value::Null),
                        Err(e) => failed(e),
                    };
                    let _ = self.operations.finish(
                        &token,
                        Terminal {
                            reply,
                            expires: now.saturating_add(120000),
                        },
                    );
                    if self.active.as_ref() == Some(&token) {
                        self.active = None
                    }
                }
            }
        }
        let Some(d) = self.declaration else {
            self.declaration = transport::declare_polled(x::CALL).ok();
            return;
        };
        for _ in 0..4 {
            if !self.replies.flush() {
                break;
            }
            let Ok(Some(q)) = transport::next_query(d) else {
                break;
            };
            let result = self.dispatch(&q.caller, &q.payload, now, other_slots);
            if !self.replies.send(q.handle, Some(&response(result))) {
                break;
            }
        }
    }
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
        now: Option<u64>,
        other_slots: usize,
    ) -> Result<Value, &'static str> {
        let who = caller(p);
        match x::decode::<x::ProviderRequest>(bytes)? {
            x::ProviderRequest::Describe => Ok(descriptor()),
            x::ProviderRequest::Status { operation, .. } => Ok(
                match self
                    .operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?
                {
                    Some(t) => serde_json::to_value(&t.reply).unwrap(),
                    None => pending(&operation),
                },
            ),
            x::ProviderRequest::Cancel { operation, .. } => {
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(w) = self.operations.work_mut(&operation) {
                    w.cancelled = true
                }
                Ok(json!({"status":"requested"}))
            }
            x::ProviderRequest::Release { operation } => {
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(w) = self.operations.work_mut(&operation) {
                    w.cancelled = true
                }
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
            x::ProviderRequest::Invoke {
                operation,
                input_schema,
                input,
                ..
            } => {
                let result = (|| {
                    if input_schema != CONTEXT_INPUT {
                        return Err("unsupported-schema");
                    }
                    if !admission::permits("rintawa.character", p, &operation) {
                        return Err("access-denied");
                    }
                    match operation.as_str() {
                        "collect" => {
                            let now = now.ok_or("clock-unavailable")?;
                            let input: Input = parse(&input)?;
                            if input.subjects.len() > 1
                                || input.context_refs.len() > 1024
                                || input.budget_bytes == 0
                                || input.budget_bytes > 57344
                            {
                                return Err("invalid-context-request");
                            }
                            let _ = (&input.capture, &input.query); // projection remains opaque
                            if self.operations.len() + other_slots >= 16 {
                                return Err("limit-exceeded");
                            }
                            let mut stamps = vec![];
                            let mut card = None;
                            let mut persona = None;
                            for id in &input.subjects {
                                let (s, data) = stamp(*id, CARD)?;
                                if !data.is_null() {
                                    let parsed: Card = parse(&data)?;
                                    if parsed.name.trim().is_empty()
                                        || parsed.name.len() > 512
                                        || !model::valid_asset(&parsed.source, false)
                                    {
                                        return Err("invalid-character");
                                    }
                                    card = Some(parsed)
                                }
                                stamps.push(s)
                            }
                            for id in &input.context_refs {
                                let (s, data) = stamp(*id, PERSONA)?;
                                if !data.is_null() {
                                    if persona.is_some() {
                                        return Err("ambiguous-persona");
                                    }
                                    let parsed: Persona = parse(&data)?;
                                    if !parsed.valid() {
                                        return Err("invalid-persona");
                                    }
                                    persona = Some(parsed)
                                }
                                stamps.push(s)
                            }
                            let token = URL_SAFE_NO_PAD
                                .encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                            self.operations
                                .admit(
                                    token.clone(),
                                    who,
                                    Read {
                                        input,
                                        stamps,
                                        card,
                                        persona,
                                        reader: None,
                                        bytes: vec![],
                                        deadline: now.saturating_add(120000),
                                        cancelled: false,
                                    },
                                )
                                .map_err(|_| "limit-exceeded")?;
                            Ok(pending(&token))
                        }
                        "revalidate" => {
                            let captures =
                                input["captures"].as_array().ok_or("invalid-captures")?;
                            if captures.len() != 1
                                || captures[0]["id"] != "character-context"
                                || captures[0]["revision"] != "0"
                            {
                                return Err("invalid-captures");
                            }
                            let stamps: Vec<Stamp> =
                                parse(&captures[0]["provenance"]["properties"])?;
                            if stamps.len() > 1025
                                || stamps.iter().any(|s| s.key != CARD && s.key != PERSONA)
                            {
                                return Err("invalid-captures");
                            }
                            if !stamps_valid(&stamps)? {
                                return Err("stale-context");
                            }
                            Ok(serde_json::to_value(x::ProviderReply::completed(
                                CONTEXT,
                                json!({"valid":true}),
                                Value::Null,
                            ))
                            .unwrap())
                        }
                        _ => Err("unsupported-operation"),
                    }
                })();
                result.or_else(|e| Ok(serde_json::to_value(failed(e)).unwrap()))
            }
        }
    }
}
