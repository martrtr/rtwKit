//! A single cooperative observation worker. Foreign state is accessed through
//! exact selected owner APIs; this component only writes its own journal.
use crate::{Descriptor, Evidence, interpret, journal::*, messages, response_schema};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa_discovery_contracts::{self as discovery, introductions as intro};
use rintawa_execution_contracts as x;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::cell::RefCell;
use uuid::Uuid;

use rintawa::engine::{registration, runtime_tasks};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_execution_contracts::guest_admission as admission;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::queries;
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use rintawa_inference_contracts::guest_operation as inference;
type Result<T> = std::result::Result<T, &'static str>;
const CONTRACT: &str = "rintawa.discovery";
const POINT: &str = "rintawa/discovery/v1";
const CHAT: (&str, u32, &str) = ("rintawa.chat", 1, "rintawa/chat/v1");
const SCENES: (&str, u32, &str) = ("rintawa.scenes", 2, "rintawa/scenes/v2");
type Endpoint = (&'static str, u32, &'static str);

fn decode<T: DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|_| "invalid-owner-response")
}
fn prop<T: DeserializeOwned>(raw: Option<String>) -> Result<Option<T>> {
    raw.map(|s| {
        rintawa_execution_contracts::decode::<Value>(s.as_bytes())
            .and_then(|v| decode(v["data"].clone()))
    })
    .transpose()
}
fn journal(id: Uuid) -> Result<Option<Journal>> {
    prop(world_data::load_property(&id.to_string(), JOURNAL).map_err(|_| "unavailable")?)
}
fn policy() -> Result<Option<Policy>> {
    prop(world_data::load_property(&ROOT.to_string(), POLICY).map_err(|_| "unavailable")?)
}
fn provenance(id: Uuid) -> Result<Option<Provenance>> {
    prop(world_data::load_property(&id.to_string(), PROVENANCE).map_err(|_| "unavailable")?)
}
fn selected(endpoint: Endpoint) -> Result<runtime_context::Principal> {
    let mut ps = runtime_context::selected_providers(endpoint.0, endpoint.1)
        .map_err(|_| "owner-unavailable")?;
    if ps.len() != 1 {
        return Err("owner-unavailable");
    }
    Ok(ps.remove(0))
}
struct Query {
    handle: u64,
    until: u64,
}
impl Drop for Query {
    fn drop(&mut self) {
        queries::close(self.handle)
    }
}
#[derive(Default)]
struct Lane {
    query: Option<Query>,
}
impl Lane {
    fn step(
        &mut self,
        owner: &runtime_context::Principal,
        point: &str,
        call: Value,
        now: u64,
    ) -> Result<Option<Value>> {
        if let Some(q) = &self.query {
            if now >= q.until {
                self.query = None;
                return Err("owner-timeout");
            }
            let rows = transport::poll_query(q.handle).map_err(|_| "owner-outcome-unknown")?;
            let Some(rows) = rows else { return Ok(None) };
            self.query = None;
            if rows.len() != 1 {
                return Err("owner-outcome-unknown");
            }
            let value = rintawa_execution_contracts::decode::<Value>(&rows[0])
                .map_err(|_| "invalid-owner-response")?;
            return if value["ok"] == true {
                Ok(Some(value["value"].clone()))
            } else if value["error"]["code"] == "not-found"
                || value["error"]["code"] == "item-not-found"
            {
                Ok(Some(Value::Null))
            } else if value["error"]["code"] == "invalid-source-boundary" {
                Err("invalid-source-boundary")
            } else {
                Err("owner-rejected")
            };
        }
        let bytes = serde_json::to_vec(&call).map_err(|_| "invalid-request")?;
        match transport::begin_query_peer(point, &bytes, owner) {
            Ok(handle) => {
                self.query = Some(Query {
                    handle,
                    until: now.saturating_add(10_000),
                })
            }
            Err(transport::Error::Unavailable | transport::Error::LimitExceeded) => {
                return Ok(None);
            }
            Err(_) => return Err("owner-unavailable"),
        }
        Ok(None)
    }
}
impl Lane {
    fn read(&mut self, endpoint: Endpoint, call: Value, now: u64) -> Result<Option<Value>> {
        let owner = selected(endpoint)?;
        self.step(&owner, endpoint.2, call, now)
    }
}

