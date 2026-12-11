//! Generic WASM execution service; domain interpretation belongs to providers.
use crate::runner::{Port, Run, Target};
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
use std::{cell::RefCell, collections::BTreeMap};
use uuid::Uuid;
#[path = "settings_runtime.rs"]
mod settings;
struct Backend;
struct Terminal {
    run: Run,
    expires: u64,
}
#[derive(Default)]
struct State {
    replies: replies::Replies,
    task: Option<u64>,
    declaration: Option<u64>,
    maintenance_declaration: Option<u64>,
    maintenance: crate::maintenance::Maintenance,
    runs: Operations<Option<Run>, Terminal>,
    settings: settings::Settings,
}
thread_local! {
    static STATE:RefCell<State>=RefCell::new(State::default());
    static PROFILE_VALIDATION:RefCell<crate::profile_validation::ValidatedRevision>=RefCell::new(Default::default());
}
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn raw_profile(id: Uuid) -> Result<String, &'static str> {
    world_data::load_property(&id.to_string(), x::PROFILE)
        .map_err(|_| "unavailable")?
        .ok_or("profile-not-found")
}
fn profile(id: Uuid) -> Result<x::Profile, &'static str> {
    crate::profile_validation::decode_profile(&raw_profile(id)?)
}
fn resolve(binding: &x::Binding) -> Option<Target> {
    let p = runtime_context::resolve_provider(
        &binding.contract.id,
        binding.contract.version,
        &binding.instance_id,
        &binding.component_id,
    )
    .ok()??;
    Some(Target {
        binding: binding.clone(),
        activation: p.activation,
    })
}

