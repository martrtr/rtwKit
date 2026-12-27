//! Asynchronous bounded native documents; original import files are never opened.
use super::*;
use rintawa_execution_contracts::{self as x, context::*};
const DEFAULT: &str = "Guide the story coherently through world events, surroundings and your own narrator persona. Other participants control their own words, actions and reactions. Respect the player's agency; do not invent their choices or private thoughts.";
#[derive(Default)]
pub(super) struct Service {
    declaration: Option<u64>,
    replies: replies::Replies,
    operations: Operations<Read, Terminal>,
}
struct Read {
    classic: bool,
    narrator_active: bool,
    world: World,
    profile: Profile,
    budget: usize,
    document: Document,
    index: usize,
    texts: Vec<String>,
    rpc: Rpc,
    names: Option<(String, String)>,
    expected_names: Option<(String, String)>,
    deadline: u64,
}
fn profile(w: &World) -> R<Profile> {
    decode(&load(&w.narrator_id.to_string(), PROFILE, false)?.ok_or("missing-narrator")?)
}
fn valid(w: &World, p: &Profile) -> R<bool> {
    Ok(roles()? == *w && profile(w)? == *p)
}
fn completed(value: Value) -> Value {
    json!(x::ProviderReply::completed(CONTEXT, value, Value::Null))
}
fn failed(code: &str) -> Value {
    json!(x::ProviderReply {
        status: x::Status::Failed,
        operation: None,
        output_schema: CONTEXT.into(),
        value: Value::Null,
        error: Some(x::Failure {
            code: code.into(),
            outcome: x::Outcome::NotStarted
        }),
        receipt: Value::Null,
        progress: vec![],
        next: None
    })
}
impl Read {
    fn advance(&mut self) -> R<Option<Value>> {
        if !valid(&self.world, &self.profile)? {
            return Err("stale-context");
        }
        if self.names.is_none() {
            let Some(v) = self.rpc.advance(
                "rintawa.character",
                2,
                "rintawa/character/v2",
                json!({"method":"get-actors","itemIds":[self.world.narrator_id,self.world.player_id]}),
            )? else {
                return Ok(None);
            };
            let rows = v["items"].as_array().ok_or("invalid-character-response")?;
            let name = |id: Uuid| -> R<String> {
                rows.iter()
                    .find(|r| r["actorId"] == json!(id))
                    .and_then(|r| r["name"].as_str())
                    .map(str::to_string)
                    .ok_or("missing-character")
            };
            self.names = Some((name(self.world.narrator_id)?, name(self.world.player_id)?));
        }
        if let Some(expected) = &self.expected_names {
            if self.names.as_ref() != Some(expected) {
                return Err("stale-context");
            }
            return Ok(Some(completed(json!({"valid":true}))));
        }
        let docs = [
            &self.profile.instructions,
            &self.profile.post_history_instructions,
            &self.profile.dialogue_examples,
            &self.world.scenario,
        ];
        // Missing optional documents do not need another scheduler turn.
        // Keep the existing bound of one real asset-read step per task,
        // including incremental reads of large documents.
        let mut read_asset = false;
        while self.index < docs.len() {
            if let Some(a) = docs[self.index]
                .as_ref()
                .filter(|_| self.narrator_active || self.index == 3)
            {
                if read_asset {
                    return Ok(None);
                }
                let Some(b) = self.document.read(a, "text/plain", 4 * 1024 * 1024)? else {
                    return Ok(None);
                };
                self.texts
                    .push(String::from_utf8(b).map_err(|_| "invalid-document")?);
                read_asset = true;
            } else {
                self.texts.push(String::new());
            }
            self.index += 1;
        }
        let (name, user) = self.names.as_ref().unwrap();
        let name = self
            .profile
            .prompt_name
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(name);
        let default = if self.classic {
            "Respect the player's agency. Keep each participant's knowledge separate."
        } else {
            DEFAULT
        };
        let instructions = if !self.narrator_active {
            String::new()
        } else if self.texts[0].trim().is_empty() {
            default.into()
        } else {
            expand(&self.texts[0], name, user, default)
        };
        let collection = json!({"contributions":[{"id":"narrator-context","schema":"rintawa.context.narrator@1","value":{"narratorId":self.world.narrator_id,"revision":self.profile.revision,"narratorName":name,"playerName":user,"instructions":instructions,"postHistoryInstructions":expand(&self.texts[1],name,user,""),"dialogueExamples":expand(&self.texts[2],name,user,""),"scenario":expand(&self.texts[3],name,user,"")},"revision":self.profile.revision,"provenance":{"world":self.world,"profile":self.profile,"names":self.names}}],"complete":true,"omittedReason":null});
        if x::encode(&collection)?.len() > self.budget {
            return Err("context-budget-exhausted");
        }
        Ok(Some(completed(collection)))
    }
}
impl Service {
    pub(super) fn len(&self) -> usize {
        self.operations.len()
    }
    pub(super) fn tick(&mut self, now: u64, other_slots: usize) {
        // The parent task supplies one observed monotonic timestamp. A busy
        // clock must never masquerade as expiry or purge terminal evidence.
        self.operations.retain_terminal(|t| t.expires > now);
        for token in self.operations.pending_ids() {
            let w = self.operations.work_mut(&token).unwrap();
            let r = if now >= w.deadline {
                Err("deadline-exhausted")
            } else {
                w.advance()
            };
            let v = match r {
                Ok(None) => continue,
                Ok(Some(v)) => v,
                Err(e) => failed(e),
            };
            let _ = self.operations.finish(
                &token,
                Terminal {
                    value: v,
                    expires: now + 120000,
                },
            );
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
            let r = self.dispatch(&q.caller, &q.payload, now, other_slots);
            if !self.replies.send(q.handle, Some(&response(r))) {
                break;
            }
        }
    }
    fn admit(
        &mut self,
        principal: &runtime_context::Principal,
        world: World,
        profile: Profile,
        (budget, query): (usize, &Value),
        expected_names: Option<(String, String)>,
        limits: (u64, usize),
    ) -> R<Value> {
        let (now, other_slots) = limits;
        if self.operations.len() + other_slots >= 16 {
            return Err("limit-exceeded");
        }
        let token = random()?;
        self.operations
            .admit(
                token.clone(),
                caller(principal),
                Read {
                    world,
                    profile,
                    budget,
                    classic: query["phase"] == "classic",
                    narrator_active: query["narratorActive"] != false,
                    document: Document::default(),
                    index: 0,
                    texts: vec![],
                    rpc: Rpc::default(),
                    names: None,
                    expected_names,
                    deadline: now.saturating_add(120000),
                },
            )
            .map_err(|_| "limit-exceeded")?;
        Ok(
            json!({"status":"pending","operation":token,"outputSchema":CONTEXT,"value":null,"error":null,"receipt":null,"progress":[],"next":null}),
        )
    }
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
        now: u64,
        other_slots: usize,
    ) -> R<Value> {
        match x::decode::<x::ProviderRequest>(bytes)?{
            x::ProviderRequest::Describe=>Ok(json!({"contract":"rintawa.execution-call@1","operations":(["collect","revalidate"].map(|op|json!({"operation":op,"inputSchema":CONTEXT_INPUT,"outputSchema":CONTEXT,"effect":"read","examples":[],"preconditions":["ready native world; owner ACL"],"limits":{"sharedOperations":16,"budgetBytes":57344}})))})),
            x::ProviderRequest::Status{operation,..}=>Ok(self.operations.status(&operation,&caller(p)).map_err(|_|"invalid-operation")?.map(|v|v.value.clone()).unwrap_or(json!({"status":"pending","operation":operation,"outputSchema":CONTEXT,"value":null,"error":null,"receipt":null,"progress":[],"next":null}))),
            x::ProviderRequest::Release{operation}|x::ProviderRequest::Cancel{operation,..}=>{self.operations.release(&operation,&caller(p)).map_err(|_|"invalid-operation")?;Ok(json!({}))}
            x::ProviderRequest::Invoke{operation,input_schema,input,..}=>{
                let r=(||{
                    if input_schema!=CONTEXT_INPUT{return Err("unsupported-schema")}
                    if !admission::permits("rintawa.narrator",p,&operation){return Err("access-denied")}
                    match operation.as_str(){
                        "collect"=>{let budget=input["budgetBytes"].as_u64().filter(|n|*n>0&&*n<=57344).ok_or("invalid-context-request")?;let w=roles()?;let profile=profile(&w)?;self.admit(p,w,profile,(budget as usize,&input["query"]),None,(now,other_slots))},
                        "revalidate"=>{
                            let c=input["captures"].as_array().filter(|a|a.len()==1).ok_or("invalid-captures")?;
                            let w:World=decode(&c[0]["provenance"]["world"])?;
                            let profile:Profile=decode(&c[0]["provenance"]["profile"])?;
                            let names:(String,String)=decode(&c[0]["provenance"]["names"])?;
                            if c[0]["id"]!="narrator-context"||c[0]["revision"]!=profile.revision||!valid(&w,&profile)?{return Err("stale-context")}
                            self.admit(p,w,profile,(57344,&Value::Null),Some(names),(now,other_slots))
                        },
                        _=>Err("unsupported-operation"),
                    }
                })();
                Ok(r.unwrap_or_else(failed))
            }
        }
    }
}
