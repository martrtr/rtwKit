//! Character context and paged scene cast for the roleplay policy.
use super::*;
use rintawa_execution_contracts::{self as x, context::*};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    #[serde(rename = "capture")]
    _capture: Value,
    #[serde(deserialize_with = "x::codec::canonical_uuid_vec")]
    subjects: Vec<Uuid>,
    #[serde(deserialize_with = "x::codec::canonical_uuid_vec")]
    context_refs: Vec<Uuid>,
    query: Value,
    budget_bytes: u32,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stamp {
    item: Uuid,
    digest: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cast {
    scene_id: Uuid,
    scene_revision: String,
    roles_revision: String,
    narrator_id: Uuid,
    player_id: Uuid,
    digest: String,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Roles {
    narration: Option<String>,
    narrator_id: Uuid,
    player_id: Uuid,
    revision: String,
    prompt_name: Option<String>,
}
#[derive(Clone)]
enum Mode {
    Collect(Input),
    Page {
        cast: Cast,
        after: usize,
        budget_bytes: u32,
    },
    Revalidate {
        cast: Option<Cast>,
        stamps: Vec<Stamp>,
        roles_revision: String,
        player_id: Uuid,
        narrator_id: Uuid,
    },
}
struct Work {
    mode: Mode,
    stage: u8,
    query: ReadQuery,
    roles: Option<Roles>,
    scene: Option<Value>,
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
    operations: Operations<Work, Terminal>,
}
fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T, &'static str> {
    x::decode(&x::encode(v)?)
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
fn stamp(id: Uuid) -> Result<Stamp, &'static str> {
    let data = world_data::load_property(&id.to_string(), PROFILE)
        .map_err(world_error)?
        .map(property_data)
        .transpose()?
        .ok_or("missing-character")?;
    Ok(Stamp {
        item: id,
        digest: crate::context::fingerprint(&data)?,
    })
}
fn profile(id: Uuid) -> Result<Profile, &'static str> {
    let p = load_profile(id)?.ok_or("missing-character")?;
    if !p.valid() {
        return Err("invalid-character");
    }
    Ok(p)
}
fn read_text(asset: Option<&Asset>) -> Result<String, &'static str> {
    let Some(a) = asset else {
        return Ok(String::new());
    };
    if !a.valid("text/plain") {
        return Err("invalid-character");
    }
    if a.size.parse::<u64>().map_err(|_| "invalid-asset")? > 57344 {
        return Err("context-budget-exceeded");
    }
    let handle = asset_store::open_asset(&native_asset(a)?).map_err(asset_error)?;
    let mut bytes = Vec::with_capacity(a.size.parse::<usize>().map_err(|_| "invalid-asset")?);
    let result = (|| {
        loop {
            let chunk = asset_store::read_asset(handle, 16 * 1024).map_err(asset_error)?;
            if chunk.is_empty() {
                break;
            }
            if bytes.len() + chunk.len() > 57344 {
                return Err("context-budget-exceeded");
            }
            bytes.extend(chunk);
        }
        if bytes.len().to_string() != a.size {
            return Err("invalid-asset");
        }
        String::from_utf8(bytes).map_err(|_| "invalid-asset")
    })();
    let close = asset_store::close_asset(handle).map_err(asset_error);
    close?;
    result
}
fn contribution(id: &str, schema: &str, value: Value, provenance: Value) -> Value {
    json!({"contributions":[{"id":id,"schema":schema,"value":value,"provenance":provenance,"revision":"0"}],"complete":true,"omittedReason":null})
}
impl Work {
    fn read(
        &mut self,
        contract: &str,
        version: u32,
        point: &str,
        body: Value,
    ) -> Result<Option<Value>, String> {
        let Some(bytes) = owner_reads::advance(
            &mut self.query,
            contract,
            version,
            point,
            &x::encode(&body)?,
        )
        .map_err(|e| match e {
            ReadFailure::Unavailable | ReadFailure::Rejected => "owner-unavailable",
            ReadFailure::InvalidResponse => "invalid-response",
        })?
        else {
            return Ok(None);
        };
        let envelope: Value = x::decode(&bytes).map_err(|_| "invalid-response")?;
        match envelope["ok"].as_bool() {
            Some(true) => envelope
                .get("value")
                .cloned()
                .map(Some)
                .ok_or("invalid-response".into()),
            Some(false) => Err(envelope["error"]["code"]
                .as_str()
                .filter(|code| x::identifier(code))
                .unwrap_or("invalid-response")
                .into()),
            None => Err("invalid-response".into()),
        }
    }
    fn context_id(&self) -> Result<Uuid, &'static str> {
        match &self.mode {
            Mode::Collect(i) => i.context_refs.first().copied().ok_or("missing-scene"),
            Mode::Page { cast, .. } => Ok(cast.scene_id),
            Mode::Revalidate { cast, .. } => {
                cast.as_ref().map(|c| c.scene_id).ok_or("invalid-captures")
            }
        }
    }
    fn advance(&mut self) -> Result<Option<Value>, String> {
        if self.stage == 0 {
            let Some(v) = self.read(
                "rintawa.narrator",
                1,
                "rintawa/narrator/v1",
                json!({"method":"get-roles"}),
            )?
            else {
                return Ok(None);
            };
            self.roles = Some(parse(&v)?);
            if let Mode::Collect(i) = &self.mode {
                if i.query["phase"] != "candidates" {
                    self.stage = 3;
                    return Ok(None);
                }
            } else if matches!(self.mode, Mode::Revalidate { cast: None, .. }) {
                self.stage = 3;
                return Ok(None);
            }
            self.stage = 2;
        }
        if self.stage == 2 {
            let Some(v) = self.read(
                "rintawa.scenes",
                2,
                "rintawa/scenes/v2",
                json!({"method":"get-context-members","itemId":self.context_id()?}),
            )?
            else {
                return Ok(None);
            };
            self.scene = Some(v);
            self.stage = 3;
        }
        if self.stage == 3 {
            return self.build().map(Some).map_err(Into::into);
        }
        Ok(None)
    }
    fn build(&self) -> Result<Value, &'static str> {
        let roles = self.roles.as_ref().ok_or("invalid-response")?;
        match &self.mode {
            Mode::Collect(input) if input.query["phase"] == "candidates" => {
                self.cast_page(roles, None, 0, input.budget_bytes)
            }
            Mode::Page {
                cast,
                after,
                budget_bytes,
            } => self.cast_page(roles, Some(cast), *after, *budget_bytes),
            Mode::Collect(input)
                if input.subjects.len() > 1 || input.query["phase"] == "classic" =>
            {
                let classic = input.query["phase"] == "classic";
                let player = profile(roles.player_id)?;
                let narrator = profile(roles.narrator_id)?;
                let prompt_name = roles
                    .prompt_name
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&narrator.name);
                let expand = |reference: Option<&Asset>| {
                    crate::context::expand_native(&read_text(reference)?, prompt_name, &player.name)
                };
                let mut roster = Vec::new();
                let mut stamps = vec![stamp(roles.player_id)?];
                let mut refs = vec![roles.player_id];
                if !input.subjects.contains(&roles.narrator_id) {
                    stamps.push(stamp(roles.narrator_id)?);
                }
                for id in &input.subjects {
                    let actor = profile(*id)?;
                    let role = if *id == roles.narrator_id {
                        "narrator"
                    } else {
                        "NPC"
                    };
                    let description = expand(actor.description.as_ref())?;
                    let personality = expand(actor.personality.as_ref())?;
                    roster.push(if classic {
                        json!({"subject":id,"name":actor.name,"role":role,"description":description,"personality":personality})
                    }else{
                        let traits=crate::context::short_traits(&description,&personality);
                        json!({"subject":id,"label":actor.name,"role":role,"traits":traits})
                    });
                    stamps.push(stamp(*id)?);
                    refs.push(*id);
                }
                let text = if classic {
                    json!({"cast":roster,"player":{"subject":roles.player_id,"name":player.name,
                        "description":expand(player.description.as_ref())?,
                        "personality":expand(player.personality.as_ref())?}})
                } else {
                    json!({"speakerTraits":roster})
                }
                .to_string();
                let out = contribution(
                    if classic {
                        "character-context"
                    } else {
                        "character-direction"
                    },
                    "rintawa.context.facts@1",
                    json!({"text":text,"sourceRefs":refs}),
                    json!({"profiles":stamps,"rolesRevision":roles.revision,"playerId":roles.player_id,"narratorId":roles.narrator_id}),
                );
                if x::encode(&out)?.len() > input.budget_bytes as usize {
                    return Err("context-budget-exceeded");
                }
                Ok(out)
            }
            Mode::Collect(input) => {
                let id = *input.subjects.first().ok_or("missing-character")?;
                if input.subjects.len() != 1 {
                    return Err("invalid-context-request");
                }
                let actor = profile(id)?;
                let player = profile(roles.player_id)?;
                let narrator = profile(roles.narrator_id)?;
                let prompt_name = roles
                    .prompt_name
                    .as_deref()
                    .filter(|name| !name.is_empty())
                    .unwrap_or(&narrator.name);
                let expand = |reference: Option<&Asset>| {
                    crate::context::expand_native(&read_text(reference)?, prompt_name, &player.name)
                };
                let ad = expand(actor.description.as_ref())?;
                let ap = expand(actor.personality.as_ref())?;
                let pd = expand(player.description.as_ref())?;
                let pp = expand(player.personality.as_ref())?;
                let narrator_facts =
                    if id == roles.narrator_id || input.query["narratorActive"] == false {
                        None
                    } else {
                        Some((
                            expand(narrator.description.as_ref())?,
                            expand(narrator.personality.as_ref())?,
                        ))
                    };
                let narrator_ref = narrator_facts
                    .as_ref()
                    .map(|(d, p)| (&narrator, d.as_str(), p.as_str()));
                let text = crate::context::facts(
                    &actor,
                    &ad,
                    &ap,
                    Some((&player, &pd, &pp)),
                    narrator_ref,
                )?;
                let stamps = vec![
                    stamp(id)?,
                    stamp(roles.player_id)?,
                    stamp(roles.narrator_id)?,
                ];
                let out = contribution(
                    "character-context",
                    "rintawa.context.facts@1",
                    json!({"text":text,"sourceRefs":[id,roles.player_id,roles.narrator_id]}),
                    json!({"profiles":stamps,"rolesRevision":roles.revision,"playerId":roles.player_id,"narratorId":roles.narrator_id}),
                );
                if x::encode(&out)?.len() > input.budget_bytes as usize {
                    return Err("context-budget-exceeded");
                }
                Ok(out)
            }
            Mode::Revalidate {
                cast,
                stamps,
                roles_revision,
                player_id,
                narrator_id,
            } => {
                if roles.revision != *roles_revision
                    || roles.player_id != *player_id
                    || roles.narrator_id != *narrator_id
                {
                    return Err("stale-context");
                }
                for s in stamps {
                    if stamp(s.item)?.digest != s.digest {
                        return Err("stale-context");
                    }
                }
                if let Some(cast) = cast {
                    let _ = self.cast_page(roles, Some(cast), 0, 57344)?;
                }
                Ok(json!({"valid":true}))
            }
        }
    }
    fn cast_page(
        &self,
        roles: &Roles,
        old: Option<&Cast>,
        after: usize,
        budget: u32,
    ) -> Result<Value, &'static str> {
        let scene = self.scene.as_ref().ok_or("missing-scene")?;
        let scene_id = self.context_id()?;
        let scene_revision = scene["revision"].as_str().ok_or("invalid-response")?;
        let members: Vec<Uuid> = parse(&scene["items"])?;
        if members.len() > 512 {
            return Err("context-too-large");
        }
        // A scene may contain mechanics and other generic items. Only items
        // carrying a native Character profile are speaking candidates.
        let _ = profile(roles.narrator_id)?;
        let mut ids = members
            .into_iter()
            .filter(|id| *id != roles.player_id)
            .collect::<Vec<_>>();
        ids.sort();
        ids.dedup();
        let mut actors = Vec::with_capacity(ids.len());
        let mut hasher = Sha256::new();
        for id in ids {
            let Some(p) = load_profile(id)? else {
                continue;
            };
            if !p.valid() {
                return Err("invalid-character");
            }
            let s = stamp(id)?;
            hasher.update(id.as_bytes());
            hasher.update(s.digest.as_bytes());
            actors.push((id, p.name));
        }
        let digest = format!("{:x}", hasher.finalize());
        let cast = Cast {
            scene_id,
            scene_revision: scene_revision.into(),
            roles_revision: roles.revision.clone(),
            narrator_id: roles.narrator_id,
            player_id: roles.player_id,
            digest,
        };
        if old.is_some_and(|o| {
            o.scene_revision != cast.scene_revision
                || o.roles_revision != cast.roles_revision
                || o.digest != cast.digest
                || o.narrator_id != cast.narrator_id
                || o.player_id != cast.player_id
        }) {
            return Err("stale-context");
        }
        if after > actors.len() {
            return Err("invalid-page");
        }
        let end = (after + 32).min(actors.len());
        let labels = actors[after..end]
            .iter()
            .map(|(id, name)| json!({"subject":id,"label":name}))
            .collect::<Vec<_>>();
        let subjects = actors[after..end]
            .iter()
            .map(|(id, _)| *id)
            .collect::<Vec<_>>();
        let next = if end < actors.len() {
            Some(end.to_string())
        } else {
            None
        };
        let out = contribution(
            "character-candidates",
            "rintawa.context.candidates@1",
            json!({"subjects":subjects,"labels":labels,"next":next,"narration":{"mode":roles.narration.as_deref().unwrap_or("classic"),"narratorId":roles.narrator_id}}),
            json!({"cast":cast}),
        );
        if x::encode(&out)?.len() > budget as usize {
            return Err("context-budget-exceeded");
        }
        Ok(out)
    }
    fn cleanup(&mut self) {
        self.query.close(queries::close);
    }
}
impl Service {
    pub(super) fn len(&self) -> usize {
        self.operations.len()
    }
    pub(super) fn tick(&mut self, now: Option<u64>, other_slots: usize) {
        if let Some(now) = now {
            self.operations.retain_terminal(|t| t.expires > now);
            for token in self.operations.pending_ids() {
                let w = self.operations.work_mut(&token).unwrap();
                let result = if w.cancelled {
                    Some(Err("cancelled".into()))
                } else if now >= w.deadline {
                    Some(Err("deadline-exhausted".into()))
                } else {
                    match w.advance() {
                        Ok(None) => None,
                        Ok(Some(v)) => Some(Ok(v)),
                        Err(e) => Some(Err(e)),
                    }
                };
                if let Some(result) = result {
                    w.cleanup();
                    let reply = match result {
                        Ok(v) => x::ProviderReply::completed(CONTEXT, v, Value::Null),
                        Err(e) => failed(&e),
                    };
                    let _ = self.operations.finish(
                        &token,
                        Terminal {
                            reply,
                            expires: now.saturating_add(120000),
                        },
                    );
                }
            }
        }
        let d = match self.declaration {
            Some(d) => d,
            None => match transport::declare_polled(x::CALL) {
                Ok(d) => {
                    self.declaration = Some(d);
                    d
                }
                Err(_) => return,
            },
        };
        for _ in 0..4 {
            if !self.replies.flush() {
                break;
            }
            let Ok(Some(q)) = transport::next_query(d) else {
                break;
            };
            let r = self.dispatch(&q.caller, &q.payload, now, other_slots);
            let b = response(r);
            if !self.replies.send(q.handle, Some(&b)) {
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
            x::ProviderRequest::Describe => Ok(
                json!({"contract":"rintawa.execution-call@1","operations":(["collect","page","revalidate"].map(|op|json!({"operation":op,"inputSchema":CONTEXT_INPUT,"outputSchema":CONTEXT,"effect":"read","examples":[],"preconditions":["selected owner ACL"],"limits":{"sharedOperations":16,"selectedSubjects":512,"terminalTtlMillis":120000}})))}),
            ),
            x::ProviderRequest::Status { operation, .. } => match self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
            {
                Some(t) => serde_json::to_value(&t.reply).map_err(|_| "unavailable"),
                None => Ok(pending(&operation)),
            },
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
                    if self.operations.len() + other_slots >= 16 {
                        return Err("limit-exceeded");
                    }
                    let now = now.ok_or("clock-unavailable")?;
                    let mode = match operation.as_str() {
                        "collect" => {
                            let i: Input = parse(&input)?;
                            if i.context_refs.len() != 1
                                || i.subjects.len() > 512
                                || i.budget_bytes == 0
                                || i.budget_bytes > 57344
                            {
                                return Err("invalid-context-request");
                            }
                            Mode::Collect(i)
                        }
                        "page" => {
                            let cast: Cast = parse(&input["provenance"]["cast"])?;
                            let after = input["after"]
                                .as_str()
                                .and_then(|s| {
                                    s.parse::<usize>()
                                        .ok()
                                        .filter(|n| n.to_string() == s && *n <= 512)
                                })
                                .ok_or("invalid-page")?;
                            let budget_bytes = input["budgetBytes"]
                                .as_u64()
                                .filter(|n| *n > 0 && *n <= 57344)
                                .unwrap_or(57344)
                                as u32;
                            Mode::Page {
                                cast,
                                after,
                                budget_bytes,
                            }
                        }
                        "revalidate" => {
                            let captures =
                                input["captures"].as_array().ok_or("invalid-captures")?;
                            if captures.len() != 1 {
                                return Err("invalid-captures");
                            }
                            let v = &captures[0]["provenance"];
                            let stamps: Vec<Stamp> = if v["profiles"].is_null() {
                                vec![]
                            } else {
                                parse(&v["profiles"])?
                            };
                            let cast: Option<Cast> = if v["cast"].is_null() {
                                None
                            } else {
                                Some(parse(&v["cast"])?)
                            };
                            if stamps.is_empty() && cast.is_none() {
                                return Err("invalid-captures");
                            }
                            if (cast.is_some() && captures[0]["id"] != "character-candidates")
                                || (cast.is_none()
                                    && !matches!(
                                        captures[0]["id"].as_str(),
                                        Some("character-context" | "character-direction")
                                    ))
                                || captures[0]["revision"] != "0"
                            {
                                return Err("invalid-captures");
                            }
                            let (roles_revision, player_id, narrator_id) = if let Some(c) = &cast {
                                (c.roles_revision.clone(), c.player_id, c.narrator_id)
                            } else {
                                (
                                    v["rolesRevision"]
                                        .as_str()
                                        .ok_or("invalid-captures")?
                                        .into(),
                                    parse(&v["playerId"])?,
                                    parse(&v["narratorId"])?,
                                )
                            };
                            Mode::Revalidate {
                                cast,
                                stamps,
                                roles_revision,
                                player_id,
                                narrator_id,
                            }
                        }
                        _ => return Err("unsupported-operation"),
                    };
                    let token =
                        URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                    self.operations
                        .admit(
                            token.clone(),
                            who,
                            Work {
                                mode,
                                stage: 0,
                                query: ReadQuery::default(),
                                roles: None,
                                scene: None,
                                deadline: now.saturating_add(120000),
                                cancelled: false,
                            },
                        )
                        .map_err(|_| "limit-exceeded")?;
                    Ok(pending(&token))
                })();
                Ok(serde_json::to_value(match result {
                    Ok(v) => return Ok(v),
                    Err(e) => failed(e),
                })
                .unwrap())
            }
        }
    }
}
