//! Reproducible non-chat policy, mechanics owner and headless controller.
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{registration, runtime_tasks};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations};
use rintawa_execution_contracts as x;
use rintawa_execution_contracts::guest_admission as admission;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::queries;
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use serde_json::{Value, json};
use std::cell::RefCell;
const ROOT: &str = "1804f8f5-c543-47bc-8037-d600116c1ae4";
const STATE_KEY: &str = "example.counter.state@1";
const CONFIG_KEY: &str = "example.counter.config@1";
struct Backend;
struct Pending {
    ticket: u64,
    value: Value,
}
impl Drop for Pending {
    fn drop(&mut self) {
        let _ = world_data::close(self.ticket);
    }
}
struct Terminal {
    reply: x::ProviderReply,
    expires: u64,
}
fn terminal(reply: x::ProviderReply, now: u64) -> Terminal {
    Terminal {
        reply,
        expires: now.saturating_add(120000),
    }
}
#[derive(Default)]
struct State {
    replies: replies::Replies,
    now: u64,
    task: Option<u64>,
    policy: Option<u64>,
    calls: Option<u64>,
    ops: Operations<Pending, Terminal>,
    controller: Option<(u64, u8)>,
    target: Option<runtime_context::Principal>,
    token: Option<String>,
    done: bool,
    claim: Option<u64>,
    claimed: bool,
}
thread_local! {static LOCAL:RefCell<State>=RefCell::new(State::default());}
fn who(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn data(raw: String) -> Result<Value, &'static str> {
    Ok(x::decode::<Value>(raw.as_bytes())?["data"].clone())
}
fn load(key: &str) -> Option<Value> {
    world_data::load_property(ROOT, key)
        .ok()
        .flatten()
        .and_then(|s| data(s).ok())
}
fn reply(result: Result<Value, &str>) -> Vec<u8> {
    serde_json::to_vec(&match result {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    })
    .unwrap()
}
fn change(key: &str, value: Value) -> Value {
    let (id, version) = key.rsplit_once('@').unwrap();
    json!({"operation":"set-property","item":ROOT,"key":{"id":id,"version":version.parse::<u32>().unwrap()},"data":value})
}
impl exports::rintawa::engine::guest::Guest for Backend {
    fn register() {
        admission::register("example.counter");
        for id in ["example.counter.policy", "example.counter.calls"] {
            registration::define_contract(id, 1, registration::ResolutionPolicy::Multiple).unwrap();
            registration::provide_contract(id, 1, &[]).unwrap();
        }
        for (id, kind) in [
            (
                "example.counter.state",
                world_registration::SchemaKind::Property,
            ),
            (
                "example.counter.config",
                world_registration::SchemaKind::Property,
            ),
            (
                "example.counter.report",
                world_registration::SchemaKind::Property,
            ),
            (
                "example.counter.configure",
                world_registration::SchemaKind::Command,
            ),
            (
                "example.counter.increment",
                world_registration::SchemaKind::Command,
            ),
            (
                "example.counter.record",
                world_registration::SchemaKind::Command,
            ),
        ] {
            world_registration::register_world_schema(
                id,
                1,
                kind,
                world_registration::SchemaOwnership::Exclusive,
                r#"{"type":"object"}"#,
            )
            .unwrap();
        }
    }
    fn start() {
        LOCAL.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(runtime_tasks::spawn_periodic(10).unwrap())
        });
    }
    fn stop() {
        LOCAL.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Backend {
    fn evaluate(raw: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| -> Result<Value, &'static str> {
            let v: Value = x::decode(raw.as_bytes())?;
            if let Some(tx) = admission::evaluate("example.counter", &v)? {
                return Ok(tx);
            }
            let p = &v["payload"];
            let mut changes = vec![];
            match v["schema"].as_str() {
                Some("example.counter.configure@1") => {
                    if v["origin"] != "administrative" {
                        return Err("access-denied");
                    }
                    if world_system_snapshot::load_item(ROOT)
                        .map_err(|_| "unavailable")?
                        .is_none()
                    {
                        changes.push(json!({"operation":"create-object","id":ROOT}));
                    }
                    changes.push(change(CONFIG_KEY, p.clone()));
                    changes.push(change(STATE_KEY, json!({"revision":"1","counter":0})));
                }
                Some("example.counter.increment@1") => {
                    let current = data(
                        world_system_snapshot::load_property(ROOT, STATE_KEY)
                            .map_err(|_| "unavailable")?
                            .ok_or("not-found")?,
                    )?;
                    if current["revision"] != p["expectedRevision"] {
                        return Err("stale-context");
                    }
                    let amount = p["amount"]
                        .as_i64()
                        .filter(|n| *n > 0 && *n <= 100)
                        .ok_or("invalid-amount")?;
                    let next = x::decimal(current["revision"].as_str().ok_or("invalid-state")?)
                        .ok_or("invalid-state")?
                        .checked_add(1)
                        .ok_or("revision-exhausted")?;
                    let count = current["counter"]
                        .as_i64()
                        .ok_or("invalid-state")?
                        .checked_add(amount)
                        .ok_or("counter-exhausted")?;
                    changes.push(change(
                        STATE_KEY,
                        json!({"revision":next.to_string(),"counter":count}),
                    ));
                }
                Some("example.counter.record@1") => {
                    changes.push(change("example.counter.report@1", p.clone()))
                }
                _ => return Err("invalid-command"),
            }
            Ok(json!({"changes":changes}))
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl State {
    fn call(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        let request: x::ProviderRequest = x::decode(bytes)?;
        let caller = who(p);
        match request {
            x::ProviderRequest::Describe => Ok(
                json!({"contract":"rintawa.execution-call@1","operations":[{"operation":"increment","inputSchema":"example.counter.action@1","outputSchema":"example.counter.result@1","effect":"effect","examples":[{"amount":1}],"preconditions":["authorized caller; current counter revision"],"limits":{"maxReceiptBytes":1024}}]}),
            ),
            x::ProviderRequest::Invoke {
                operation,
                input_schema,
                input,
                ..
            } => {
                if !admission::permits("example.counter", p, &operation) {
                    // No World command was submitted: this owner can prove zero effects.
                    let mut rejected = x::ProviderReply::completed(
                        "example.counter.result@1",
                        Value::Null,
                        Value::Null,
                    );
                    rejected.status = x::Status::Failed;
                    rejected.error = Some(x::Failure {
                        code: "access-denied".into(),
                        outcome: x::Outcome::NotStarted,
                    });
                    return Ok(serde_json::to_value(rejected).unwrap());
                }
                if operation != "increment" || input_schema != "example.counter.action@1" {
                    return Err("unsupported-operation");
                }
                let current = load(STATE_KEY).ok_or("not-found")?;
                let amount = input["amount"]
                    .as_i64()
                    .filter(|n| *n > 0 && *n <= 100)
                    .ok_or("invalid-amount")?;
                let next = x::decimal(current["revision"].as_str().ok_or("invalid-state")?)
                    .ok_or("invalid-state")?
                    .checked_add(1)
                    .ok_or("revision-exhausted")?;
                let value = json!({"revision":next.to_string(),"counter":current["counter"].as_i64().ok_or("invalid-state")?.checked_add(amount).ok_or("counter-exhausted")?});
                let token =
                    URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                self.ops
                    .admit(token.clone(), caller.clone(), Pending { ticket: 0, value })
                    .map_err(|_| "limit-exceeded")?;
                match world_data::submit(
                    "example.counter.increment@1",
                    &json!({"amount":amount,"expectedRevision":current["revision"]}).to_string(),
                ) {
                    Ok(t) => self.ops.work_mut(&token).unwrap().ticket = t,
                    Err(_) => {
                        let _ = self.ops.release(&token, &caller);
                        let _ = self.ops.finish(
                            &token,
                            terminal(
                                x::ProviderReply::completed(
                                    "example.counter.result@1",
                                    Value::Null,
                                    Value::Null,
                                ),
                                self.now,
                            ),
                        );
                        return Err("unavailable");
                    }
                }
                Ok(pending(&token))
            }
            x::ProviderRequest::Status { operation, .. } => Ok(
                match self
                    .ops
                    .status(&operation, &caller)
                    .map_err(|_| "invalid-operation")?
                {
                    Some(v) => serde_json::to_value(&v.reply).unwrap(),
                    None => pending(&operation),
                },
            ),
            x::ProviderRequest::Cancel { operation, .. } => {
                self.ops
                    .status(&operation, &caller)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({"status":"requested"}))
            }
            x::ProviderRequest::Release { operation } => {
                self.ops
                    .release(&operation, &caller)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
        }
    }
    fn record(&mut self, value: Value) {
        if let Ok(ticket) = world_data::submit("example.counter.record@1", &value.to_string()) {
            let _ = world_data::close(ticket);
        }
        self.done = true;
    }
    fn drive(&mut self) {
        if self.done {
            if let Some((h, 3)) = self.controller
                && !matches!(transport::poll_query(h), Ok(None))
            {
                let _ = transport::close_query(h);
                self.controller = None;
            }
            return;
        }
        if let Some(ticket) = self.claim {
            match world_data::poll(ticket) {
                Ok(world_data::TicketStatus::Pending) => return,
                Ok(world_data::TicketStatus::Committed) => self.claimed = true,
                _ => self.done = true,
            }
            let _ = world_data::close(ticket);
            self.claim = None;
            if self.done {
                return;
            }
        }
        if !self.claimed && load("example.counter.report@1").is_some() {
            self.done = true;
            return;
        }
        let Some(config) = load(CONFIG_KEY) else {
            return;
        };
        if self.target.is_none() {
            self.target = runtime_context::selected_providers("rintawa.execution", 3)
                .ok()
                .and_then(|rows| {
                    rows.into_iter()
                        .find(|p| Some(p.instance_id.as_str()) == config["runnerInstance"].as_str())
                });
        }
        let Some(target) = self.target.clone() else {
            return;
        };
        let mut stage = 0;
        if let Some((handle, kind)) = self.controller {
            let rows = match transport::poll_query_sourced(handle) {
                Ok(None) => return,
                Ok(Some(rows)) => rows,
                Err(_) => {
                    let _ = transport::close_query(handle);
                    self.controller = None;
                    if kind != 0 {
                        self.record(json!({"error":"unknown-controller-outcome"}));
                    }
                    return;
                }
            };
            let _ = transport::close_query(handle);
            self.controller = None;
            if rows.len() != 1 {
                if kind == 0 {
                    return;
                }
                self.record(json!({"error":"unknown-controller-outcome"}));
                return;
            }
            if rows[0].provider.instance_id != target.instance_id
                || rows[0].provider.component_id != target.component_id
                || rows[0].provider.activation != target.activation
            {
                self.record(json!({"error":"invalid-provider"}));
                return;
            }
            let Ok(value) = x::decode::<Value>(&rows[0].payload) else {
                self.record(json!({"error":"invalid-response"}));
                return;
            };
            if value["ok"] != true {
                self.record(json!({"error":value["error"]}));
                return;
            }
            let value = &value["value"];
            match kind {
                0 => stage = 1,
                1 => {
                    self.token = value["operation"].as_str().map(str::to_owned);
                    stage = 2;
                }
                2 => {
                    if value["status"] != "pending" {
                        self.record(json!({"run":value}));
                        stage = 3
                    } else {
                        stage = 2
                    }
                }
                _ => return,
            }
        } else if self.token.is_some() {
            stage = 2
        }
        if stage == 1 && !self.claimed {
            // Reuse the report property as a pre-begin marker. If the controller
            // crashes after claim, startup must not automatically issue another effect.
            match world_data::submit("example.counter.record@1", r#"{"status":"started"}"#) {
                Ok(ticket) => self.claim = Some(ticket),
                Err(_) => self.done = true,
            }
            return;
        }
        let request = match stage {
            0 => json!({"method":"describe"}),
            1 => {
                let Ok(random) = host::random_bytes(32) else {
                    return;
                };
                let operation = URL_SAFE_NO_PAD.encode(random);
                json!({"method":"begin","operation":operation,"profileId":config["profileId"],"inputSchema":"example.mechanics.input@1","input":{"binding":"mechanics","operation":"increment","inputSchema":"example.counter.action@1","input":{"amount":1}}})
            }
            2 => json!({"method":"status","operation":self.token,"after":null}),
            _ => json!({"method":"release","operation":self.token}),
        };
        match transport::begin_query_peer(x::EXECUTION, request.to_string().as_bytes(), &target) {
            Ok(h) => self.controller = Some((h, stage)),
            Err(_) => {
                if stage != 0 {
                    self.record(json!({"error":"controller-admission-failed"}));
                }
            }
        }
    }
}
fn pending(token: &str) -> Value {
    json!({"status":"pending","operation":token,"outputSchema":"example.counter.result@1","value":null,"error":null,"receipt":null,"progress":[],"next":null})
}
impl exports::rintawa::engine::task_handler::Guest for Backend {
    fn on_task(task: u64) {
        if !queries::flush() {
            return;
        }
        LOCAL.with_borrow_mut(|s| {
            if s.task != Some(task)
                || runtime_context::current()
                    .ok()
                    .is_none_or(|c| c.world_id.is_none())
            {
                return;
            }
            let Ok(now) = host::monotonic_millis() else {
                return;
            };
            s.now = now;
            if s.policy.is_none() {
                s.policy = transport::declare_polled(x::POLICY).ok()
            }
            if s.calls.is_none() {
                s.calls = transport::declare_polled(x::CALL).ok()
            }
            s.ops.retain_terminal(|t| t.expires > now);
            for token in s.ops.pending_ids() {
                let work = s.ops.work_mut(&token).unwrap();
                let result = match world_data::poll(work.ticket) {
                    Ok(world_data::TicketStatus::Pending) => continue,
                    Ok(world_data::TicketStatus::Committed) => x::ProviderReply::completed(
                        "example.counter.result@1",
                        work.value.clone(),
                        work.value.clone(),
                    ),
                    _ => x::ProviderReply {
                        status: x::Status::Unknown,
                        operation: None,
                        output_schema: "example.counter.result@1".into(),
                        value: Value::Null,
                        error: Some(x::Failure {
                            code: "unknown-command".into(),
                            outcome: x::Outcome::Unknown,
                        }),
                        receipt: Value::Null,
                        progress: vec![],
                        next: None,
                    },
                };
                let _ = s.ops.finish(&token, terminal(result, now));
            }
            for (declaration, policy) in [(s.policy, true), (s.calls, false)] {
                let Some(declaration) = declaration else {
                    continue;
                };
                for _ in 0..4 {
                    if !s.replies.flush() {
                        break;
                    }
                    let Ok(Some(query)) = transport::next_query(declaration) else {
                        break;
                    };
                    let result = if policy {
                        (x::decode::<x::PolicyRequest>(&query.payload)).and_then(|request| {
                            if request.method != "step"
                                || request.input_schema != "example.mechanics.input@1"
                                || x::decimal(&request.sequence).is_none()
                                || request.sequence != "0" && request.results.len() != 1
                            {
                                return Err("invalid-policy-request");
                            }
                            let next = if request.sequence == "0" {
                                x::Next::Calls {
                                    calls: vec![{
                                        let mut planned = request.input;
                                        planned
                                            .as_object_mut()
                                            .ok_or("invalid-action-input")?
                                            .insert("id".into(), json!("action"));
                                        x::decode::<x::PlannedCall>(&x::encode(&planned)?)?
                                    }],
                                }
                            } else if request
                                .results
                                .iter()
                                .all(|r| r.status == x::Status::Completed)
                            {
                                x::Next::Finish {
                                    schema: request.results[0].output_schema.clone(),
                                    value: request.results[0].value.clone(),
                                }
                            } else {
                                x::Next::Fail {
                                    code: request.results[0]
                                        .error
                                        .as_ref()
                                        .map(|e| e.code.clone())
                                        .unwrap_or_else(|| "counter-call-failed".into()),
                                }
                            };
                            Ok(serde_json::to_value(x::PolicyReply {
                                continuation: Value::Null,
                                next,
                            })
                            .unwrap())
                        })
                    } else {
                        s.call(&query.caller, &query.payload)
                    };
                    if !s.replies.send(query.handle, Some(&reply(result))) {
                        break;
                    }
                }
            }
            s.drive();
        });
    }
}
rintawa_guest_sdk::domain::export!(Backend with_types_in rintawa_guest_sdk::domain);
