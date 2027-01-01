use crate::model::{
    self, COMMAND, Graph, Mutation, RECORD, Result, SUBSCRIPTION, SourceState, Subscription, Window,
};
use crate::observation;
use crate::{affect, automatic, cognition, cycles, enrollment, extraction, setup};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{asset_store, registration, runtime_tasks};
use rintawa_discovery_contracts as discovery;
use rintawa_domain_operations::guest_read_query as owner_reads;
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations, ReadFailure, ReadQuery};
use rintawa_execution_contracts::guest_admission as admission;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::queries;
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use rintawa_inference_contracts::guest_operation::Inference;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::cell::RefCell;
use uuid::Uuid;
#[path = "enrollment_runtime.rs"]
mod enrollment_runtime;
#[path = "execution.rs"]
mod execution;
const POINT: &str = "rintawa/memory/v1";
const CONTRACT: &str = "rintawa.memory";
struct Memory;
#[derive(Clone, Serialize, Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Call {
    BeginEnsureEnrichment {
        item_id: Uuid,
        fields: std::collections::BTreeMap<String, String>,
    },
    GetEnrollmentPolicy {},
    BeginSetEnrollmentPolicy {
        expected_revision: Option<String>,
        enabled: bool,
    },
    GetCognition {
        character_id: Uuid,
    },
    BeginConfigureCognition {
        character_id: Uuid,
        expected_state_revision: Option<String>,
        enabled: bool,
        value: Option<cognition::Cognition>,
    },
    GetExtraction {
        subscription_id: Uuid,
    },
    BeginConfigureExtraction {
        subscription_id: Uuid,
        expected_revision: String,
        settings: extraction::Settings,
    },
    BeginUpdateRecollection {
        record_id: Uuid,
        expected_revision: String,
        body: String,
        status: model::Status,
    },
    BeginSetAutomaticPolicy {
        subscription_id: Uuid,
        expected_revision: String,
        target_messages: u32,
    },
    AutomaticStatus {
        subscription_id: Uuid,
    },
    BeginSetAutomatic {
        subscription_id: Uuid,
        expected_revision: String,
        enabled: bool,
    },
    BeginConfigureCycles {
        character_id: Uuid,
        expected_state_revision: Option<String>,
        enabled: bool,
        settings: cycles::Settings,
    },
    GetAffect {
        character_id: Uuid,
    },
    GetAppraisal {
        record_id: Uuid,
    },
    BeginSetAffect {
        character_id: Uuid,
        expected_state_revision: Option<String>,
        enabled: bool,
    },
    BeginAppraise {
        character_id: Uuid,
        record_id: Uuid,
        expected_state_revision: String,
        expected_record_revision: String,
        elapsed_seconds: u32,
        deltas: affect::Deltas,
    },
    BeginAdvanceAffect {
        character_id: Uuid,
        expected_state_revision: String,
        elapsed_seconds: u32,
    },
    NarrationContext {
        observer_id: Uuid,
        conversation_id: Uuid,
    },
    BeginSetNarration {
        subscription_id: Uuid,
        expected_revision: String,
        enabled: bool,
    },
    Describe,
    Allocate {
        count: u32,
    },
    ListCognition {
        #[serde(default)]
        after: Option<Uuid>,
    },
    ListSubscriptions {
        #[serde(default)]
        after: Option<Uuid>,
    },
    GetSubscription {
        subscription_id: Uuid,
    },
    ListRecords {
        character_id: Uuid,
        #[serde(default)]
        after: Option<Uuid>,
        #[serde(default)]
        view: extraction::RecordView,
    },
    GetRecord {
        record_id: Uuid,
    },
    BeginCreateSubscription {
        subscription_id: Uuid,
        observer_id: Uuid,
        conversation_id: Uuid,
    },
    BeginSetEnabled {
        subscription_id: Uuid,
        expected_revision: String,
        enabled: bool,
    },
    BeginProcess {
        subscription_id: Uuid,
        expected_revision: String,
    },
    BeginObserve {
        character_id: Uuid,
        record_id: Uuid,
        elapsed_seconds: u32,
        reaction: observation::Reaction,
    },
    BeginInterpret {
        character_id: Uuid,
        record_id: Uuid,
        elapsed_seconds: u32,
        event: String,
    },
    BeginCreateAuthored {
        character_id: Uuid,
        record_id: Uuid,
        body: String,
    },
    BeginUpdateRecord {
        record_id: Uuid,
        expected_revision: String,
        body: String,
        status: model::Status,
    },
    Status {
        operation: String,
    },
    Release {
        operation: String,
    },
}
enum AutoPhase {
    Source,
    Recent(Uuid),
    Window(Uuid),
    Claim { head: Uuid, revision: String },
}
enum ObservationInput {
    Ready(observation::Reaction),
    Event(String),
}
struct Work {
    auto_phase: Option<AutoPhase>,
    roles: Option<(Option<Uuid>, Option<Uuid>)>,
    execution: Option<execution::Mode>,
    auto_key: Option<(Uuid, Uuid)>,
    auto_head: Option<Uuid>,
    auto_observation: Option<automatic::Observation>,
    cycle_state: Option<cycles::State>,
    extraction: Option<extraction::State>,
    window: Option<Window>,
    cognitive: Option<cognition::State>,
    observer_profile: Option<Value>,
    perception_query: Option<(u64, u64)>,
    perceived_targets: Option<Vec<extraction::PerceivedTarget>>,
    observer_evidence: Option<Value>,
    analysis_text: Option<String>,
    inference: Option<Inference>,
    abandoned: bool,
    call: Call,
    ids: Vec<String>,
    query: ReadQuery,
    ticket: Option<u64>,
    stage: u8,
    sub: Option<Subscription>,
    captured: Option<SourceState>,
    deadline: u64,
    search_after: Option<Uuid>,
    found: std::collections::BTreeMap<Uuid, Uuid>,
}
impl Drop for Work {
    fn drop(&mut self) {
        self.query.close(queries::close);
        if let Some((handle, _)) = self.perception_query.take() {
            queries::close(handle);
        }
        if let Some(t) = self.ticket.take() {
            let _ = world_data::close(t);
        }
    }
}
struct AutoReport {
    key: (Uuid, Uuid),
    entry: Uuid,
    result: Value,
    observation: Option<automatic::Observation>,
}
struct Terminal {
    result: Value,
    expires: u64,
}
#[derive(Default)]
struct State {
    replies: replies::Replies,
    execution_declaration: Option<u64>,
    enrichment_declaration: Option<u64>,
    now: u64,
    auto_reports: std::collections::VecDeque<AutoReport>,
    enrollment: enrollment_runtime::Worker,
    auto_scan_after: Option<Uuid>,
    auto_scan: std::collections::VecDeque<Uuid>,
    auto_scan_at: u64,
    task: Option<u64>,
    declaration: Option<u64>,
    operations: Operations<Work, Terminal>,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
fn err(e: world_data::Error) -> &'static str {
    match e {
        world_data::Error::AccessDenied => "access-denied",
        world_data::Error::AccessNotActive => "access-not-active",
        world_data::Error::InvalidRequest => "invalid-request",
        world_data::Error::QueueFull => "queue-full",
        world_data::Error::MessageTooLarge => "message-too-large",
        world_data::Error::Unavailable => "unavailable",
    }
}
fn parse(s: String) -> Result<Value> {
    serde_json::from_str(&s).map_err(|_| "invalid-stored-data")
}
fn prop(s: String) -> Result<Value> {
    parse(s)?.get("data").cloned().ok_or("invalid-stored-data")
}
fn read_profile_text(asset: &Value) -> Result<String> {
    if asset.is_null() {
        return Ok(String::new());
    }
    let digest = asset["digest"].as_str().ok_or("invalid-observer")?;
    let size: u64 = asset["size"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or("invalid-observer")?;
    if asset["mediaType"] != "text/plain" || size == 0 || size > 16 * 1024 {
        return Err("observer-profile-too-large");
    }
    let handle = asset_store::open_asset(&asset_store::AssetRef {
        digest: digest.into(),
        size,
        media_type: "text/plain".into(),
    })
    .map_err(|_| "observer-profile-unavailable")?;
    let result = (|| {
        let mut bytes = Vec::with_capacity(size as usize);
        while bytes.len() < size as usize {
            let chunk = asset_store::read_asset(handle, 8192)
                .map_err(|_| "observer-profile-unavailable")?;
            if chunk.is_empty() || bytes.len() + chunk.len() > size as usize {
                return Err("invalid-observer");
            }
            bytes.extend(chunk);
        }
        String::from_utf8(bytes).map_err(|_| "invalid-observer")
    })();
    asset_store::close_asset(handle).map_err(|_| "observer-profile-unavailable")?;
    result
}
fn owner_query(
    query: &mut ReadQuery,
    contract: &str,
    version: u32,
    point: &str,
    call: Value,
) -> Result<Option<Value>> {
    // Only these domain reads may be replayed after an absent reply.
    if !matches!(
        (contract, version, point, call["method"].as_str()),
        (
            "rintawa.chat",
            1,
            "rintawa/chat/v1",
            Some("list" | "source-state" | "recent" | "source-window")
        ) | (
            "rintawa.character",
            2,
            "rintawa/character/v2",
            Some("get" | "get-actors")
        ) | (
            "rintawa.roleplay.workflow",
            2,
            "rintawa/roleplay/v2",
            Some("get-roles" | "get-setup")
        ) | (
            "rintawa.scenes",
            2,
            "rintawa/scenes/v2",
            Some("get-context-members")
        ) | (
            "rintawa.discovery",
            1,
            "rintawa/discovery/v1",
            Some("perspective")
        )
    ) {
        return Err("invalid-request");
    }
    let Some(bytes) = owner_reads::advance(
        query,
        contract,
        version,
        point,
        &serde_json::to_vec(&call).map_err(|_| "invalid-request")?,
    )
    .map_err(|e| match e {
        ReadFailure::Unavailable | ReadFailure::Rejected => "source-unavailable",
        ReadFailure::InvalidResponse => "invalid-source-response",
    })?
    else {
        return Ok(None);
    };
    if bytes.len() > model::MAX_REPLY {
        return Err("invalid-source-response");
    }
    let v: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid-source-response")?;
    if v["ok"] != true {
        let code = v["error"]["code"]
            .as_str()
            .filter(|code| rintawa_execution_contracts::identifier(code))
            .ok_or("invalid-source-response")?;
        host::log(
            host::LogLevel::Warn,
            &format!("Memory owner {contract} rejected read: {code}"),
        );
        return Err("source-unavailable");
    }
    Ok(Some(
        v.get("value").cloned().ok_or("invalid-source-response")?,
    ))
}
struct Live;
struct Snapshot;
fn ids(rows: Vec<String>) -> Result<Vec<Uuid>> {
    rows.into_iter()
        .map(|s| {
            let v = parse(s)?;
            serde_json::from_value(v["item"].clone()).map_err(|_| "invalid-stored-data")
        })
        .collect()
}
impl Graph for Live {
    fn item(&self, id: Uuid) -> Result<Option<Value>> {
        world_data::load_item(&id.to_string())
            .map_err(err)?
            .map(parse)
            .transpose()
    }
    fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
        world_data::load_property(&id.to_string(), key)
            .map_err(err)?
            .map(prop)
            .transpose()
    }
    fn page(&self, key: &str, after: Option<Uuid>) -> Result<Vec<Uuid>> {
        ids(
            world_data::find_properties(key, after.map(|i| i.to_string()).as_deref(), model::PAGE)
                .map_err(err)?,
        )
    }
    fn page_values(
        &self,
        key: &str,
        after: Option<Uuid>,
        limit: u32,
    ) -> Result<(Vec<(Uuid, Value)>, bool)> {
        let cursor = after.map(|id| id.to_string());
        let mut limit = limit.clamp(1, 32);
        loop {
            match world_data::find_properties(key, cursor.as_deref(), limit) {
                Ok(rows) => {
                    let complete = rows.len() < limit as usize;
                    let rows = rows
                        .into_iter()
                        .map(|row| {
                            let mut value = parse(row)?;
                            let id = serde_json::from_value(value["item"].take())
                                .map_err(|_| "invalid-stored-data")?;
                            let data = value
                                .as_object_mut()
                                .and_then(|v| v.remove("data"))
                                .ok_or("invalid-stored-data")?;
                            Ok((id, data))
                        })
                        .collect::<Result<_>>()?;
                    return Ok((rows, complete));
                }
                Err(world_data::Error::MessageTooLarge) if limit > 1 => limit /= 2,
                Err(error) => return Err(err(error)),
            }
        }
    }
}
impl Graph for Snapshot {
    fn item(&self, id: Uuid) -> Result<Option<Value>> {
        world_system_snapshot::load_item(&id.to_string())
            .map_err(|_| "snapshot-unavailable")?
            .map(parse)
            .transpose()
    }
    fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
        world_system_snapshot::load_property(&id.to_string(), key)
            .map_err(|_| "snapshot-unavailable")?
            .map(prop)
            .transpose()
    }
    fn page(&self, key: &str, after: Option<Uuid>) -> Result<Vec<Uuid>> {
        ids(world_system_snapshot::find_properties(
            key,
            after.map(|i| i.to_string()).as_deref(),
            model::PAGE,
        )
        .map_err(|_| "snapshot-unavailable")?)
    }
}
fn page_subs(after: Option<Uuid>) -> Result<Value> {
    let ids = Live.page(SUBSCRIPTION, after)?;
    let items: Vec<_> = ids
        .iter()
        .map(|id| subscription_dto(*id))
        .collect::<Result<_>>()?;
    Ok(
        json!({"items":items,"next":if ids.len()==model::PAGE as usize{ids.last().copied()}else{None}}),
    )
}
fn subscription_dto(id: Uuid) -> Result<Value> {
    let mut v = model::dto(id, model::subscription(&Live, id)?, false);
    v["narrationEnabled"] = json!(model::narration_enabled(&Live, id)?);
    v["automaticEnabled"] = json!(automatic::enabled(&Live, id)?);
    Ok(v)
}