struct Native {
    now: u64,
}
impl Port for Native {
    fn now(&self) -> u64 {
        self.now
    }
    fn profile_revision(&self, id: Uuid) -> Result<String, &'static str> {
        PROFILE_VALIDATION.with_borrow_mut(|cache| cache.revision(id, raw_profile(id)?))
    }
    fn live(&self, target: &Target) -> bool {
        resolve(&target.binding).is_some_and(|p| p.activation == target.activation)
    }
    fn begin(&mut self, target: &Target, payload: &[u8]) -> Result<u64, &'static str> {
        if !queries::flush() {
            return Err("unavailable");
        }
        if !self.live(target) {
            return Err("binding-unavailable");
        }
        transport::begin_query_peer(
            &target.binding.point,
            payload,
            &runtime_context::Principal {
                instance_id: target.binding.instance_id.clone(),
                component_id: target.binding.component_id.clone(),
                activation: target.activation,
            },
        )
        .map_err(|_| "unavailable")
    }
    fn poll(&mut self, target: &Target, handle: u64) -> Result<Option<Value>, &'static str> {
        let Some(rows) = transport::poll_query_sourced(handle).map_err(|error| {
            host::log(
                host::LogLevel::Warn,
                &format!(
                    "Execution transport poll failed for {}: {error:?}",
                    target.binding.contract.id
                ),
            );
            "unavailable"
        })?
        else {
            return Ok(None);
        };
        let row = match rows.as_slice() {
            [row] => row,
            [] => {
                host::log(
                    host::LogLevel::Warn,
                    &format!("No reply from {}", target.binding.contract.id),
                );
                return Err("unavailable");
            }
            _ => return Err("ambiguous-provider"),
        };
        if row.provider.instance_id != target.binding.instance_id
            || row.provider.component_id != target.binding.component_id
            || row.provider.activation != target.activation
        {
            return Err("invalid-provider");
        }
        let response = x::decode::<Value>(&row.payload)?;
        if response["ok"] != true {
            let code = response["error"]["code"]
                .as_str()
                .filter(|code| x::identifier(code))
                .unwrap_or("invalid-error");
            host::log(
                host::LogLevel::Warn,
                &format!(
                    "Execution provider {} rejected protocol request: {code}",
                    target.binding.contract.id
                ),
            );
            return Err("provider-rejected");
        }
        if response
            .as_object()
            .is_none_or(|m| m.len() != 2 || !m.contains_key("value"))
        {
            return Err("invalid-response");
        }
        Ok(Some(response["value"].clone()))
    }
    fn close(&mut self, h: u64) {
        queries::close(h);
    }
}
fn response(result: Result<Value, &'static str>) -> Vec<u8> {
    let v = match result {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    };
    x::encode(&v)
        .unwrap_or_else(|_| br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec())
}
impl exports::rintawa::engine::guest::Guest for Backend {
    fn register() {
        registration::define_contract(
            "rintawa.execution",
            3,
            registration::ResolutionPolicy::Single,
        )
        .expect("execution contract");
        registration::provide_contract("rintawa.execution", 3, &[]).expect("execution provider");
        registration::define_contract(
            x::MAINTENANCE_CONTRACT,
            1,
            registration::ResolutionPolicy::Single,
        )
        .expect("maintenance contract");
        registration::provide_contract(x::MAINTENANCE_CONTRACT, 1, &[])
            .expect("maintenance provider");
        admission::register("rintawa.execution");
        world_registration::register_world_schema(
            "rintawa.execution.profile",
            2,
            world_registration::SchemaKind::Property,
            world_registration::SchemaOwnership::Exclusive,
            &x::profile_schema().to_string(),
        )
        .expect("profile schema");
        world_registration::register_world_schema(
            "rintawa.execution.configure-profile",
            2,
            world_registration::SchemaKind::Command,
            world_registration::SchemaOwnership::Exclusive,
            &x::configuration_command_schema(x::profile_schema()).to_string(),
        )
        .expect("profile command");
        world_registration::register_world_schema(
            "rintawa.execution.set-deadline",
            1,
            world_registration::SchemaKind::Command,
            world_registration::SchemaOwnership::Exclusive,
            &crate::settings::schema().to_string(),
        )
        .expect("deadline command");
    }
    fn start() {
        PROFILE_VALIDATION.with_borrow_mut(|cache| *cache = Default::default());
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(runtime_tasks::spawn_transport_pump(10).expect("execution pump"));
        });
    }
    fn stop() {
        PROFILE_VALIDATION.with_borrow_mut(|cache| *cache = Default::default());
        STATE.with_borrow_mut(|s| {
            for mut work in s.runs.drain_pending().into_iter().flatten() {
                work.cleanup(&mut Native { now: 0 })
            }
            s.settings.close();
            *s = State::default();
        });
    }
}
impl exports::rintawa::engine::world_system::Guest for Backend {
    fn evaluate(raw: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| {
            let envelope: Value = x::decode(raw.as_bytes())?;
            if let Some(value) = admission::evaluate("rintawa.execution", &envelope)? {
                return Ok(value);
            }
            if envelope["schema"] == crate::settings::COMMAND {
                if envelope["origin"] != "system" {
                    return Err("access-denied");
                }
                let set: crate::settings::SetDeadline =
                    x::decode(&x::encode(&envelope["payload"])?)?;
                let raw =
                    world_system_snapshot::load_property(&set.profile_id.to_string(), x::PROFILE)
                        .map_err(|_| "snapshot-unavailable")?
                        .ok_or("profile-not-found")?;
                let current: x::Profile =
                    serde_json::from_value(x::decode::<Value>(raw.as_bytes())?["data"].clone())
                        .map_err(|_| "invalid-profile")?;
                let next = crate::settings::update(&current, &set)?;
                return Ok(
                    json!({"changes":[{"operation":"set-property","item":set.profile_id,"key":{"id":"rintawa.execution.profile","version":2},"data":next}]}),
                );
            }
            if envelope["schema"] != "rintawa.execution.configure-profile@2" {
                return Err("invalid-command");
            }
            let set: x::Configure = serde_json::from_value(envelope["payload"].clone())
                .map_err(|_| "invalid-command")?;
            let id = set.item_id.to_string();
            let item = world_system_snapshot::load_item(&id).map_err(|_| "snapshot-unavailable")?;
            if item.as_ref().is_some_and(|raw| {
                x::decode::<Value>(raw.as_bytes()).is_ok_and(|v| v["kind"] != "object")
            }) {
                return Err("invalid-profile-object");
            }
            let current = world_system_snapshot::load_property(&id, x::PROFILE)
                .map_err(|_| "snapshot-unavailable")?
                .map(|raw| x::decode::<Value>(raw.as_bytes()).map(|v| v["data"].clone()))
                .transpose()?;
            x::configure_changes(
                x::PROFILE,
                &envelope["origin"],
                &set,
                current.as_ref(),
                item.is_some(),
                |v| {
                    serde_json::from_value::<x::Profile>(v.clone())
                        .map_err(|_| "invalid-profile")?
                        .validate()
                },
            )
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e: &str| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Backend {
    fn on_task(task: u64) {
        if !queries::flush() {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task != Some(task)
                || runtime_context::current()
                    .ok()
                    .is_none_or(|c| c.world_id.is_none())
            {
                return;
            }
            // A busy/unavailable clock is not a timestamp or proof of expiry.
            let Ok(now) = host::monotonic_millis() else {
                return;
            };
            s.settings.tick();
            s.runs.retain_terminal(|t| t.expires > now);
            for token in s.runs.pending_ids() {
                let work = s.runs.work_mut(&token).unwrap().as_mut().unwrap();
                work.tick(&mut Native { now });
                if work.finished() {
                    // Move the bounded retained state into the terminal slot; ownership
                    // and released-pending accounting remain in the shared lifecycle.
                    let work = s
                        .runs
                        .work_mut(&token)
                        .unwrap()
                        .take()
                        .expect("pending run");
                    let _ = s.runs.finish(
                        &token,
                        Terminal {
                            run: work,
                            expires: now.saturating_add(120_000),
                        },
                    );
                }
            }
            if s.maintenance_declaration.is_none() {
                s.maintenance_declaration = transport::declare_polled(x::MAINTENANCE).ok();
            }
            if let Some(declaration) = s.maintenance_declaration {
                for _ in 0..8 {
                    if !s.replies.flush() {
                        break;
                    }
                    let Ok(Some(query)) = transport::next_query(declaration) else {
                        break;
                    };
                    let result = s.dispatch_maintenance(&query.caller, &query.payload, now);
                    if !s.replies.send(query.handle, Some(&response(result))) {
                        break;
                    }
                }
            }
            if s.declaration.is_none() {
                s.declaration = transport::declare_polled(x::EXECUTION).ok();
                return;
            }
            let declaration = s.declaration.unwrap();
            for _ in 0..8 {
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(query)) = transport::next_query(declaration) else {
                    break;
                };
                let result = s.dispatch(&query.caller, &query.payload, now);
                if !s.replies.send(query.handle, Some(&response(result))) {
                    break;
                }
            }
        });
    }
}
impl State {
    fn dispatch_maintenance(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
        now: u64,
    ) -> Result<Value, &'static str> {
        let request = x::decode::<x::MaintenanceRequest>(bytes)?;
        let action = match request {
            x::MaintenanceRequest::Acquire { .. } => "maintenance-acquire",
            x::MaintenanceRequest::Renew { .. } => "maintenance-renew",
            x::MaintenanceRequest::Release { .. } => "maintenance-release",
        };
        if !admission::permits("rintawa.execution", p, action) {
            return Err("access-denied");
        }
        let who = caller(p);
        match request {
            x::MaintenanceRequest::Acquire { token } => Ok(
                match self
                    .maintenance
                    .acquire(who, token, now, !self.runs.pending_ids().is_empty())
                {
                    Some(expires) => json!({"status":"held","expires":expires.to_string()}),
                    None => json!({"status":"busy"}),
                },
            ),
            x::MaintenanceRequest::Renew { token } => {
                Ok(match self.maintenance.renew(&who, token, now) {
                    Some(expires) => json!({"status":"held","expires":expires.to_string()}),
                    None => json!({"status":"lost"}),
                })
            }
            x::MaintenanceRequest::Release { token } => {
                self.maintenance.release(&who, token, now);
                Ok(json!({"status":"released"}))
            }
        }
    }
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
        now: u64,
    ) -> Result<Value, &'static str> {
        let request = x::decode::<x::ExecutionRequest>(bytes)?;
        let who = caller(p);
        match request {
            x::ExecutionRequest::Describe => Ok(
                json!({"contract":"rintawa.execution@3","limits":{"profile":x::Limits::default(),"runs":16,"messageBytes":x::MAX_MESSAGE,"progressRecords":32,"terminalMillis":120000,"maxDeadlineMillis":x::MAX_DEADLINE_MILLIS}}),
            ),
            x::ExecutionRequest::Begin {
                operation,
                profile_id,
                input_schema,
                input,
            } => {
                if !admission::permits("rintawa.execution", p, "begin") {
                    return Err("access-denied");
                }
                if self.maintenance.busy(now) {
                    return Err("maintenance-busy");
                }
                let decoded = URL_SAFE_NO_PAD
                    .decode(&operation)
                    .map_err(|_| "invalid-operation")?;
                if decoded.len() != 32 || URL_SAFE_NO_PAD.encode(&decoded) != operation {
                    return Err("invalid-operation");
                }
                let profile = profile(profile_id)?;
                let policy = resolve(&profile.policy).ok_or("policy-unavailable")?;
                let targets = profile
                    .bindings
                    .iter()
                    .map(|b| {
                        (
                            b.key.clone(),
                            resolve(&b.target).unwrap_or(Target {
                                binding: b.target.clone(),
                                activation: 0,
                            }),
                        )
                    })
                    .collect::<BTreeMap<_, _>>();
                let id = world_data::new_item_ids(1).map_err(|_| "unavailable")?[0]
                    .parse::<Uuid>()
                    .map_err(|_| "unavailable")?;
                let deadline_millis = profile.limits.deadline_millis;
                let run = Run::new(
                    id,
                    profile_id,
                    profile,
                    policy,
                    targets,
                    (input_schema, input),
                    now,
                )?;
                self.runs.admit(operation.clone(), who, Some(run)).map_err(
                    |error| match error {
                        rintawa_domain_operations::Error::InvalidOperation => "invalid-operation",
                        rintawa_domain_operations::Error::LimitExceeded => "limit-exceeded",
                    },
                )?;
                Ok(
                    json!({"operation":operation,"status":"pending","deadlineMillis":deadline_millis}),
                )
            }
            x::ExecutionRequest::Recover { operation } => {
                let deadline_millis = match self
                    .runs
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?
                {
                    Some(t) => t.run.deadline_millis(),
                    None => self
                        .runs
                        .work_mut(&operation)
                        .and_then(|run| run.as_ref())
                        .ok_or("invalid-operation")?
                        .deadline_millis(),
                };
                Ok(
                    json!({"operation":operation,"status":"pending","deadlineMillis":deadline_millis}),
                )
            }
            x::ExecutionRequest::Status { operation, after } => {
                match self
                    .runs
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?
                {
                    Some(t) => serde_json::to_value(t.run.report(after.as_deref())?)
                        .map_err(|_| "unavailable"),
                    None => serde_json::to_value(
                        self.runs
                            .work_mut(&operation)
                            .unwrap()
                            .as_mut()
                            .unwrap()
                            .report(after.as_deref())?,
                    )
                    .map_err(|_| "unavailable"),
                }
            }
            x::ExecutionRequest::Cancel { operation } => {
                self.runs
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(Some(run)) = self.runs.work_mut(&operation) {
                    run.cancel()
                }
                Ok(json!({"status":"requested"}))
            }
            x::ExecutionRequest::Release { operation } => {
                self.runs
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(Some(run)) = self.runs.work_mut(&operation) {
                    run.release()
                }
                self.runs
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
        }
    }
}
rintawa_guest_sdk::domain::export!(Backend with_types_in rintawa_guest_sdk::domain);