// Maintenance is an optional generic Execution contract, but automatic context
// mutations must fail closed when the selected Execution has no compatible gate.
const EXECUTION: Endpoint = (
    "rintawa.execution",
    3,
    rintawa_execution_contracts::EXECUTION,
);
const MAINTENANCE: Endpoint = (
    rintawa_execution_contracts::MAINTENANCE_CONTRACT,
    1,
    rintawa_execution_contracts::MAINTENANCE,
);
#[derive(Default)]
struct Maintenance {
    lane: Lane,
    owner: Option<runtime_context::Principal>,
    token: Option<Uuid>,
    expires: Option<u64>,
    retry_at: u64,
}
impl Maintenance {
    fn acquire(&mut self, now: u64) -> Result<bool> {
        if now < self.retry_at {
            return Ok(false);
        }
        if self.expires.is_some() {
            return Err("maintenance-already-held");
        }
        if self.owner.is_none() {
            let owner = selected(MAINTENANCE)?;
            let execution = selected(EXECUTION)?;
            if caller(&owner) != caller(&execution) {
                return Err("maintenance-provider-mismatch");
            }
            self.owner = Some(owner);
            self.token = Some(
                world_data::new_item_ids(1).map_err(|_| "unavailable")?[0]
                    .parse()
                    .map_err(|_| "unavailable")?,
            );
        }
        let Some(value) = self.lane.step(
            self.owner.as_ref().unwrap(),
            MAINTENANCE.2,
            json!({"method":"acquire","token":self.token}),
            now,
        )?
        else {
            return Ok(false);
        };
        if value["status"] == "busy" {
            self.retry_at = now.saturating_add(250);
            return Ok(false);
        }
        if value["status"] != "held" {
            return Err("invalid-maintenance-response");
        }
        self.expires = Some(
            value["expires"]
                .as_str()
                .and_then(rintawa_execution_contracts::decimal)
                .filter(|&t| t > now)
                .ok_or("maintenance-expired")?,
        );
        Ok(true)
    }
    fn valid(&self, now: u64) -> Result<()> {
        if !self.expires.is_some_and(|t| t > now) {
            return Err("maintenance-expired");
        }
        Ok(())
    }
    fn prepare_write(&mut self, now: u64) -> Result<bool> {
        self.valid(now)?;
        let owner = self.owner.as_ref().ok_or("maintenance-expired")?;
        if caller(owner) != caller(&selected(EXECUTION)?)
            || caller(owner) != caller(&selected(MAINTENANCE)?)
        {
            return Err("maintenance-provider-mismatch");
        }
        // OwnerOp's entire 30s budget fits before lease expiry. Keep enough
        // margin for the immediate authoritative reconciliation.
        if self.expires.unwrap().saturating_sub(now) >= 35_000 {
            return Ok(true);
        }
        let Some(v) = self.lane.step(
            self.owner.as_ref().unwrap(),
            MAINTENANCE.2,
            json!({"method":"renew","token":self.token}),
            now,
        )?
        else {
            return Ok(false);
        };
        if v["status"] != "held" {
            return Err("maintenance-expired");
        }
        self.expires = Some(
            v["expires"]
                .as_str()
                .and_then(rintawa_execution_contracts::decimal)
                .filter(|t| t.saturating_sub(now) >= 35_000)
                .ok_or("maintenance-budget-exhausted")?,
        );
        Ok(true)
    }
    fn release(&mut self, now: u64) -> Result<bool> {
        if self.expires.is_none() {
            return Ok(true);
        }
        let Some(v) = self.lane.step(
            self.owner.as_ref().unwrap(),
            MAINTENANCE.2,
            json!({"method":"release","token":self.token}),
            now,
        )?
        else {
            return Ok(false);
        };
        if v["status"] != "released" {
            return Err("invalid-maintenance-response");
        }
        *self = Self::default();
        Ok(true)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Step {
    Recent,
    Finished,
    SourceWindow,
    Scene,
    Contributors,
    Catalogs,
    Analyze,
    Apply,
    Create,
    CreateRead,
    Mark,
    AcquireJoin,
    Members,
    MembersPage,
    Join,
    JoinRead,
    JoinReadPage,
    ReleaseJoin,
}
struct Checkpoint {
    ticket: u64,
    next: Journal,
    after: Step,
}
impl Drop for Checkpoint {
    fn drop(&mut self) {
        let _ = world_data::close(self.ticket);
    }
}
struct OwnerOp {
    owner: runtime_context::Principal,
    point: &'static str,
    token: Option<String>,
    call: Value,
    done: bool,
    until: u64,
}
impl OwnerOp {
    fn new(endpoint: Endpoint, call: Value, now: u64) -> Result<Self> {
        Ok(Self::peer(selected(endpoint)?, endpoint.2, call, now))
    }
    fn peer(owner: runtime_context::Principal, point: &'static str, call: Value, now: u64) -> Self {
        Self {
            owner,
            point,
            token: None,
            call,
            done: false,
            until: now + 30_000,
        }
    }
    fn advance(&mut self, lane: &mut Lane, now: u64) -> Result<bool> {
        if now >= self.until {
            return Err("owner-outcome-unknown");
        }
        let request = if self.done {
            json!({"method":"release","operation":self.token})
        } else if let Some(token) = &self.token {
            json!({"method":"status","operation":token})
        } else {
            self.call.clone()
        };
        let Some(reply) = lane.step(&self.owner, self.point, request, now)? else {
            return Ok(false);
        };
        if self.done {
            return Ok(true);
        }
        if self.token.is_none() {
            self.token = Some(
                reply["operation"]
                    .as_str()
                    .ok_or("invalid-owner-response")?
                    .to_owned(),
            );
        } else if reply["status"] != "pending" {
            self.done = true;
        }
        Ok(false)
    }
}

struct Contributor {
    owner: runtime_context::Principal,
    definition: Descriptor,
}
struct Foreground {
    token: String,
    request: intro::Request,
    after_entry_id: Option<Uuid>,
    speakers: Vec<intro::Speaker>,
}
struct Job {
    foreground: Option<Foreground>,
    id: Uuid,
    step: Step,
    lane: Lane,
    maintenance: Maintenance,
    current: Option<Journal>,
    checkpoint: Option<Checkpoint>,
    rows: Vec<Evidence>,
    captured_head: Option<Uuid>,
    previous_head: Option<Uuid>,
    recent_fallback: Option<Value>,
    known: Vec<(String, String)>,
    providers: Option<Vec<runtime_context::Principal>>,
    contributors: Vec<Contributor>,
    contributor_index: usize,
    resume_apply: bool,
    after: Value,
    inference: Option<inference::Inference>,
    op: Option<OwnerOp>,
    mark_ticket: Option<u64>,
    scene_revision: String,
    index: usize,
    until: u64,
    last_error: Option<String>,
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Some(t) = self.mark_ticket.take() {
            let _ = world_data::close(t);
        }
    }
}
impl Job {
    fn new(id: Uuid, now: u64) -> Result<Self> {
        let current = journal(id)?;
        let resume_apply = current
            .as_ref()
            .is_some_and(|j| matches!(j.phase, Phase::Applying { .. }));
        let step = if resume_apply {
            Step::Contributors
        } else {
            Step::Recent
        };
        Ok(Self {
            foreground: None,
            id,
            step,
            lane: Lane::default(),
            maintenance: Maintenance::default(),
            previous_head: current.as_ref().and_then(|j| j.head),
            current,
            checkpoint: None,
            rows: vec![],
            captured_head: None,
            recent_fallback: None,
            known: vec![],
            providers: None,
            contributors: vec![],
            contributor_index: 0,
            resume_apply,
            after: Value::Null,
            inference: None,
            op: None,
            mark_ticket: None,
            scene_revision: String::new(),
            index: 0,
            until: now.saturating_add(360_000),
            last_error: None,
        })
    }
    fn commit(&mut self, next: Journal, after: Step) -> Result<()> {
        let payload = Write {
            conversation_id: self.id,
            expected_revision: self.current.as_ref().map(|j| j.revision.clone()),
            next: next.clone(),
        };
        let ticket = world_data::submit(
            WRITE,
            &serde_json::to_string(&payload).map_err(|_| "invalid-request")?,
        )
        .map_err(|_| "journal-write-failed")?;
        self.checkpoint = Some(Checkpoint {
            ticket,
            next,
            after,
        });
        Ok(())
    }
    fn stage(&mut self, stage: Stage, after: Step) -> Result<()> {
        let old = self.current.as_ref().ok_or("journal-missing")?;
        let Phase::Applying { mut intents } = old.phase.clone() else {
            return Err("journal-missing");
        };
        intents.get_mut(self.index).ok_or("invalid-intent")?.stage = stage;
        self.commit(
            old.next(Phase::Applying { intents }, self.last_error.clone())?,
            after,
        )
    }
    fn intent(&self) -> Result<Intent> {
        let Some(Journal {
            phase: Phase::Applying { intents },
            ..
        }) = &self.current
        else {
            return Err("journal-missing");
        };
        intents.get(self.index).cloned().ok_or("invalid-intent")
    }
    fn failure(&mut self, code: &str) -> Result<()> {
        self.last_error = Some(code.to_owned());
        self.lane = Lane::default();
        self.op = None;
        self.maintenance = Maintenance::default();
        self.stage(Stage::Failed, Step::Apply)
    }
    fn definitions(&self) -> Vec<Descriptor> {
        self.contributors
            .iter()
            .map(|c| c.definition.clone())
            .collect()
    }
    fn owner_for(&self, intent: &Intent) -> Result<runtime_context::Principal> {
        self.contributors
            .iter()
            .find(|c| c.definition.kind == intent.kind)
            .map(|c| c.owner.clone())
            .ok_or("discovery-owner-unavailable")
    }
    fn start_contributors(&mut self) {
        self.providers = None;
        self.contributors.clear();
        self.known.clear();
        self.contributor_index = 0;
        self.after = Value::Null;
        self.step = Step::Contributors;
    }
    fn set_rows(&mut self, value: Value) -> Result<bool> {
        let previous = self.current.as_ref().and_then(|j| j.head);
        self.previous_head = previous;
        let items = value["items"].as_array().ok_or("invalid-source-response")?;
        let mut rows = Vec::new();
        for item in items {
            let message = &item["message"];
            let role = message["role"].as_str().ok_or("invalid-source-response")?;
            if !matches!(role, "assistant" | "user") {
                continue;
            }
            rows.push(Evidence {
                entry_id: decode(item["entryId"].clone())?,
                message_id: decode(item["messageId"].clone())?,
                revision: message["revision"]
                    .as_str()
                    .ok_or("invalid-source-response")?
                    .to_owned(),
                role: role.to_owned(),
                text: crate::observation_text(item)?.to_owned(),
            });
        }
        // Direct registration already handled the early encounter. Batch
        // the passive scan normally without dropping the opening or backlog.
        if self.current.is_some() && previous.is_none() && rows.len() < crate::MAX_WINDOW {
            return Ok(false);
        }
        if let Some(selected) = crate::select_window(rows, previous)? {
            self.rows = selected;
            Ok(true)
        } else {
            Ok(false)
        }
    }
    fn tick(&mut self, now: u64) -> Result<bool> {
        if now >= self.until {
            return Err("discovery-timeout");
        }
        if let Some(c) = &self.checkpoint {
            match world_data::poll(c.ticket) {
                Ok(world_data::TicketStatus::Pending) => return Ok(false),
                result => {
                    let c = self.checkpoint.take().unwrap();
                    if !matches!(result, Ok(world_data::TicketStatus::Committed))
                        && journal(self.id)?.as_ref() != Some(&c.next)
                    {
                        return Err("journal-write-unconfirmed");
                    }
                    self.current = Some(c.next.clone());
                    self.step = c.after;
                    return Ok(false);
                }
            }
        }
        match self.step {
            Step::Finished => return Ok(true),
            Step::Recent => {
                if self
                    .current
                    .as_ref()
                    .is_some_and(|j| matches!(j.phase, Phase::Analyzing))
                {
                    let old = self.current.as_ref().unwrap();
                    self.commit(
                        old.next(
                            Phase::Idle,
                            Some("previous-analysis-outcome-unknown".into()),
                        )?,
                        Step::Recent,
                    )?;
                    return Ok(false);
                }
                let Some(v) = self.lane.read(
                    CHAT,
                    json!({"method":"recent","conversationId":self.id,"before":null}),
                    now,
                )?
                else {
                    return Ok(false);
                };
                if let Some(foreground) = &mut self.foreground {
                    foreground.after_entry_id = crate::encounter_boundary(&v)?;
                    self.rows = vec![crate::introduced_entry(&foreground.request, &v)?];
                    self.step = Step::Scene;
                    return Ok(false);
                }
                let Some(head) = v["head"].as_str().and_then(|s| Uuid::parse_str(s).ok()) else {
                    return Ok(true);
                };
                if v["conversation"]["lastEntryId"] != json!(head) {
                    return Ok(true);
                }
                if !v["items"]
                    .as_array()
                    .and_then(|rows| rows.last())
                    .is_some_and(|row| {
                        row["entryId"] == json!(head) && row["message"]["role"] == "assistant"
                    })
                {
                    return Ok(true);
                }
                if self.current.as_ref().is_some_and(|j| j.head >= Some(head)) {
                    return Ok(true);
                }
                // When the visible recent page cannot contain the whole gap,
                // ask the Chat owner for the captured forward source window.
                let previous = self.current.as_ref().and_then(|j| j.head);
                let prior_visible = previous.is_some_and(|id| {
                    v["items"]
                        .as_array()
                        .is_some_and(|rows| rows.iter().any(|r| r["entryId"] == json!(id)))
                });
                if !v["older"].is_null() && !prior_visible {
                    self.captured_head = Some(head);
                    self.recent_fallback = Some(v);
                    self.step = Step::SourceWindow;
                } else if self.set_rows(v)? {
                    self.step = Step::Scene;
                } else {
                    return Ok(true);
                }
            }
            Step::SourceWindow => {
                let captured = self.captured_head.ok_or("invalid-source-response")?;
                let previous = self.current.as_ref().and_then(|j| j.head);
                match self.lane.read(CHAT,json!({"method":"source-window","conversationId":self.id,"format":"rintawa.chat.source@4","headEntryId":captured,"afterEntryId":previous}),now){
                    Ok(None)=>return Ok(false),
                    Ok(Some(v))=>{
                        if v["headEntryId"]!=json!(captured){return Err("invalid-source-response")}
                        self.recent_fallback=None;
                        if self.set_rows(v)?{self.step=Step::Scene;}else{return Ok(true)}
                    }
                    Err("invalid-source-boundary")=>{
                        // An edited history can retire the old boundary. Never
                        // replay an observed entry; use only the newer visible rows.
                        self.lane=Lane::default();
                        let recent=self.recent_fallback.take().ok_or("source-unavailable")?;
                        if self.set_rows(recent)?{self.step=Step::Scene;}else{return Ok(true)}
                    }
                    Err(error)=>return Err(error),
                }
            }
            Step::Scene => {
                let Some(v) =
                    self.lane
                        .read(SCENES, json!({"method":"get-scene","sceneId":self.id}), now)?
                else {
                    return Ok(false);
                };
                if v["scene"]["revision"].as_str().is_none() {
                    return Ok(true);
                }
                self.start_contributors();
            }
            Step::Contributors => {
                if self.providers.is_none() {
                    let providers = runtime_context::selected_providers(discovery::CONTRACT, 1)
                        .map_err(|_| "discovery-owners-unavailable")?;
                    if providers.len() > discovery::MAX_CONTRIBUTORS {
                        return Err("too-many-discovery-owners");
                    }
                    self.providers = Some(providers);
                }
                let providers = self.providers.as_ref().unwrap();
                if self.contributor_index >= providers.len() {
                    let mut counts = std::collections::BTreeMap::new();
                    for c in &self.contributors {
                        *counts.entry(c.definition.kind.clone()).or_insert(0) += 1;
                    }
                    self.contributors
                        .retain(|c| counts.get(&c.definition.kind) == Some(&1));
                    self.contributors
                        .sort_by(|a, b| a.definition.kind.cmp(&b.definition.kind));
                    self.contributor_index = 0;
                    if self.resume_apply {
                        self.resume_apply = false;
                        self.step = Step::Apply;
                    } else if self.contributors.is_empty() {
                        return Err("no-discovery-contributors");
                    } else {
                        self.step = Step::Catalogs;
                    }
                    return Ok(false);
                }
                let owner = providers[self.contributor_index].clone();
                match self
                    .lane
                    .step(&owner, discovery::POINT, json!({"method":"describe"}), now)
                {
                    Ok(None) => return Ok(false),
                    Ok(Some(value)) => {
                        if let Ok(definition) = decode::<Descriptor>(value)
                            && definition.valid()
                        {
                            self.contributors.push(Contributor { owner, definition });
                        }
                    }
                    Err(_) => {
                        self.lane = Lane::default();
                    }
                }
                self.contributor_index += 1;
            }
            Step::Catalogs => {
                if self.contributor_index >= self.contributors.len() {
                    if self.contributors.is_empty() {
                        return Err("no-discovery-contributors");
                    }
                    if let Some(foreground) = &self.foreground {
                        let proposals = foreground
                            .request
                            .proposals
                            .iter()
                            .map(|p| crate::Proposal {
                                kind: p.kind.clone(),
                                name: p.name.clone(),
                                description: p.description.clone(),
                                source_indices: vec![0],
                            })
                            .collect();
                        let list = crate::qualify(
                            proposals,
                            &self.rows,
                            &self.known,
                            &self.definitions(),
                        )?;
                        if list.is_empty() {
                            return Ok(true);
                        }
                        self.plan_entities(list)?;
                    } else {
                        self.start_analysis()?;
                    }
                    return Ok(false);
                }
                let c = &self.contributors[self.contributor_index];
                let kind = c.definition.kind.clone();
                let owner = c.owner.clone();
                let value = match self.lane.step(
                    &owner,
                    discovery::POINT,
                    json!({"method":"list-known","after":self.after}),
                    now,
                ) {
                    Ok(None) => return Ok(false),
                    Ok(Some(v)) => v,
                    Err(_) => {
                        self.lane = Lane::default();
                        self.known.retain(|(k, _)| k != &kind);
                        self.contributors.remove(self.contributor_index);
                        self.after = Value::Null;
                        return Ok(false);
                    }
                };
                let page: discovery::Page = decode(value)?;
                let additions = page
                    .items
                    .into_iter()
                    .map(|r| (kind.clone(), r.name))
                    .collect::<Vec<_>>();
                if self.known.len() + additions.len() > 128
                    || self
                        .known
                        .iter()
                        .chain(&additions)
                        .map(|(k, n)| k.len() + n.len())
                        .sum::<usize>()
                        > 12 * 1024
                {
                    self.known.retain(|(k, _)| k != &kind);
                    self.contributors.remove(self.contributor_index);
                    self.after = Value::Null;
                    return Ok(false);
                }
                self.known.extend(additions);
                self.after = json!(page.next);
                if self.after.is_null() {
                    self.contributor_index += 1;
                }
            }
            Step::Analyze => {
                if !crate::has_evidence(&self.rows) {
                    let old = self.current.as_ref().ok_or("journal-missing")?;
                    self.commit(old.next(Phase::Idle, None)?, Step::Recent)?;
                    return Ok(false);
                }
                if self.inference.is_none() {
                    let input = messages(&self.rows, &self.known, &self.definitions())?;
                    self.inference = Some(inference::Inference::with_limit(
                        input,
                        8192,
                        None,
                        Some(response_schema(self.rows.len(), &self.definitions())),
                        rintawa_inference_contracts::execution::GenerationClass::Background,
                    )?);
                    return Ok(false);
                }
                let Some(result) = self.inference.as_mut().unwrap().poll(false) else {
                    return Ok(false);
                };
                self.inference = None;
                let old = self.current.as_ref().ok_or("journal-missing")?;
                let entities = match result {
                    Ok(text) => interpret(&text, &self.rows, &self.known, &self.definitions()),
                    Err(_) => Err("discovery-analysis-failed"),
                };
                match entities {
                    Ok(list) if !list.is_empty() => self.plan_entities(list)?,
                    other => {
                        let error = other.err().map(str::to_owned);
                        self.commit(old.next(Phase::Idle, error)?, Step::Recent)?;
                    }
                }
            }
            Step::Apply => {
                let old = self.current.as_ref().ok_or("journal-missing")?;
                let Phase::Applying { intents } = &old.phase else {
                    return Ok(true);
                };
                let Some((index, intent)) = intents
                    .iter()
                    .enumerate()
                    .find(|(_, i)| !matches!(i.stage, Stage::Done | Stage::Failed))
                else {
                    let after = if let Some(foreground) = &mut self.foreground {
                        for intent in intents {
                            if intent.stage == Stage::Done
                                && intent.attach_to_scene
                                && foreground.request.proposals.iter().any(|p| {
                                    p.speak && p.kind == intent.kind && p.name == intent.name
                                })
                            {
                                foreground.speakers.push(intro::Speaker {
                                    item_id: intent.item_id,
                                    name: intent.name.clone(),
                                });
                            }
                        }
                        Step::Finished
                    } else {
                        Step::Recent
                    };
                    self.commit(old.next(Phase::Idle, old.error.clone())?, after)?;
                    return Ok(false);
                };
                self.index = index;
                match intent.stage {
                    Stage::Planned => self.stage(Stage::Creating, Step::Create)?,
                    Stage::Creating => self.step = Step::CreateRead,
                    Stage::Created => self.step = Step::Mark,
                    Stage::Joining => self.step = Step::JoinRead,
                    _ => return Err("invalid-intent"),
                }
            }
            Step::Create => {
                let intent = self.intent()?;
                if self.op.is_none() {
                    let owner = match self.owner_for(&intent) {
                        Ok(owner) => owner,
                        Err(error) => {
                            self.failure(error)?;
                            return Ok(false);
                        }
                    };
                    self.op = Some(OwnerOp::peer(
                        owner,
                        discovery::POINT,
                        json!({"method":discovery::CREATE,"itemId":intent.item_id,"name":intent.name,"description":intent.description}),
                        now,
                    ));
                }
                match self.op.as_mut().unwrap().advance(&mut self.lane, now) {
                    Ok(false) => {}
                    _ => {
                        self.op = None;
                        self.lane = Lane::default();
                        self.step = Step::CreateRead;
                    }
                }
            }
            Step::CreateRead => {
                let intent = self.intent()?;
                let owner = match self.owner_for(&intent) {
                    Ok(owner) => owner,
                    Err(error) => {
                        self.failure(error)?;
                        return Ok(false);
                    }
                };
                let Some(v) = self.lane.step(
                    &owner,
                    discovery::POINT,
                    json!({"method":"get-discovered","itemId":intent.item_id}),
                    now,
                )?
                else {
                    return Ok(false);
                };
                let name = v["name"]
                    .as_str()
                    .filter(|_| v["itemId"] == json!(intent.item_id));
                if name == Some(intent.name.as_str()) {
                    self.stage(Stage::Created, Step::Mark)?
                } else {
                    self.failure("entity-write-unconfirmed")?
                }
            }
            Step::Mark => {
                let intent = self.intent()?;
                if provenance(intent.item_id)?.is_some() {
                    // The committed property can become observable before its
                    // ticket is polled. Retire that exact ticket now; never let
                    // the next intent consume a previous entity's receipt.
                    if let Some(ticket) = self.mark_ticket.take() {
                        let _ = world_data::close(ticket);
                    }
                    if intent.attach_to_scene {
                        self.step = Step::AcquireJoin;
                    } else {
                        self.stage(Stage::Done, Step::Apply)?;
                    }
                    return Ok(false);
                }
                if let Some(t) = self.mark_ticket {
                    match world_data::poll(t) {
                        Ok(world_data::TicketStatus::Pending) => return Ok(false),
                        _ => {
                            let _ = world_data::close(t);
                            self.mark_ticket = None;
                            if provenance(intent.item_id)?.is_none() {
                                self.failure("provenance-write-unconfirmed")?
                            } else {
                                if intent.attach_to_scene {
                                    self.step = Step::AcquireJoin;
                                } else {
                                    self.stage(Stage::Done, Step::Apply)?;
                                }
                            }
                        }
                    }
                } else {
                    let p = Provenance {
                        revision: "1".into(),
                        conversation_id: self.id,
                        intent: intent.clone(),
                        disposition: Disposition::Provisional,
                    };
                    self.mark_ticket = Some(
                        world_data::submit(
                            MARK,
                            &json!({"itemId":intent.item_id,"expectedRevision":null,"next":p})
                                .to_string(),
                        )
                        .map_err(|_| "provenance-write-failed")?,
                    );
                }
            }
            Step::AcquireJoin => {
                // The foreground effect is itself a step of the active execution.
                // Background and recovered work still require the exclusive lease.
                if self.foreground.is_some() || self.maintenance.acquire(now)? {
                    self.step = Step::Members;
                }
            }
            Step::ReleaseJoin => {
                if self.maintenance.release(now)? {
                    self.step = Step::Apply;
                }
            }
            Step::Members | Step::JoinRead => {
                let Some(v) =
                    self.lane
                        .read(SCENES, json!({"method":"get-scene","sceneId":self.id}), now)?
                else {
                    return Ok(false);
                };
                self.scene_revision = v["scene"]["revision"]
                    .as_str()
                    .ok_or("invalid-owner-response")?
                    .to_owned();
                self.after = Value::Null;
                self.step = if self.step == Step::JoinRead {
                    Step::JoinReadPage
                } else {
                    Step::MembersPage
                };
            }
            Step::MembersPage | Step::JoinReadPage => {
                let intent = self.intent()?;
                let Some(v)=self.lane.read(SCENES,json!({"method":"list-members","sceneId":self.id,"expectedRevision":self.scene_revision,"after":self.after}),now)?else{return Ok(false)};
                let ids = v["items"].as_array().ok_or("invalid-owner-response")?;
                if ids.iter().any(|row| row["itemId"] == json!(intent.item_id)) {
                    self.stage(Stage::Done, Step::ReleaseJoin)?
                } else if !v["next"].is_null() {
                    self.after = v["next"].clone();
                } else if self.step == Step::JoinReadPage {
                    self.failure("scene-membership-unconfirmed")?
                } else {
                    if self.foreground.is_some() || self.maintenance.prepare_write(now)? {
                        self.stage(Stage::Joining, Step::Join)?;
                    }
                }
            }
            Step::Join => {
                if self.foreground.is_none() {
                    self.maintenance.valid(now)?;
                }
                let intent = self.intent()?;
                if self.op.is_none() {
                    if self.foreground.is_none() && !self.maintenance.prepare_write(now)? {
                        return Ok(false);
                    }
                    self.op = Some(OwnerOp::new(
                        SCENES,
                        json!({"method":"begin-add-member","sceneId":self.id,"expectedRevision":self.scene_revision,"itemId":intent.item_id}),
                        now,
                    )?);
                }
                match self.op.as_mut().unwrap().advance(&mut self.lane, now) {
                    Ok(false) => {}
                    _ => {
                        self.op = None;
                        self.lane = Lane::default();
                        self.step = Step::JoinRead;
                    }
                }
            }
        }
        Ok(false)
    }
    fn plan_entities(&mut self, list: Vec<crate::Entity>) -> Result<()> {
        let ids = world_data::new_item_ids(list.len() as u32).map_err(|_| "allocation-failed")?;
        if ids.len() != list.len() {
            return Err("allocation-failed");
        }
        let mut intents = Vec::new();
        for (id, e) in ids.into_iter().zip(list) {
            let mut intent =
                Intent::from_entity(Uuid::parse_str(&id).map_err(|_| "allocation-failed")?, e);
            intent.after_entry_id = if let Some(foreground) = &self.foreground {
                foreground.after_entry_id
            } else {
                let mut preceding = self
                    .rows
                    .iter()
                    .rev()
                    .filter(|r| r.entry_id < intent.evidence[0].entry_id)
                    .peekable();
                if preceding.peek().is_some_and(|r| r.role == "user") {
                    preceding.next();
                }
                preceding.next().map(|r| r.entry_id).or(self.previous_head)
            };
            intents.push(intent);
        }
        let phase = Phase::Applying { intents };
        let next = match &self.current {
            Some(journal) => journal.next(phase, None)?,
            None => Journal {
                revision: "1".into(),
                head: None,
                phase,
                error: None,
            },
        };
        self.commit(next, Step::Apply)
    }
    fn start_analysis(&mut self) -> Result<()> {
        let head = self
            .rows
            .last()
            .ok_or("invalid-observation-window")?
            .entry_id;
        let revision = self
            .current
            .as_ref()
            .map(|j| {
                j.revision
                    .parse::<u64>()
                    .ok()
                    .and_then(|r| r.checked_add(1))
                    .ok_or("invalid-revision")
            })
            .transpose()?
            .unwrap_or(1);
        self.commit(
            Journal {
                revision: revision.to_string(),
                head: Some(head),
                phase: Phase::Analyzing,
                error: None,
            },
            Step::Analyze,
        )
    }
}
use rintawa_domain_operations::{Caller, Operations, Outcome};
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
enum ReviewStep {
    Write,
    Acquire,
    Release,
    Scene,
    Remove,
    CheckScene,
    CheckPage,
    Mark,
}
struct Review {
    maintenance: Maintenance,
    ticket: Option<u64>,
    provenance: Option<Provenance>,
    step: ReviewStep,
    lane: Lane,
    op: Option<OwnerOp>,
    revision: String,
    after: Value,
    until: u64,
}
impl Drop for Review {
    fn drop(&mut self) {
        if let Some(t) = self.ticket.take() {
            let _ = world_data::close(t);
        }
    }
}
impl Review {
    fn write(schema: &str, payload: Value, now: u64) -> Result<Self> {
        let t = world_data::submit(schema, &payload.to_string()).map_err(|_| "write-failed")?;
        Ok(Self {
            maintenance: Maintenance::default(),
            ticket: Some(t),
            provenance: None,
            step: ReviewStep::Write,
            lane: Lane::default(),
            op: None,
            revision: String::new(),
            after: Value::Null,
            until: now + 60_000,
        })
    }
    fn retire(p: Provenance, now: u64) -> Self {
        Self {
            maintenance: Maintenance::default(),
            ticket: None,
            provenance: Some(p),
            step: ReviewStep::Acquire,
            lane: Lane::default(),
            op: None,
            revision: String::new(),
            after: Value::Null,
            until: now + 60_000,
        }
    }
    fn mark(p: &Provenance, disposition: Disposition) -> Result<Value> {
        let mut next = p.clone();
        next.revision = p
            .revision
            .parse::<u64>()
            .ok()
            .and_then(|n| n.checked_add(1))
            .ok_or("invalid-revision")?
            .to_string();
        next.disposition = disposition;
        disposition_transition(p, &next)?;
        Ok(json!({"itemId":p.intent.item_id,"expectedRevision":p.revision,"next":next}))
    }
    fn advance(&mut self, now: u64) -> Result<Option<Outcome>> {
        if now >= self.until {
            return Ok(Some(Outcome::Unknown {
                item_ids: self
                    .provenance
                    .as_ref()
                    .map(|p| vec![p.intent.item_id.to_string()])
                    .unwrap_or_default(),
            }));
        }
        match self.step {
            ReviewStep::Acquire => {
                if self.maintenance.acquire(now)? {
                    self.step = ReviewStep::Scene;
                }
            }
            ReviewStep::Release => {
                if !self.maintenance.release(now)? {
                    return Ok(None);
                }
                let p = self.provenance.as_ref().ok_or("invalid-operation")?;
                self.ticket = Some(
                    world_data::submit(MARK, &Self::mark(p, Disposition::Retired)?.to_string())
                        .map_err(|_| "write-failed")?,
                );
                self.step = ReviewStep::Mark;
            }
            ReviewStep::Write | ReviewStep::Mark => {
                let Some(t) = self.ticket else {
                    return Err("invalid-operation");
                };
                match world_data::poll(t) {
                    Ok(world_data::TicketStatus::Pending) => return Ok(None),
                    Ok(world_data::TicketStatus::Committed) => {
                        return Ok(Some(Outcome::Committed {
                            item_ids: self
                                .provenance
                                .as_ref()
                                .map(|p| vec![p.intent.item_id.to_string()])
                                .unwrap_or_default(),
                        }));
                    }
                    Ok(world_data::TicketStatus::Failed(reason)) => {
                        return Ok(Some(Outcome::Failed { reason }));
                    }
                    Err(_) => {
                        return Ok(Some(Outcome::Unknown {
                            item_ids: self
                                .provenance
                                .as_ref()
                                .map(|p| vec![p.intent.item_id.to_string()])
                                .unwrap_or_default(),
                        }));
                    }
                }
            }
            ReviewStep::Scene | ReviewStep::CheckScene => {
                let p = self.provenance.as_ref().ok_or("invalid-operation")?;
                let Some(v) = self.lane.read(
                    SCENES,
                    json!({"method":"get-scene","sceneId":p.conversation_id}),
                    now,
                )?
                else {
                    return Ok(None);
                };
                self.revision = v["scene"]["revision"]
                    .as_str()
                    .ok_or("scene-unavailable")?
                    .to_owned();
                if matches!(self.step, ReviewStep::Scene) {
                    self.step = ReviewStep::Remove;
                } else {
                    self.after = Value::Null;
                    self.step = ReviewStep::CheckPage;
                }
            }
            ReviewStep::Remove => {
                self.maintenance.valid(now)?;
                let p = self.provenance.as_ref().ok_or("invalid-operation")?;
                if self.op.is_none() {
                    if !self.maintenance.prepare_write(now)? {
                        return Ok(None);
                    }
                    self.op = Some(OwnerOp::new(
                        SCENES,
                        json!({"method":"begin-remove-member","sceneId":p.conversation_id,"expectedRevision":self.revision,"itemId":p.intent.item_id}),
                        now,
                    )?);
                }
                match self.op.as_mut().unwrap().advance(&mut self.lane, now) {
                    Ok(false) => {}
                    _ => {
                        self.op = None;
                        self.lane = Lane::default();
                        self.step = ReviewStep::CheckScene;
                    }
                }
            }
            ReviewStep::CheckPage => {
                let p = self.provenance.as_ref().ok_or("invalid-operation")?;
                let Some(v)=self.lane.read(SCENES,json!({"method":"list-members","sceneId":p.conversation_id,"expectedRevision":self.revision,"after":self.after}),now)?else{return Ok(None)};
                let rows = v["items"].as_array().ok_or("invalid-owner-response")?;
                if rows
                    .iter()
                    .any(|row| row["itemId"] == json!(p.intent.item_id))
                {
                    return Ok(Some(Outcome::Unknown {
                        item_ids: vec![p.intent.item_id.to_string()],
                    }));
                }
                if !v["next"].is_null() {
                    self.after = v["next"].clone();
                    return Ok(None);
                }
                self.step = ReviewStep::Release;
            }
        }
        Ok(None)
    }
}

#[derive(Default)]
struct State {
    change_hints: Option<u64>,
    dirty: std::collections::VecDeque<Uuid>,
    last_error: Option<String>,
    reviews: Operations<Review>,
    calls: Operations<(), (u64, Value)>,
    call_declaration: Option<u64>,
    task: Option<u64>,
    declaration: Option<u64>,
    replies: replies::Replies,
    job: Option<Job>,
    scan: Lane,
    after: Value,
    next_scan: u64,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
fn perspective(input: &Value) -> Result<Value> {
    let subject = decode(input["subject"].clone())?;
    let refs: Vec<Uuid> = decode(input["contextRefs"].clone())?;
    let after_entry_id = provenance(subject)?
        .filter(|p| p.intent.item_id == subject && refs.contains(&p.conversation_id))
        .and_then(|p| p.intent.after_entry_id);
    Ok(json!(intro::Perspective {
        enabled: policy()?.is_some_and(|p| p.enabled),
        after_entry_id
    }))
}
fn completed(speakers: Vec<intro::Speaker>, error: Option<&str>) -> Value {
    let value = json!({"speakers":speakers,"error":error});
    json!(x::ProviderReply::completed(
        intro::OUTPUT,
        value.clone(),
        value
    ))
}
impl State {
    fn tick(&mut self, now: u64) {
        // Notifications are hints only. They schedule an exact owner read
        // and cannot authorize an entity write. A slow periodic sweep
        // covers missed samples and activation/restart.
        if self.change_hints.is_none() {
            self.change_hints = transport::subscribe("rintawa/chat/changed/v1").ok();
        }
        if let Some(handle) = self.change_hints {
            match transport::poll(handle) {
                Ok(samples) => {
                    for bytes in samples {
                        if let Ok(value) = rintawa_execution_contracts::decode::<Value>(&bytes)
                            && value["v"] == 1
                            && let Some(id) = value["resource"]
                                .as_str()
                                .and_then(|s| Uuid::parse_str(s).ok())
                            && !self.dirty.contains(&id)
                        {
                            if self.dirty.len() >= 32 {
                                self.next_scan = now;
                            } else {
                                self.dirty.push_back(id);
                            }
                        }
                    }
                }
                Err(transport::Error::UnknownSubscription | transport::Error::InvalidHandle) => {
                    self.change_hints = None
                }
                Err(_) => {}
            }
        }
        for token in self.reviews.pending_ids() {
            let work = self.reviews.work_mut(&token).unwrap();
            let outcome = match work.advance(now) {
                Ok(result) => result,
                Err(_) => Some(Outcome::Unknown {
                    item_ids: work
                        .provenance
                        .as_ref()
                        .map(|p| vec![p.intent.item_id.to_string()])
                        .unwrap_or_default(),
                }),
            };
            if let Some(result) = outcome {
                let _ = self.reviews.finish(&token, result);
            }
        }
        self.calls.retain_terminal(|(expires, _)| *expires > now);
        if let Some(job) = self.job.as_mut() {
            let outcome = job.tick(now);
            if matches!(outcome, Ok(false)) {
                return;
            }
            let mut job = self.job.take().unwrap();
            self.last_error = outcome
                .err()
                .map(str::to_owned)
                .or_else(|| job.current.as_ref().and_then(|j| j.error.clone()));
            if let Some(foreground) = job.foreground.take() {
                let reply = match outcome {
                    Ok(_) => completed(foreground.speakers, self.last_error.as_deref()),
                    Err(code) => json!(x::ProviderReply {
                        status: x::Status::Failed,
                        operation: None,
                        output_schema: intro::OUTPUT.into(),
                        value: Value::Null,
                        receipt: Value::Null,
                        progress: vec![],
                        next: None,
                        error: Some(x::Failure {
                            code: code.into(),
                            outcome: x::Outcome::Unknown
                        })
                    }),
                };
                let _ = self
                    .calls
                    .finish(&foreground.token, (now.saturating_add(120000), reply));
            }
            return;
        }
        if self.dirty.is_empty() && now < self.next_scan {
            return;
        }
        if !policy().ok().flatten().is_some_and(|p| p.enabled) {
            self.dirty.clear();
            self.next_scan = now + 2000;
            return;
        }
        if let Some(id) = self.dirty.pop_front() {
            self.scan = Lane::default();
            self.job = Job::new(id, now).ok();
            return;
        }
        match self
            .scan
            .read(CHAT, json!({"method":"list","after":self.after}), now)
        {
            Ok(None) => {}
            Ok(Some(v)) => {
                let id = v["items"]
                    .as_array()
                    .and_then(|rows| rows.first())
                    .and_then(|r| r["id"].as_str())
                    .and_then(|s| Uuid::parse_str(s).ok());
                if let Some(id) = id {
                    self.after = json!(id);
                    self.job = Job::new(id, now).ok();
                } else {
                    self.after = Value::Null;
                    self.next_scan = now + 30_000
                }
            }
            Err(_) => {
                self.scan = Lane::default();
                self.next_scan = now + 2000;
            }
        }
    }
    fn execution_call(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
        now: u64,
    ) -> Result<Value> {
        let who = caller(p);
        let pending = |token: &str| json!({"status":"pending","operation":token,"outputSchema":intro::OUTPUT,"value":null,"error":null,"receipt":null,"progress":[],"next":null});
        match x::decode::<x::ProviderRequest>(bytes)? {
            x::ProviderRequest::Describe => {
                Ok(json!({"contract":"rintawa.execution-call@1","operations":[{
                    "operation":intro::OPERATION,"inputSchema":intro::INPUT,"outputSchema":intro::OUTPUT,
                    "effect":"effect","examples":[],"preconditions":["committed narrator entry at current head"],"limits":{"entities":intro::LIMIT}
                },{
                    "operation":intro::PERSPECTIVE,"inputSchema":intro::VIEW_INPUT,"outputSchema":intro::VIEW_OUTPUT,
                    "effect":"read","examples":[],"preconditions":[],"limits":{}
                }]}))
            }
            x::ProviderRequest::Invoke {
                operation,
                input_schema,
                input,
                ..
            } => {
                if operation == intro::PERSPECTIVE && input_schema == intro::VIEW_INPUT {
                    if !admission::permits(CONTRACT, p, &operation) {
                        return Err("access-denied");
                    }
                    return Ok(json!(x::ProviderReply::completed(
                        intro::VIEW_OUTPUT,
                        perspective(&input)?,
                        Value::Null
                    )));
                }
                if operation != intro::OPERATION || input_schema != intro::INPUT {
                    return Err("unsupported-operation");
                }
                if !admission::permits(CONTRACT, p, &operation) {
                    return Err("access-denied");
                }
                if !policy()?.is_some_and(|p| p.enabled) {
                    return Ok(completed(vec![], None));
                }
                let request: intro::Request = decode(input)?;
                if !(1..=intro::LIMIT).contains(&request.proposals.len()) {
                    return Err("invalid-introductions");
                }
                // A chat notification may already have started a read of this
                // head. Yield only speculative reads, never a paid or durable step.
                if let Some(job) = &self.job {
                    if job.foreground.is_some()
                        || job.checkpoint.is_some()
                        || job.resume_apply
                        || !matches!(
                            job.step,
                            Step::Recent
                                | Step::SourceWindow
                                | Step::Scene
                                | Step::Contributors
                                | Step::Catalogs
                        )
                    {
                        return Err("discovery-busy");
                    }
                    self.next_scan = now;
                }
                let mut job = Job::new(request.conversation_id, now)?;
                if job
                    .current
                    .as_ref()
                    .is_some_and(|j| !matches!(j.phase, Phase::Idle))
                {
                    return Err("discovery-busy");
                }
                let token =
                    URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                self.calls
                    .admit(token.clone(), who, ())
                    .map_err(|_| "limit-exceeded")?;
                job.foreground = Some(Foreground {
                    token: token.clone(),
                    request,
                    after_entry_id: None,
                    speakers: vec![],
                });
                self.job = Some(job);
                Ok(pending(&token))
            }
            x::ProviderRequest::Status { operation, .. } => Ok(self
                .calls
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
                .map(|(_, reply)| reply.clone())
                .unwrap_or_else(|| pending(&operation))),
            x::ProviderRequest::Cancel { operation, .. } => {
                self.calls
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                // Already admitted owner writes reconcile. The stopped policy cannot schedule a reply.
                Ok(json!({"status":"requested"}))
            }
            x::ProviderRequest::Release { operation } => {
                self.calls
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
        }
    }
    fn dispatch(
        &mut self,
        principal: &runtime_context::Principal,
        bytes: &[u8],
        now: u64,
    ) -> Result<Value> {
        let v = rintawa_execution_contracts::decode::<Value>(bytes)?;
        let who = caller(principal);
        match v["method"].as_str() {
            Some("describe") => Ok(
                json!({"policy":policy()?,"contract":"rintawa.discovery@1","processing":self.job.is_some(),"lastError":self.last_error}),
            ),
            Some("perspective") => perspective(&v),
            Some("get-journal") => Ok(json!(journal(decode(v["conversationId"].clone())?)?)),
            Some("list") => {
                let cursor = v["after"].as_str();
                let rows = world_data::find_properties(PROVENANCE, cursor, 16)
                    .map_err(|_| "unavailable")?;
                let mut items = Vec::new();
                let mut next = Value::Null;
                for row in rows {
                    let v = rintawa_execution_contracts::decode::<Value>(row.as_bytes())?;
                    next = v["item"].clone();
                    items.push(v["data"].clone());
                }
                if items.len() < 16 {
                    next = Value::Null
                }
                Ok(json!({"items":items,"next":next}))
            }
            Some("get") => Ok(json!(provenance(decode(v["itemId"].clone())?)?)),
            Some("begin-set-enabled" | "begin-keep" | "begin-retire") => {
                let method = v["method"].as_str().unwrap();
                if !admission::permits(CONTRACT, principal, method) {
                    return Err("access-denied");
                }
                if self.reviews.len() >= 16 {
                    return Err("limit-exceeded");
                }
                let token =
                    URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                let review = if method == "begin-set-enabled" {
                    Review::write(
                        CONFIGURE,
                        json!({"expectedRevision":v["expectedRevision"],"enabled":v["enabled"]}),
                        now,
                    )?
                } else {
                    let id: Uuid = decode(v["itemId"].clone())?;
                    let p = provenance(id)?.ok_or("not-found")?;
                    if v["expectedRevision"] != json!(p.revision) {
                        return Err("revision-conflict");
                    }
                    if journal(p.conversation_id)?.is_some_and(|j|matches!(j.phase,Phase::Applying{intents} if intents.iter().any(|i|i.item_id==id&&!matches!(i.stage,Stage::Done|Stage::Failed)))){return Err("discovery-in-progress")}
                    if method == "begin-keep" {
                        let mut review =
                            Review::write(MARK, Review::mark(&p, Disposition::Kept)?, now)?;
                        review.provenance = Some(p);
                        review
                    } else {
                        if p.disposition == Disposition::Retired {
                            return Err("already-retired");
                        }
                        if p.intent.attach_to_scene {
                            Review::retire(p, now)
                        } else {
                            let mut review =
                                Review::write(MARK, Review::mark(&p, Disposition::Retired)?, now)?;
                            review.provenance = Some(p);
                            review
                        }
                    }
                };
                let item_ids = review
                    .provenance
                    .as_ref()
                    .map(|p| vec![p.intent.item_id.to_string()])
                    .unwrap_or_default();
                self.reviews
                    .admit(token.clone(), who, review)
                    .map_err(|_| "limit-exceeded")?;
                Ok(json!({"status":"pending","operation":token,"itemIds":item_ids}))
            }
            Some("status") => {
                let token = v["operation"].as_str().ok_or("invalid-request")?;
                Ok(self
                    .reviews
                    .status(token, &who)
                    .map_err(|_| "invalid-operation")?
                    .map(|v| json!(v))
                    .unwrap_or_else(|| json!({"status":"pending"})))
            }
            Some("release") => {
                self.reviews
                    .release(v["operation"].as_str().ok_or("invalid-request")?, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(Value::Null)
            }
            _ => Err("invalid-request"),
        }
    }
}
struct Component;
impl exports::rintawa::engine::guest::Guest for Component {
    fn register() {
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Single)
            .expect("discovery contract");
        registration::provide_contract(CONTRACT, 1, &[]).expect("discovery provider");
        admission::register(CONTRACT);
        use world_registration::{SchemaKind, SchemaOwnership};
        for (id, kind, schema) in [
            (
                "rintawa.discovery.journal",
                SchemaKind::Property,
                journal_schema(),
            ),
            (
                "rintawa.discovery.provenance",
                SchemaKind::Property,
                provenance_schema(),
            ),
            (
                "rintawa.discovery.write-journal",
                SchemaKind::Command,
                write_schema(),
            ),
            ("rintawa.discovery.mark", SchemaKind::Command, mark_schema()),
            (
                "rintawa.discovery.policy",
                SchemaKind::Property,
                policy_schema(),
            ),
            (
                "rintawa.discovery.configure",
                SchemaKind::Command,
                configure_schema(),
            ),
        ] {
            world_registration::register_world_schema(
                id,
                1,
                kind,
                SchemaOwnership::Exclusive,
                &schema.to_string(),
            )
            .expect("discovery schema");
        }
    }
    fn start() {
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(runtime_tasks::spawn_transport_pump(40).expect("discovery task"));
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::world_system::Guest for Component {
    fn evaluate(
        command: String,
    ) -> std::result::Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| -> Result<Value> {
            let e = rintawa_execution_contracts::decode::<Value>(command.as_bytes())?;
            if let Some(value) = admission::evaluate(CONTRACT, &e)? {
                return Ok(value);
            }
            let payload = &e["payload"];
            if e["schema"] == CONFIGURE {
                let old: Policy = prop(
                    world_system_snapshot::load_property(&ROOT.to_string(), POLICY)
                        .map_err(|_| "snapshot-unavailable")?,
                )?
                .ok_or("policy-not-configured")?;
                let next = next_policy(
                    &old,
                    payload["expectedRevision"]
                        .as_str()
                        .ok_or("invalid-request")?,
                    payload["enabled"].as_bool().ok_or("invalid-request")?,
                )?;
                return Ok(
                    json!({"changes":[{"operation":"set-property","item":ROOT,"key":{"id":"rintawa.discovery.policy","version":1},"data":next}]}),
                );
            }
            if e["schema"] == WRITE {
                let w: Write = decode(payload.clone())?;
                if world_system_snapshot::load_item(&w.conversation_id.to_string())
                    .map_err(|_| "snapshot-unavailable")?
                    .is_none()
                {
                    return Err("conversation-not-found");
                }
                let old: Option<Journal> = prop(
                    world_system_snapshot::load_property(&w.conversation_id.to_string(), JOURNAL)
                        .map_err(|_| "snapshot-unavailable")?,
                )?;
                transition(old.as_ref(), &w)?;
                return Ok(
                    json!({"changes":[{"operation":"set-property","item":w.conversation_id,"key":{"id":"rintawa.discovery.journal","version":1},"data":w.next}]}),
                );
            }
            if e["schema"] == MARK {
                let id: Uuid = decode(payload["itemId"].clone())?;
                let p: Provenance = decode(payload["next"].clone())?;
                if !p.intent.valid() || p.intent.item_id != id {
                    return Err("invalid-provenance");
                }
                let old: Option<Provenance> = prop(
                    world_system_snapshot::load_property(&id.to_string(), PROVENANCE)
                        .map_err(|_| "snapshot-unavailable")?,
                )?;
                if let Some(old) = old {
                    if payload["expectedRevision"] != json!(old.revision) {
                        return Err("revision-conflict");
                    }
                    disposition_transition(&old, &p)?;
                } else {
                    if p.revision != "1"
                        || p.disposition != Disposition::Provisional
                        || !payload["expectedRevision"].is_null()
                    {
                        return Err("invalid-provenance");
                    }
                    let journal: Journal = prop(
                        world_system_snapshot::load_property(
                            &p.conversation_id.to_string(),
                            JOURNAL,
                        )
                        .map_err(|_| "snapshot-unavailable")?,
                    )?
                    .ok_or("journal-missing")?;
                    if !matches!(journal.phase,Phase::Applying{intents} if intents.contains(&p.intent))
                    {
                        return Err("invalid-provenance");
                    }
                }
                return Ok(
                    json!({"changes":[{"operation":"set-property","item":id,"key":{"id":"rintawa.discovery.provenance","version":1},"data":p}]}),
                );
            }
            Err("unsupported-command")
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for Component {
    fn on_task(task: u64) {
        if !queries::flush() {
            return;
        }
        let Ok(ctx) = runtime_context::current() else {
            return;
        };
        if ctx.world_id.is_none()
            || !runtime_context::selected_providers(CONTRACT, 1).is_ok_and(|v| {
                v.len() == 1
                    && v[0].instance_id == ctx.principal.instance_id
                    && v[0].component_id == ctx.principal.component_id
                    && v[0].activation == ctx.principal.activation
            })
        {
            return;
        }
        let Ok(now) = host::monotonic_millis() else {
            return;
        };
        STATE.with_borrow_mut(|s| {
            if s.task != Some(task) {
                return;
            }
            if s.call_declaration.is_none() {
                s.call_declaration = transport::declare_polled(x::CALL).ok();
            }
            if let Some(d) = s.call_declaration {
                for _ in 0..4 {
                    if !s.replies.flush() {
                        break;
                    }
                    let Ok(Some(q)) = transport::next_query(d) else {
                        break;
                    };
                    let v = match s.execution_call(&q.caller, &q.payload, now) {
                        Ok(value) => json!({"ok":true,"value":value}),
                        Err(code) => json!({"ok":false,"error":{"code":code}}),
                    };
                    if !s.replies.send(q.handle, Some(v.to_string().as_bytes())) {
                        break;
                    }
                }
            }
            s.tick(now);
            let Some(d) = s.declaration else {
                s.declaration = transport::declare_polled(POINT).ok();
                return;
            };
            for _ in 0..2 {
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                let result = s.dispatch(&q.caller, &q.payload, now);
                let v = match result {
                    Ok(v) => json!({"ok":true,"value":v}),
                    Err(code) => json!({"ok":false,"error":{"code":code}}),
                };
                if !s.replies.send(q.handle, Some(v.to_string().as_bytes())) {
                    break;
                }
            }
        });
    }
}
rintawa_guest_sdk::domain::export!(Component with_types_in rintawa_guest_sdk::domain);