fn response(r: Result<Value>) -> Vec<u8> {
    let v = match r {
        Ok(v) => json!({"ok":true,"value":v}),
        Err(e) => json!({"ok":false,"error":{"code":e}}),
    };
    match serde_json::to_vec(&v) {
        Ok(b) if b.len() <= model::MAX_REPLY => b,
        _ => br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec(),
    }
}
impl exports::rintawa::engine::guest::Guest for Memory {
    fn register() {
        admission::register("rintawa.memory");
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Single)
            .expect("Memory contract");
        registration::provide_contract(CONTRACT, 1, &[]).expect("Memory provider");
        registration::define_contract(
            discovery::ENRICHER,
            1,
            registration::ResolutionPolicy::Multiple,
        )
        .expect("enrichment contract");
        registration::provide_contract(discovery::ENRICHER, 1, &[]).expect("psychology enrichment");
        let seed_schema = setup::schema().to_string();
        for (key, kind, schema) in [
            (
                setup::COMMAND,
                world_registration::SchemaKind::Command,
                seed_schema.as_str(),
            ),
            (
                extraction::STATE,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::STATE,
            ),
            (
                extraction::RECORD,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::RECORD,
            ),
            (
                extraction::COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::COMMAND,
            ),
            (
                extraction::PROCESS,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::PROCESS,
            ),
            (
                enrollment::POLICY,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::ENROLLMENT_POLICY,
            ),
            (
                enrollment::CONFIGURE,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::ENROLLMENT_CONFIGURE,
            ),
            (
                enrollment::ENROLL,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::ENROLLMENT_ENROLL,
            ),
            (
                cognition::STATE,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::COGNITION_STATE,
            ),
            (
                cognition::COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::COGNITION_COMMAND,
            ),
            (
                automatic::POLICY,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::AUTOMATIC_POLICY,
            ),
            (
                automatic::POLICY_COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::AUTOMATIC_POLICY_COMMAND,
            ),
            (
                automatic::STATE,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::AUTOMATIC_STATE,
            ),
            (
                automatic::COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::AUTOMATIC_COMMAND,
            ),
            (
                cycles::COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::CYCLES_COMMAND,
            ),
            (
                cycles::PROCESS,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::CYCLES_PROCESS,
            ),
            (
                affect::STATE,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::AFFECT_STATE,
            ),
            (
                affect::APPRAISAL,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::AFFECT_APPRAISAL,
            ),
            (
                observation::COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::OBSERVE,
            ),
            (
                affect::COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::AFFECT_COMMAND,
            ),
            (
                model::NARRATION_COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::MODEL_NARRATION_COMMAND,
            ),
            (
                model::NARRATION,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::MODEL_NARRATION,
            ),
            (
                SUBSCRIPTION,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::MODEL_SUBSCRIPTION,
            ),
            (
                RECORD,
                world_registration::SchemaKind::Property,
                crate::extraction_schemas::MODEL_RECORD,
            ),
            (
                COMMAND,
                world_registration::SchemaKind::Command,
                crate::extraction_schemas::MODEL_COMMAND,
            ),
        ] {
            world_registration::register_world_schema(
                key.rsplit_once('@').unwrap().0,
                key.rsplit_once('@').unwrap().1.parse().unwrap(),
                kind,
                world_registration::SchemaOwnership::Exclusive,
                schema,
            )
            .expect("Memory schema");
        }
    }
    fn start() {
        let task = runtime_tasks::spawn_transport_pump(10).expect("Memory task");
        STATE.with_borrow_mut(|s| {
            *s = State {
                task: Some(task),
                ..State::default()
            }
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Memory {
    fn evaluate(
        command: String,
    ) -> std::result::Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| {
            let e = rintawa_execution_contracts::decode::<Value>(command.as_bytes())?;
            if let Some(tx) = admission::evaluate("rintawa.memory", &e)? {
                return Ok(tx);
            }
            if e["schema"] == setup::COMMAND {
                return setup::ensure(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == enrollment::CONFIGURE {
                return enrollment::configure(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == enrollment::ENROLL {
                return enrollment::enroll(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == cognition::COMMAND {
                return cognition::configure(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == extraction::COMMAND {
                return extraction::changes(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == extraction::PROCESS {
                return extraction::process(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == automatic::POLICY_COMMAND {
                return automatic::configure_policy(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == automatic::COMMAND {
                return automatic::configure(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == cycles::COMMAND {
                return cycles::configure(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == cycles::PROCESS {
                return cycles::process(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == observation::COMMAND {
                return observation::changes(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] == affect::COMMAND {
                return affect::changes(
                    &Snapshot,
                    model::decode(e["payload"].clone(), "invalid-command")?,
                );
            }
            if e["schema"] != COMMAND && e["schema"] != model::NARRATION_COMMAND {
                return Err("invalid-command");
            }
            let m: Mutation = model::decode(e["payload"].clone(), "invalid-command")?;
            if matches!(m, Mutation::SetNarration { .. })
                != (e["schema"] == model::NARRATION_COMMAND)
            {
                return Err("invalid-command");
            }
            model::changes(&Snapshot, m)
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Memory {
    fn on_task(h: u64) {
        if !queries::flush() {
            return;
        }
        let Ok(ctx) = runtime_context::current() else {
            return;
        };
        if ctx.world_id.is_none()
            || !runtime_context::selected_providers(CONTRACT, 1).is_ok_and(|p| {
                p.len() == 1
                    && p[0].instance_id == ctx.principal.instance_id
                    && p[0].component_id == ctx.principal.component_id
                    && p[0].activation == ctx.principal.activation
            })
        {
            return;
        }
        let Ok(now) = host::monotonic_millis() else {
            return;
        };
        STATE.with_borrow_mut(|s| {
            s.now = now;
            s.operations.retain_terminal(|t| t.expires > now);
            if s.task != Some(h) {
                return;
            }
            s.poll();
            s.schedule_automatic(&ctx);
            s.enrollment.tick(now);
            s.execution_tick();
            for point in [POINT, discovery::ENRICH_POINT] {
                let slot = if point == POINT {
                    &mut s.declaration
                } else {
                    &mut s.enrichment_declaration
                };
                let Some(d) = *slot else {
                    *slot = transport::declare_polled(point).ok();
                    continue;
                };
                for _ in 0..4 {
                    if !s.replies.flush() {
                        break;
                    }
                    let Ok(Some(q)) = transport::next_query(d) else {
                        break;
                    };
                    let result = if point == discovery::ENRICH_POINT {
                        match rintawa_execution_contracts::decode::<Value>(&q.payload)
                            .ok()
                            .and_then(|v| v["method"].as_str().map(str::to_owned))
                            .as_deref()
                        {
                            Some("describe") => Ok(json!(setup::descriptor())),
                            Some(discovery::ENRICH | "status" | "release") => {
                                s.dispatch(&ctx, &q.caller, &q.payload)
                            }
                            _ => Err("invalid-request"),
                        }
                    } else {
                        s.dispatch(&ctx, &q.caller, &q.payload)
                    };
                    if !s.replies.send(q.handle, Some(&response(result))) {
                        break;
                    }
                }
            }
        });
    }
}
impl State {
    fn dispatch(
        &mut self,
        _ctx: &runtime_context::Context,
        p: &runtime_context::Principal,
        b: &[u8],
    ) -> Result<Value> {
        if b.len() > model::MAX_REPLY {
            return Err("message-too-large");
        }
        // Parse original bytes first to reject duplicate fields, then roundtrip for canonical UUIDs/nulls.
        let c: Call = serde_json::from_slice(b).map_err(|_| "invalid-request")?;
        let v: Value = serde_json::from_slice(b).map_err(|_| "invalid-request")?;
        if !matches!(c, Call::Status { .. } | Call::Release { .. })
            && !admission::permits(
                "rintawa.memory",
                p,
                v["method"].as_str().ok_or("invalid-request")?,
            )
        {
            return Err("access-denied");
        }

        // Optional paging fields are the only omitted nullable values.
        let mut canonical = serde_json::to_value(&c).map_err(|_| "invalid-request")?;
        if v.get("after").is_none() {
            canonical.as_object_mut().unwrap().remove("after");
        }
        if canonical != v {
            return Err("invalid-request");
        }
        let who = rintawa_domain_operations::caller(p);
        match &c {
            Call::GetEnrollmentPolicy {} => return enrollment::inspect(&Live),
            Call::GetCognition { character_id } => {
                return Ok(
                    json!({"characterId":character_id,"state":cognition::character_state(&Live,*character_id)?}),
                );
            }
            Call::GetExtraction { subscription_id } => {
                return Ok(
                    json!({"subscriptionId":subscription_id,"state":extraction::state(&Live,*subscription_id)?}),
                );
            }
            Call::AutomaticStatus { subscription_id } => {
                let sub = model::subscription(&Live, *subscription_id)?;
                let key = (sub.observer_id, sub.conversation_id);
                let pending = self.operations.pending_ids().into_iter().find_map(|id| {
                    self.operations
                        .work_mut(&id)
                        .and_then(|w| (w.auto_key == Some(key)).then_some(w.auto_head))
                        .flatten()
                });
                let report = if let Some(entry) = pending {
                    json!({"status":"pending","entryId":entry})
                } else {
                    self.auto_reports
                        .iter()
                        .find(|r| r.key == key)
                        .map(|r| json!({"entryId":r.entry,"result":r.result}))
                        .unwrap_or(Value::Null)
                };
                return Ok(
                    json!({"subscriptionId":subscription_id,"enabled":automatic::enabled(&Live,*subscription_id)?,"targetMessages":automatic::target(&Live,*subscription_id)?,"report":report}),
                );
            }
            Call::GetAffect { character_id } => return affect::inspect(&Live, *character_id),
            Call::GetAppraisal { record_id } => {
                return Ok(
                    json!({"recordId":record_id,"appraisal":affect::appraisal(&Live,*record_id)?}),
                );
            }
            Call::Describe => {
                return Ok(
                    json!({"contract":"rintawa.memory@1","authorInspector":true,"observations":true}),
                );
            }
            Call::Allocate { count } => {
                if !(1..=3).contains(count) {
                    return Err("invalid-request");
                }
                return Ok(json!(world_data::new_item_ids(*count).map_err(err)?));
            }
            Call::Status { operation } => {
                return Ok(self
                    .operations
                    .status(operation, &who)
                    .map_err(|_| "invalid-operation")?
                    .map(|t| t.result.clone())
                    .unwrap_or(json!({"status":"pending"})));
            }
            Call::Release { operation } => {
                if let Some(w) = self
                    .operations
                    .pending_mut(operation, &who)
                    .map_err(|_| "invalid-operation")?
                {
                    w.abandoned = true;
                }
                self.operations
                    .release(operation, &who)
                    .map_err(|_| "invalid-operation")?;
                return Ok(Value::Null);
            }
            Call::ListCognition { after } => {
                let ids = Live.page(cognition::STATE, *after)?;
                let next = if ids.len() == model::PAGE as usize {
                    ids.last().copied()
                } else {
                    None
                };
                return Ok(json!({"items":ids,"next":next}));
            }
            Call::ListSubscriptions { after } => return page_subs(*after),
            Call::GetSubscription { subscription_id } => {
                return subscription_dto(*subscription_id);
            }
            _ => {}
        }
        self.admit(c, who, None)
    }
    fn admit(&mut self, c: Call, who: Caller, execution: Option<execution::Mode>) -> Result<Value> {
        let ids = match &c {
            Call::BeginEnsureEnrichment { item_id, .. } => vec![item_id.to_string()],
            Call::BeginSetEnrollmentPolicy { .. } => vec![enrollment::ROOT.to_string()],
            Call::BeginConfigureCognition { character_id, .. } => vec![character_id.to_string()],
            Call::BeginConfigureExtraction {
                subscription_id, ..
            } => vec![subscription_id.to_string()],
            Call::BeginUpdateRecollection { record_id, .. } => vec![record_id.to_string()],
            Call::BeginSetAutomaticPolicy {
                subscription_id, ..
            } => vec![subscription_id.to_string()],
            Call::BeginSetAutomatic {
                subscription_id, ..
            } => vec![subscription_id.to_string()],
            Call::BeginConfigureCycles { character_id, .. } => vec![character_id.to_string()],
            Call::BeginSetAffect { character_id, .. }
            | Call::BeginAdvanceAffect { character_id, .. }
            | Call::BeginAppraise { character_id, .. } => vec![character_id.to_string()],
            Call::BeginCreateSubscription {
                subscription_id, ..
            }
            | Call::BeginSetNarration {
                subscription_id, ..
            }
            | Call::BeginSetEnabled {
                subscription_id, ..
            }
            | Call::BeginProcess {
                subscription_id, ..
            } => vec![subscription_id.to_string()],
            Call::BeginObserve { record_id, .. }
            | Call::BeginInterpret { record_id, .. }
            | Call::BeginCreateAuthored { record_id, .. }
            | Call::BeginUpdateRecord { record_id, .. } => vec![record_id.to_string()],
            _ => vec![],
        };
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        let deadline = host::monotonic_millis()
            .map_err(|_| "unavailable")?
            .saturating_add(
                if matches!(c, Call::BeginProcess { .. } | Call::BeginInterpret { .. }) {
                    u64::from(rintawa_inference_contracts::execution::MAX_REQUEST_TIMEOUT_MILLIS)
                        + 40_000
                } else {
                    150_000
                },
            );
        self.operations
            .admit(
                token.clone(),
                who.clone(),
                Work {
                    execution,
                    auto_phase: None,
                    roles: None,
                    auto_key: None,
                    auto_head: None,
                    auto_observation: None,
                    cycle_state: None,
                    extraction: None,
                    window: None,
                    cognitive: None,
                    observer_profile: None,
                    perception_query: None,
                    perceived_targets: None,
                    observer_evidence: None,
                    analysis_text: None,
                    inference: None,
                    abandoned: false,
                    call: c,
                    ids: ids.clone(),
                    query: ReadQuery::default(),
                    ticket: None,
                    stage: 0,
                    sub: None,
                    captured: None,
                    deadline,
                    search_after: None,
                    found: Default::default(),
                },
            )
            .map_err(|_| "limit-exceeded")?;
        Ok(json!({"status":"pending","operation":token,"itemIds":ids}))
    }
    fn schedule_automatic(&mut self, ctx: &runtime_context::Context) {
        let automatic_pending = self.operations.pending_ids().into_iter().any(|token| {
            self.operations
                .work_mut(&token)
                .is_some_and(|work| work.auto_key.is_some())
        });
        if self.operations.len() >= 16
            || !automatic::scan_due(self.now, &mut self.auto_scan_at, automatic_pending)
        {
            return;
        }
        if self.auto_scan.is_empty() {
            let Ok(rows) = Live.page(SUBSCRIPTION, self.auto_scan_after) else {
                return;
            };
            self.auto_scan_after = if rows.len() < model::PAGE as usize {
                None
            } else {
                rows.last().copied()
            };
            self.auto_scan.extend(rows);
        }
        let Some(id) = self.auto_scan.pop_front() else {
            return;
        };
        let Ok(sub) = model::subscription(&Live, id) else {
            return;
        };
        if !sub.enabled || !automatic::enabled(&Live, id).unwrap_or(false) {
            return;
        }
        let key = (sub.observer_id, sub.conversation_id);
        if self.operations.pending_ids().into_iter().any(|token| {
            self.operations.work_mut(&token).is_some_and(|work| matches!(work.call, Call::BeginProcess { subscription_id, .. } if subscription_id == id))
        }) { return; }
        let who = rintawa_domain_operations::caller(&ctx.principal);
        let Ok(admitted) = self.admit(
            Call::BeginProcess {
                subscription_id: id,
                expected_revision: sub.revision,
            },
            who.clone(),
            None,
        ) else {
            return;
        };
        let Some(token) = admitted["operation"].as_str() else {
            return;
        };
        let work = self.operations.work_mut(token).unwrap();
        work.auto_key = Some(key);
        work.auto_observation = self
            .auto_reports
            .iter()
            .find(|report| report.key == key)
            .and_then(|report| report.observation.clone());
        work.auto_phase = Some(AutoPhase::Source);
        // Reuse the existing released-pending quota and native cleanup.
        let _ = self.operations.release(token, &who);
    }
    fn poll(&mut self) {
        for token in self.operations.pending_ids() {
            let work = self.operations.work_mut(&token).unwrap();
            let result = match work.advance(self.now) {
                Ok(Some(v)) => Some(v),
                Err(e) => Some(json!({"status":"failed","reason":e})),
                _ => None,
            };
            if let Some(result) = result {
                if work.auto_key.is_some() && result["status"] == "failed" {
                    host::log(
                        host::LogLevel::Warn,
                        &format!(
                            "Automatic psychology processing failed: {}",
                            result["reason"].as_str().unwrap_or("unknown")
                        ),
                    );
                }
                if let (Some(key), Some(entry)) = (work.auto_key, work.auto_head) {
                    self.auto_reports.retain(|r| r.key != key);
                    if self.auto_reports.len() >= 16 {
                        self.auto_reports.pop_front();
                    }
                    self.auto_reports.push_back(AutoReport {
                        key,
                        entry,
                        result: result.clone(),
                        observation: work.auto_observation.take(),
                    });
                }
                let result = work
                    .execution
                    .as_ref()
                    .map(|e| e.finish(result.clone()))
                    .unwrap_or(result);
                let _ = self.operations.finish(
                    &token,
                    Terminal {
                        result,
                        expires: self.now.saturating_add(120000),
                    },
                );
            }
        }
    }
}
impl Work {
    fn advance_automatic(&mut self, now: u64) -> Result<Option<Value>> {
        if now >= self.deadline {
            return Err("automatic-timeout");
        }
        let Call::BeginProcess {
            subscription_id,
            expected_revision,
        } = self.call.clone()
        else {
            return Err("invalid-operation");
        };
        let sub = model::subscription(&Live, subscription_id)?;
        let flag = automatic::state(&Live, subscription_id)?.ok_or("automatic-disabled")?;
        if !sub.enabled || !flag.enabled {
            return Err("automatic-disabled");
        }
        if !self.read_roles()? {
            return Ok(None);
        }
        if self.excluded(sub.observer_id) {
            return Ok(Some(json!({"status":"skipped","reason":"role-excluded"})));
        }
        match self.auto_phase.as_ref().unwrap() {
            AutoPhase::Source => {
                if sub.revision != *expected_revision {
                    return Err("revision-conflict");
                }
                let Some(value) = self.query(
                    "rintawa.chat",
                    1,
                    "rintawa/chat/v1",
                    json!({"method":"source-state","conversationId":sub.conversation_id}),
                )?
                else {
                    return Ok(None);
                };
                let captured: SourceState = model::decode(value, "invalid-source-response")?;
                captured.validate(&sub)?;
                if !automatic::pending(&flag, captured.head_entry_id)
                    || captured.head_entry_id == sub.last_entry_id
                {
                    return Ok(Some(json!({"status":"skipped","reason":"no-new-response"})));
                }
                let head = captured.head_entry_id.unwrap();
                if self
                    .auto_observation
                    .as_ref()
                    .is_some_and(|observation| observation.matches(head, &expected_revision, now))
                {
                    // Preserve the original report and expiration; do not read the
                    // same short window repeatedly until its head or settings change.
                    return Ok(Some(
                        json!({"status":"skipped","reason":"unchanged-short-window"}),
                    ));
                }
                self.auto_observation = None;
                self.captured = Some(captured);
                self.auto_phase = Some(AutoPhase::Recent(head));
            }
            AutoPhase::Recent(head) => {
                let head = *head;
                if sub.revision != *expected_revision {
                    return Err("revision-conflict");
                }
                let Some(value) = self.query(
                    "rintawa.chat",
                    1,
                    "rintawa/chat/v1",
                    json!({"method":"recent","conversationId":sub.conversation_id}),
                )?
                else {
                    return Ok(None);
                };
                if !automatic::assistant_head(&value, head)? {
                    return Ok(Some(
                        json!({"status":"skipped","reason":"not-assistant-response"}),
                    ));
                }
                self.auto_phase = Some(AutoPhase::Window(head));
            }
            AutoPhase::Window(head) => {
                let head = *head;
                if sub.revision != expected_revision {
                    return Err("revision-conflict");
                }
                let cap = self.captured.clone().unwrap();
                let Some(v)=self.query("rintawa.chat",1,"rintawa/chat/v1",json!({"method":"source-window","conversationId":sub.conversation_id,"format":sub.source_format,"headEntryId":cap.head_entry_id,"afterEntryId":sub.last_entry_id}))?else{return Ok(None)};
                let w: Window = model::decode(v, "invalid-source-response")?;
                w.validate(&cap, &sub)?;
                let target = automatic::target(&Live, subscription_id)?;
                let Some(claim) = automatic::claim(subscription_id, &sub, head, &w, target) else {
                    self.auto_head = Some(head);
                    self.auto_observation =
                        Some(automatic::Observation::new(head, expected_revision, now));
                    return Ok(Some(
                        json!({"status":"waiting","available":w.items.len(),"target":target}),
                    ));
                };
                let revision = model::next(&sub.revision, &expected_revision)?;
                self.sub = Some(sub);
                self.window = Some(w);
                self.ticket = Some(
                    world_data::submit(
                        automatic::COMMAND,
                        &serde_json::to_string(&claim).map_err(|_| "invalid-request")?,
                    )
                    .map_err(err)?,
                );
                self.auto_head = Some(head);
                self.auto_phase = Some(AutoPhase::Claim { head, revision });
            }
            AutoPhase::Claim { head, revision } => {
                let (head, revision) = (*head, revision.clone());
                let ticket = self.ticket.ok_or("invalid-operation")?;
                let committed = match world_data::poll(ticket) {
                    Ok(world_data::TicketStatus::Pending) => return Ok(None),
                    Ok(world_data::TicketStatus::Committed) => true,
                    Ok(world_data::TicketStatus::Failed(_)) => false,
                    // Read back exact marker and CAS revision; never assume a lost claim succeeded.
                    Err(_) => flag.after_entry_id == Some(head) && sub.revision == revision,
                };
                let _ = world_data::close(ticket);
                self.ticket = None;
                if !committed {
                    return Ok(Some(
                        json!({"status":"unknown","reason":"automatic-claim-unconfirmed"}),
                    ));
                }
                let mut expected = self.sub.take().unwrap();
                expected.revision = revision.clone();
                if sub != expected || flag.after_entry_id != Some(head) {
                    return Err("automatic-settings-changed");
                }
                self.call = Call::BeginProcess {
                    subscription_id,
                    expected_revision: revision,
                };
                self.auto_phase = None;
                self.sub = Some(sub);
                let window = self.window.take().unwrap();
                return self.process_window(subscription_id, window);
            }
        }
        Ok(None)
    }
    fn process_window(&mut self, subscription_id: Uuid, w: Window) -> Result<Option<Value>> {
        let s = self.sub.clone().unwrap();
        let cap = self.captured.clone().unwrap();
        let cycle = cycles::state(&Live, subscription_id)?.filter(|s| s.automatic_enabled);
        let extract = extraction::state(&Live, subscription_id)?;
        let cognitive = cognition::state(&Live, subscription_id)?;
        let joint = extract.settings.enabled
            || cognitive.as_ref().is_some_and(|s| {
                s.enabled || (cycle.is_some() && !s.value.relationships.is_empty())
            });
        if cycle.is_some() || joint {
            let batch = cycle.as_ref().map_or(8, |s| s.settings.batch_size).min(
                if extract.settings.enabled {
                    extract.settings.batch_size
                } else {
                    8
                },
            );
            let mut w = w;
            w.items.truncate(batch);
            w.next_entry_id = w.items.last().map(|e| e.entry_id);
            w.complete = w.next_entry_id == cap.head_entry_id;
            w.validate(&cap, &s)?;
            self.cycle_state = cycle;
            self.cognitive = cognitive;
            self.extraction = joint.then_some(extract);
            self.window = Some(w);
            return Ok(None);
        }
        let record_ids = world_data::new_item_ids(w.items.len() as u32)
            .map_err(err)?
            .into_iter()
            .map(|id| Uuid::parse_str(&id).map_err(|_| "unavailable"))
            .collect::<Result<Vec<_>>>()?;
        self.submit(Mutation::Process {
            subscription_id,
            expected: s,
            captured: cap,
            window: Box::new(w),
            record_ids,
        })
    }
    fn advance_cycle(&mut self, subscription_id: Uuid) -> Result<Option<Value>> {
        if self.observer_profile.is_none() {
            let observer = self.sub.as_ref().unwrap().observer_id;
            let Some(actor) = self.query(
                "rintawa.character",
                2,
                "rintawa/character/v2",
                json!({"method":"get","itemId":observer}),
            )?
            else {
                return Ok(None);
            };
            if actor["id"] != json!(observer) {
                return Err("invalid-observer");
            }
            let name = actor["profile"]["name"]
                .as_str()
                .filter(|s| s.len() <= 512)
                .ok_or("invalid-observer")?;
            let profile = &actor["profile"];
            self.observer_profile = Some(
                if self.extraction.as_ref().is_some_and(|s| s.settings.enabled)
                    || self.cognitive.as_ref().is_some_and(|s| s.enabled)
                {
                    json!({"name":name,"description":read_profile_text(&profile["description"])?,
                    "personality":read_profile_text(&profile["personality"])?})
                } else {
                    json!({"name":name})
                },
            );
            self.observer_evidence = Some(actor);
            return Ok(None);
        }
        if self.perceived_targets.is_none() && !self.resolve_perception_targets()? {
            return Ok(None);
        }
        if self.inference.is_none() && self.analysis_text.is_none() {
            if self.auto_key.is_some()
                && (!automatic::enabled(&Live, subscription_id)?
                    || model::subscription(&Live, subscription_id)? != *self.sub.as_ref().unwrap())
            {
                return Err("automatic-settings-changed");
            }
            let observer = self.sub.as_ref().unwrap().observer_id;
            let profile = self.observer_profile.as_ref().unwrap();
            let analysis_window = self.analysis_window();
            let window = &analysis_window;
            let (prompt, schema, limit) = if let Some(s) = &self.extraction {
                (
                    extraction::perception_prompt(
                        extraction::prompt(
                            &s.settings,
                            self.cycle_state.as_ref(),
                            self.cognitive.as_ref(),
                            observer,
                            profile,
                            window,
                        )?,
                        self.perceived_targets.as_deref().unwrap_or_default(),
                    )?,
                    extraction::perception_schema(
                        extraction::response_schema(
                            &s.settings,
                            self.cycle_state.as_ref(),
                            self.cognitive.as_ref(),
                            observer,
                            window,
                        ),
                        self.perceived_targets.as_deref().unwrap_or_default(),
                        window,
                    ),
                    16 * 1024,
                )
            } else {
                (
                    cycles::prompt(
                        self.cycle_state.as_ref().unwrap(),
                        observer,
                        profile["name"].as_str().unwrap(),
                        window,
                    )?,
                    cycles::response_schema(),
                    4096,
                )
            };
            self.inference = Some(Inference::with_limit(
                prompt,
                limit,
                None,
                Some(schema),
                if self.auto_key.is_some() {
                    rintawa_inference_contracts::execution::GenerationClass::Background
                } else {
                    rintawa_inference_contracts::execution::GenerationClass::Interactive
                },
            )?);
            return Ok(None);
        }
        if self.analysis_text.is_none() {
            let Some(result) = self.inference.as_mut().unwrap().poll(false) else {
                return Ok(None);
            };
            self.inference = None;
            self.analysis_text = Some(match result {
                Ok(text) => text,
                Err(failure) => {
                    host::log(
                        host::LogLevel::Warn,
                        &format!(
                            "Memory inference failed: {} ({:?})",
                            failure.code, failure.outcome
                        ),
                    );
                    if self.auto_key.is_some()
                        && failure.outcome == rintawa_execution_contracts::Outcome::Unknown
                    {
                        return Ok(Some(json!({"status":"unknown","reason":failure.code})));
                    }
                    return Err("inference-failed");
                }
            });
            return Ok(None);
        }
        // The analysis used a pinned prefix, not an arbitrary later history;
        // verify exact immutable attribution and message revisions again.
        let sub = self.sub.clone().unwrap();
        let cap = self.captured.clone().unwrap();
        if self.stage == 0 {
            let Some(v)=self.query("rintawa.chat",1,"rintawa/chat/v1",
                json!({"method":"source-window","conversationId":sub.conversation_id,
                       "format":sub.source_format,"headEntryId":cap.head_entry_id,"afterEntryId":sub.last_entry_id}))?
                else{return Ok(None)};
            let current: Window = model::decode(v, "invalid-source-response")?;
            current.validate(&cap, &sub)?;
            let analyzed = self.window.as_ref().unwrap();
            if !current.items.starts_with(&analyzed.items) {
                return Err("source-changed");
            }
            self.stage = 1;
            return Ok(None);
        }
        let Some(actor) = self.query(
            "rintawa.character",
            2,
            "rintawa/character/v2",
            json!({"method":"get","itemId":sub.observer_id}),
        )?
        else {
            return Ok(None);
        };
        if self.observer_evidence.as_ref() != Some(&actor) {
            return Err("observer-changed");
        }
        let text = self.analysis_text.take().unwrap();
        if let Some(expected_extraction) = self.extraction.take() {
            let analysis_window = self.analysis_window();
            let mut output = extraction::parse_with_perceptions(
                &text,
                &expected_extraction.settings,
                &analysis_window,
                self.cycle_state.as_ref(),
                self.cognitive.as_ref(),
                sub.observer_id,
                self.perceived_targets.as_deref().unwrap_or_default(),
            )?;
            let window = self.window.take().unwrap();
            extraction::restore_indices(&mut output.recollections, &analysis_window, &window)?;
            let ids =
                world_data::new_item_ids((window.items.len() + output.recollections.len()) as u32)
                    .map_err(err)?
                    .into_iter()
                    .map(|v| Uuid::parse_str(&v).map_err(|_| "unavailable"))
                    .collect::<Result<Vec<_>>>()?;
            let (record_ids, recollection_ids) = ids.split_at(window.items.len());
            let p = extraction::Process {
                subscription_id,
                expected: self.sub.clone().unwrap(),
                captured: self.captured.clone().unwrap(),
                window: Box::new(window),
                record_ids: record_ids.to_vec(),
                recollection_ids: recollection_ids.to_vec(),
                expected_extraction,
                expected_cycle_revision: self.cycle_state.as_ref().map(|s| s.revision.clone()),
                expected_cognition: self.cognitive.clone(),
                output,
            };
            self.ticket = Some(
                world_data::submit(
                    extraction::PROCESS,
                    &serde_json::to_string(&p).map_err(|_| "invalid-request")?,
                )
                .map_err(err)?,
            );
            return Ok(None);
        }
        let appraisal = cycles::appraisal(&text)?;
        let window = self.window.take().unwrap();
        let record_ids = world_data::new_item_ids(window.items.len() as u32)
            .map_err(err)?
            .into_iter()
            .map(|v| Uuid::parse_str(&v).map_err(|_| "unavailable"))
            .collect::<Result<Vec<_>>>()?;
        let process = cycles::Process {
            subscription_id,
            expected: self.sub.clone().unwrap(),
            captured: self.captured.clone().unwrap(),
            window: Box::new(window),
            record_ids,
            expected_state_revision: self.cycle_state.as_ref().unwrap().revision.clone(),
            appraisal,
        };
        self.ticket = Some(
            world_data::submit(
                cycles::PROCESS,
                &serde_json::to_string(&process).map_err(|_| "invalid-request")?,
            )
            .map_err(err)?,
        );
        Ok(None)
    }
    fn submit_extraction(&mut self, c: extraction::Command) -> Result<Option<Value>> {
        self.ticket = Some(
            world_data::submit(
                extraction::COMMAND,
                &serde_json::to_string(&c).map_err(|_| "invalid-request")?,
            )
            .map_err(err)?,
        );
        Ok(None)
    }
    fn read_roles(&mut self) -> Result<bool> {
        if self.roles.is_some() {
            return Ok(true);
        }
        let providers = runtime_context::selected_providers("rintawa.roleplay.workflow", 2)
            .map_err(|_| "roles-unavailable")?;
        if providers.is_empty() {
            self.roles = Some((None, None));
            return Ok(true);
        }
        let Some(v) = self.query(
            "rintawa.roleplay.workflow",
            2,
            "rintawa/roleplay/v2",
            json!({"method":"get-roles"}),
        )?
        else {
            return Ok(false);
        };
        self.roles = Some((
            Some(model::decode(v["playerId"].clone(), "invalid-roles")?),
            Some(model::decode(v["narratorId"].clone(), "invalid-roles")?),
        ));
        Ok(true)
    }
    fn excluded(&self, id: Uuid) -> bool {
        self.roles
            .is_some_and(|(player, narrator)| player == Some(id) || narrator == Some(id))
    }
    fn narrator(&self) -> Option<Uuid> {
        self.roles.and_then(|(_, narrator)| narrator)
    }
    fn resolve_perception_targets(&mut self) -> Result<bool> {
        let observer = self.sub.as_ref().unwrap().observer_id;
        let window = self.analysis_window();
        let mut ids: Vec<_> = self
            .cognitive
            .as_ref()
            .into_iter()
            .flat_map(|s| &s.value.relationships)
            .map(|r| r.target_id)
            .filter(|id| *id != observer && Some(*id) != self.narrator())
            .take(32)
            .collect();
        ids.sort_unstable();
        if self.cycle_state.is_none() || self.extraction.is_none() || ids.is_empty() {
            self.perceived_targets = Some(vec![]);
            return Ok(true);
        }
        if self.perception_query.is_none() {
            if !queries::flush() {
                self.perceived_targets = Some(vec![]);
                return Ok(true);
            }
            let payload = serde_json::to_vec(&json!({"method":"describe-items","itemIds":ids}))
                .map_err(|_| "invalid-request")?;
            match transport::begin_query("rintawa/scenes/catalogs/v1", &payload) {
                Ok(handle) => {
                    self.perception_query = Some((
                        handle,
                        host::monotonic_millis()
                            .map_err(|_| "unavailable")?
                            .saturating_add(2_000),
                    ))
                }
                Err(_) => {
                    self.perceived_targets = Some(vec![]);
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        let (handle, deadline) = self.perception_query.unwrap();
        let rows = match transport::poll_query_sourced(handle) {
            Ok(None) if host::monotonic_millis().map_err(|_| "unavailable")? < deadline => {
                return Ok(false);
            }
            Ok(None) => vec![],
            Ok(Some(rows)) => rows,
            Err(_) => vec![],
        };
        queries::close(handle);
        self.perception_query = None;
        // Missing, malformed, or conflicting catalog identities do not establish evidence.
        let mut names =
            std::collections::BTreeMap::<Uuid, std::collections::BTreeSet<String>>::new();
        for row in rows {
            if row.payload.len() > model::MAX_REPLY {
                continue;
            }
            let Ok(value) = serde_json::from_slice::<Value>(&row.payload) else {
                continue;
            };
            if value["ok"] != true {
                continue;
            }
            let Some(items) = value["value"]["items"].as_array().filter(|v| v.len() <= 32) else {
                continue;
            };
            for item in items {
                let Ok(id) = serde_json::from_value::<Uuid>(item["itemId"].clone()) else {
                    continue;
                };
                let Some(label) = item["label"]
                    .as_str()
                    .filter(|v| !v.trim().is_empty() && v.len() <= 256)
                else {
                    continue;
                };
                if ids.contains(&id) {
                    names.entry(id).or_default().insert(label.to_owned());
                }
            }
        }
        let labels = names
            .into_iter()
            .filter_map(|(id, names)| {
                (names.len() == 1).then(|| (id, names.into_iter().next().unwrap()))
            })
            .collect();
        self.perceived_targets = Some(extraction::perceived_targets(
            self.cognitive.as_ref(),
            &labels,
            observer,
            &window,
        ));
        Ok(true)
    }
    fn analysis_window(&self) -> Window {
        extraction::observer_view(
            self.window.as_ref().unwrap(),
            self.sub.as_ref().unwrap().observer_id,
            self.observer_profile.as_ref().unwrap()["name"]
                .as_str()
                .unwrap(),
            self.narrator(),
        )
    }
    fn validate_character(&mut self, character_id: Uuid) -> Result<bool> {
        if !self.read_roles()? {
            return Ok(false);
        }
        if self.excluded(character_id) {
            return Err("role-excluded");
        }
        let Some(v) = self.query(
            "rintawa.character",
            2,
            "rintawa/character/v2",
            json!({"method":"get","itemId":character_id}),
        )?
        else {
            return Ok(false);
        };
        if v["id"] != json!(character_id) || !v["profile"].is_object() {
            return Err("invalid-observer");
        }
        self.observer_evidence = Some(v);
        Ok(true)
    }
    fn submit_affect(&mut self, c: affect::Command) -> Result<Option<Value>> {
        self.ticket = Some(
            world_data::submit(
                affect::COMMAND,
                &serde_json::to_string(&c).map_err(|_| "invalid-request")?,
            )
            .map_err(err)?,
        );
        Ok(None)
    }
    fn query(
        &mut self,
        contract: &str,
        version: u32,
        point: &str,
        call: Value,
    ) -> Result<Option<Value>> {
        owner_query(&mut self.query, contract, version, point, call)
    }
    fn submit(&mut self, m: Mutation) -> Result<Option<Value>> {
        self.ticket = Some(
            world_data::submit(
                if matches!(m, Mutation::SetNarration { .. }) {
                    model::NARRATION_COMMAND
                } else {
                    COMMAND
                },
                &serde_json::to_string(&m).map_err(|_| "invalid-request")?,
            )
            .map_err(err)?,
        );
        Ok(None)
    }
    fn observe(
        &mut self,
        character_id: Uuid,
        record_id: Uuid,
        elapsed_seconds: u32,
        input: ObservationInput,
    ) -> Result<Option<Value>> {
        if self.abandoned {
            if let Some(ai) = self.inference.as_mut()
                && ai.poll(true).is_none()
            {
                return Ok(None);
            }
            return Err("cancelled");
        }
        if elapsed_seconds > 86400 {
            return Err("invalid-elapsed-time");
        }
        if self.inference.is_none() {
            if !self.validate_character(character_id)? {
                return Ok(None);
            }
            if Live.item(record_id)?.is_some() {
                return Err("item-exists");
            }
            self.cycle_state = affect::character_state(&Live, character_id)?;
            if self.cycle_state.as_ref().is_some_and(|s| !s.enabled) {
                return Err("affect-disabled");
            }
            self.cognitive = cognition::character_state(&Live, character_id)?;
        }
        let reaction = match input {
            ObservationInput::Ready(reaction) => reaction,
            ObservationInput::Event(event) => {
                if event.trim().is_empty() || event.len() > 16384 {
                    return Err("invalid-event");
                }
                let Some(ai) = self.inference.as_mut() else {
                    let name = self
                        .observer_evidence
                        .as_ref()
                        .and_then(|actor| actor["profile"]["name"].as_str())
                        .filter(|s| s.len() <= 512)
                        .ok_or("invalid-observer")?;
                    self.inference = Some(Inference::with_limit(
                        observation::prompt(
                            &event,
                            name,
                            self.cycle_state.as_ref(),
                            self.cognitive.as_ref(),
                        ),
                        8192,
                        None,
                        Some(observation::reaction_schema()),
                        rintawa_inference_contracts::execution::GenerationClass::Background,
                    )?);
                    return Ok(None);
                };
                let Some(result) = ai.poll(false) else {
                    return Ok(None);
                };
                self.inference = None;
                let text = match result {
                    Ok(text) => text,
                    Err(failure)
                        if failure.outcome == rintawa_execution_contracts::Outcome::Unknown =>
                    {
                        return Ok(Some(json!({"status":"unknown","reason":failure.code})));
                    }
                    Err(_) => return Err("inference-failed"),
                };
                rintawa_execution_contracts::decode(text.as_bytes())
                    .map_err(|_| "invalid-analysis")?
            }
        };
        let event = observation::Observation {
            character_id,
            record_id,
            elapsed_seconds,
            expected_affect: self.cycle_state.as_ref().map(|s| s.revision.clone()),
            expected_cognition: self.cognitive.as_ref().map(|s| s.revision.clone()),
            reaction,
        };
        self.ticket = Some(
            world_data::submit(
                observation::COMMAND,
                &serde_json::to_string(&event).map_err(|_| "invalid-request")?,
            )
            .map_err(err)?,
        );
        Ok(None)
    }
    fn advance(&mut self, now: u64) -> Result<Option<Value>> {
        if self.auto_phase.is_some() {
            return self.advance_automatic(now);
        }
        if let Some(t) = self.ticket {
            let result = match world_data::poll(t) {
                Ok(world_data::TicketStatus::Pending) => return Ok(None),
                Ok(world_data::TicketStatus::Committed) => {
                    json!({"status":"committed","itemIds":self.ids})
                }
                Ok(world_data::TicketStatus::Failed(reason)) => {
                    json!({"status":"failed","reason":reason})
                }
                Err(_) => json!({"status":"unknown","itemIds":self.ids}),
            };
            let _ = world_data::close(t);
            self.ticket = None;
            return Ok(Some(result));
        }
        if now >= self.deadline {
            if let Some(ai) = self.inference.as_mut()
                && ai.poll(true).is_none()
            {
                return Ok(None);
            }
            return Err("processing-timeout");
        }
        match self.call.clone() {
            Call::BeginEnsureEnrichment { item_id, fields } => {
                // get-roles is deliberately closed during finalization. Only the reserved
                // imported IDs are eligible, excluding both role IDs.
                if self.roles.is_none() {
                    let Some(v) = self.query(
                        "rintawa.roleplay.workflow",
                        2,
                        "rintawa/roleplay/v2",
                        json!({"method":"get-setup"}),
                    )?
                    else {
                        return Ok(None);
                    };
                    let state = &v["setup"];
                    let ids = &state["reservedIds"];
                    if state["phase"] != "finalizing"
                        || !ids["entities"]
                            .as_array()
                            .is_some_and(|items| items.contains(&json!(item_id)))
                    {
                        return Err("invalid-observer");
                    }
                    self.roles = Some((
                        Some(model::decode(ids["player"].clone(), "invalid-roles")?),
                        Some(model::decode(ids["narrator"].clone(), "invalid-roles")?),
                    ));
                }
                if !self.validate_character(item_id)? {
                    return Ok(None);
                }
                let seed = setup::Seed { item_id, fields };
                self.ticket = Some(
                    world_data::submit(
                        setup::COMMAND,
                        &serde_json::to_string(&seed).map_err(|_| "invalid-request")?,
                    )
                    .map_err(err)?,
                );
                Ok(None)
            }
            Call::BeginSetEnrollmentPolicy {
                expected_revision,
                enabled,
            } => {
                let c = enrollment::Configure {
                    expected_revision,
                    enabled,
                };
                self.ticket = Some(
                    world_data::submit(
                        enrollment::CONFIGURE,
                        &serde_json::to_string(&c).map_err(|_| "invalid-request")?,
                    )
                    .map_err(err)?,
                );
                Ok(None)
            }
            Call::BeginConfigureCognition {
                character_id,
                expected_state_revision,
                enabled,
                value,
            } => {
                if !self.validate_character(character_id)? {
                    return Ok(None);
                }
                if let Some(narrator) = self.narrator()
                    && value
                        .as_ref()
                        .is_some_and(|v| v.relationships.iter().any(|r| r.target_id == narrator))
                {
                    return Err("invalid-cognition-target");
                }
                let c = cognition::Configure {
                    character_id,
                    expected_state_revision,
                    enabled,
                    value,
                };
                self.ticket = Some(
                    world_data::submit(
                        cognition::COMMAND,
                        &serde_json::to_string(&c).map_err(|_| "invalid-request")?,
                    )
                    .map_err(err)?,
                );
                Ok(None)
            }
            Call::BeginConfigureExtraction {
                subscription_id,
                expected_revision,
                settings,
            } => self.submit_extraction(extraction::Command::Configure {
                subscription_id,
                expected_revision,
                settings,
            }),
            Call::BeginUpdateRecollection {
                record_id,
                expected_revision,
                body,
                status,
            } => self.submit_extraction(extraction::Command::Update {
                record_id,
                expected_revision,
                body,
                status,
            }),
            Call::BeginSetAutomaticPolicy {
                subscription_id,
                expected_revision,
                target_messages,
            } => {
                self.ticket = Some(
                    world_data::submit(
                        automatic::POLICY_COMMAND,
                        &serde_json::to_string(&automatic::ConfigurePolicy {
                            subscription_id,
                            expected_revision,
                            target_messages,
                        })
                        .map_err(|_| "invalid-request")?,
                    )
                    .map_err(err)?,
                );
                Ok(None)
            }
            Call::BeginSetAutomatic {
                subscription_id,
                expected_revision,
                enabled,
            } => {
                // Disabling the existing opt-in must not depend on a live Chat.
                // Re-enabling always captures a fresh boundary before saving.
                let after_entry_id = if enabled {
                    let sub = model::subscription(&Live, subscription_id)?;
                    let Some(source) = self.query(
                        "rintawa.chat",
                        1,
                        "rintawa/chat/v1",
                        json!({"method":"source-state","conversationId":sub.conversation_id}),
                    )?
                    else {
                        return Ok(None);
                    };
                    let captured: SourceState = model::decode(source, "invalid-source-response")?;
                    captured.validate(&sub)?;
                    captured.head_entry_id
                } else {
                    automatic::state(&Live, subscription_id)?.and_then(|flag| flag.after_entry_id)
                };
                self.ticket = Some(
                    world_data::submit(
                        automatic::COMMAND,
                        &serde_json::to_string(&automatic::Configure {
                            subscription_id,
                            expected_revision,
                            enabled,
                            after_entry_id,
                        })
                        .map_err(|_| "invalid-request")?,
                    )
                    .map_err(err)?,
                );
                Ok(None)
            }
            Call::BeginConfigureCycles {
                character_id,
                expected_state_revision,
                enabled,
                settings,
            } => {
                if !self.validate_character(character_id)? {
                    return Ok(None);
                }
                let c = cycles::Configure {
                    character_id,
                    expected_state_revision,
                    enabled,
                    settings,
                };
                self.ticket = Some(
                    world_data::submit(
                        cycles::COMMAND,
                        &serde_json::to_string(&c).map_err(|_| "invalid-request")?,
                    )
                    .map_err(err)?,
                );
                Ok(None)
            }
            Call::BeginSetAffect {
                character_id,
                expected_state_revision,
                enabled,
            } => {
                if !self.validate_character(character_id)? {
                    return Ok(None);
                }
                self.submit_affect(affect::Command::SetEnabled {
                    character_id,
                    expected_state_revision,
                    enabled,
                })
            }
            Call::BeginAppraise {
                character_id,
                record_id,
                expected_state_revision,
                expected_record_revision,
                elapsed_seconds,
                deltas,
            } => {
                if !self.validate_character(character_id)? {
                    return Ok(None);
                }
                self.submit_affect(affect::Command::Appraise {
                    character_id,
                    record_id,
                    expected_state_revision,
                    expected_record_revision,
                    elapsed_seconds,
                    deltas,
                })
            }
            Call::BeginAdvanceAffect {
                character_id,
                expected_state_revision,
                elapsed_seconds,
            } => {
                if !self.validate_character(character_id)? {
                    return Ok(None);
                }
                self.submit_affect(affect::Command::AdvanceTime {
                    character_id,
                    expected_state_revision,
                    elapsed_seconds,
                })
            }
            Call::BeginSetNarration {
                subscription_id,
                expected_revision,
                enabled,
            } => self.submit(Mutation::SetNarration {
                subscription_id,
                expected_revision,
                enabled,
            }),
            Call::NarrationContext {
                observer_id,
                conversation_id,
            } => {
                if !self.read_roles()? {
                    return Ok(None);
                }
                // One subscription scan and one source check for the whole cast.
                let observers = self
                    .execution
                    .as_ref()
                    .map(|mode| mode.subjects().to_vec())
                    .unwrap_or_else(|| vec![observer_id]);
                if self.stage == 0 {
                    let batch = Live.page(SUBSCRIPTION, self.search_after)?;
                    let end = batch.len() < model::PAGE as usize;
                    for id in batch {
                        self.search_after = Some(id);
                        let s = model::subscription(&Live, id)?;
                        if s.conversation_id == conversation_id
                            && observers.contains(&s.observer_id)
                            && !self.excluded(s.observer_id)
                            && self.found.insert(s.observer_id, id).is_some()
                        {
                            return Err("ambiguous-subscription");
                        }
                    }
                    if !end {
                        return Ok(None);
                    }
                    self.stage = 1;
                }
                let recall_query = self
                    .execution
                    .as_ref()
                    .map(execution::Mode::recall_query)
                    .transpose()?
                    .unwrap_or_default();
                let mut values = Vec::new();
                for observer in observers {
                    let empty = || {
                        crate::context::context_value(
                            observer,
                            conversation_id,
                            None,
                            None,
                            &[],
                            false,
                            0,
                        )
                    };
                    let Some(&id) = self.found.get(&observer) else {
                        values.push(empty());
                        continue;
                    };
                    let s = model::subscription(&Live, id)?;
                    if s.observer_id != observer || s.conversation_id != conversation_id {
                        return Err("stale-context");
                    }
                    if !s.enabled || !model::narration_enabled(&Live, id)? {
                        values.push(empty());
                        continue;
                    }
                    if self.captured.is_none() {
                        let Some(v) = self.query(
                            "rintawa.chat",
                            1,
                            "rintawa/chat/v1",
                            json!({"method":"source-state","conversationId":conversation_id}),
                        )?
                        else {
                            return Ok(None);
                        };
                        self.captured = Some(model::decode(v, "invalid-source-response")?);
                    }
                    self.captured.as_ref().unwrap().validate(&s)?;
                    let mut value = crate::context::context_records(
                        &Live,
                        observer,
                        conversation_id,
                        id,
                        &s,
                        &recall_query,
                    )?;
                    if let Some(narrator) = self.narrator()
                        && let Some(rows) =
                            value["cognition"]["value"]["relationships"].as_array_mut()
                    {
                        rows.retain(|r| r["targetId"] != json!(narrator));
                    }
                    values.push(value);
                }
                let value = if values.len() == 1 {
                    values.pop().unwrap()
                } else {
                    Value::Array(values)
                };
                Ok(Some(json!({"status":"ready","value":value})))
            }
            Call::BeginCreateSubscription {
                subscription_id,
                observer_id,
                conversation_id,
            } => {
                if self.stage == 0 {
                    if !self.validate_character(observer_id)? {
                        return Ok(None);
                    }
                    self.stage = 1;
                    return Ok(None);
                }
                let Some(v) = self.query(
                    "rintawa.chat",
                    1,
                    "rintawa/chat/v1",
                    json!({"method":"source-state","conversationId":conversation_id}),
                )?
                else {
                    return Ok(None);
                };
                let source: SourceState = model::decode(v, "invalid-source-response")?;
                source.validate(&Subscription::new(observer_id, conversation_id))?;
                self.submit(Mutation::CreateSubscription {
                    subscription_id,
                    observer_id,
                    conversation_id,
                })
            }
            Call::BeginSetEnabled {
                subscription_id,
                expected_revision,
                enabled,
            } => self.submit(Mutation::SetEnabled {
                subscription_id,
                expected_revision,
                enabled,
            }),
            Call::BeginObserve {
                character_id,
                record_id,
                elapsed_seconds,
                reaction,
            } => self.observe(
                character_id,
                record_id,
                elapsed_seconds,
                ObservationInput::Ready(reaction),
            ),
            Call::BeginInterpret {
                character_id,
                record_id,
                elapsed_seconds,
                event,
            } => self.observe(
                character_id,
                record_id,
                elapsed_seconds,
                ObservationInput::Event(event),
            ),
            Call::BeginCreateAuthored {
                character_id,
                record_id,
                body,
            } => {
                if !self.validate_character(character_id)? {
                    return Ok(None);
                }
                self.submit(Mutation::CreateAuthored {
                    observer_id: character_id,
                    record_id,
                    body,
                })
            }
            Call::BeginUpdateRecord {
                record_id,
                expected_revision,
                body,
                status,
            } => self.submit(Mutation::UpdateRecord {
                record_id,
                expected_revision,
                body,
                status,
            }),
            Call::BeginProcess {
                subscription_id,
                expected_revision,
            } => {
                if self.abandoned {
                    if let Some(ai) = self.inference.as_mut()
                        && ai.poll(true).is_none()
                    {
                        return Ok(None);
                    }
                    return Err("cancelled");
                }
                if self.window.is_some() {
                    return self.advance_cycle(subscription_id);
                }
                if self.sub.is_none() {
                    let s = model::subscription(&Live, subscription_id)?;
                    if s.revision != expected_revision {
                        return Err("revision-conflict");
                    }
                    if !s.enabled {
                        return Err("subscription-disabled");
                    }
                    self.sub = Some(s);
                }
                let s = self.sub.clone().unwrap();
                if !self.read_roles()? {
                    return Ok(None);
                }
                if self.excluded(s.observer_id) {
                    return Err("role-excluded");
                }
                if self.captured.is_none() {
                    let Some(v) = self.query(
                        "rintawa.chat",
                        1,
                        "rintawa/chat/v1",
                        json!({"method":"source-state","conversationId":s.conversation_id}),
                    )?
                    else {
                        return Ok(None);
                    };
                    let cap: SourceState = model::decode(v, "invalid-source-response")?;
                    cap.validate(&s)?;
                    self.captured = Some(cap);
                    return Ok(None);
                }
                let cap = self.captured.clone().unwrap();
                let Some(v)=self.query("rintawa.chat",1,"rintawa/chat/v1",json!({"method":"source-window","conversationId":s.conversation_id,"format":s.source_format,"headEntryId":cap.head_entry_id,"afterEntryId":s.last_entry_id}))?else{return Ok(None)};
                let w: Window = model::decode(v, "invalid-source-response")?;
                w.validate(&cap, &s)?;
                if w.items.is_empty() {
                    return Ok(Some(json!({"status":"committed","itemIds":self.ids})));
                }
                self.process_window(subscription_id, w)
            }
            Call::ListRecords {
                character_id,
                after,
                view,
            } => Ok(Some(
                json!({"status":"ready","value":extraction::page_records(&Live,character_id,after,view)?}),
            )),
            Call::GetRecord { record_id } => Ok(Some(
                json!({"status":"ready","value":extraction::any_record(&Live,record_id,false)?}),
            )),
            _ => Err("invalid-request"),
        }
    }
}
rintawa_guest_sdk::domain::export!(Memory with_types_in rintawa_guest_sdk::domain);
