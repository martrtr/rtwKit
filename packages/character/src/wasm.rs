//! Native Character owner. Profiles contain only native CAS references.
use rintawa_execution_contracts::guest_admission as admission;
#[path = "execution.rs"]
mod execution;
use crate::model::{self, Asset, PROFILE, Profile, WRITE, Write};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{asset_store, registration, runtime_tasks, user_resources};
use rintawa_discovery_contracts as discovery;
use rintawa_domain_operations::guest_read_query as owner_reads;
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations, Outcome, ReadFailure, ReadQuery};
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::queries;
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{cell::RefCell, collections::VecDeque};
use uuid::Uuid;
const POINT: &str = "rintawa/character/v2";
const CONTRACT: &str = "rintawa.character";
const MAX_REPLY: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Call {
    DescribeEditor,
    Allocate {
        count: u32,
    },
    Get {
        item_id: Uuid,
    },
    List {
        after: Option<Uuid>,
    },
    GetActors {
        item_ids: Vec<Uuid>,
    },
    ListSceneCharacters {
        scene_id: Uuid,
        after: Option<String>,
        expected_revision: Option<String>,
    },
    BeginEnsureProfile {
        item_id: Uuid,
        profile: Profile,
    },
    BeginUpdateProfile {
        item_id: Uuid,
        expected_revision: String,
        profile: Profile,
    },
    BeginDeleteProfile {
        item_id: Uuid,
        expected_revision: String,
    },
    BeginStoreAsset {
        resource: Resource,
    },
    DiscardResource {
        resource: Resource,
    },
    Status {
        operation: String,
    },
    Release {
        operation: String,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Resource {
    id: String,
    size: String,
    media_type: String,
    name: Option<String>,
}
impl Resource {
    fn native(self) -> Result<user_resources::ResourceRef, &'static str> {
        let size = self.size.parse::<u64>().map_err(|_| "invalid-resource")?;
        if size == 0
            || size.to_string() != self.size
            || !matches!(self.media_type.as_str(), "text/plain" | "image/png")
            || size
                > if self.media_type == "image/png" {
                    model::MAX_PORTRAIT
                } else {
                    model::MAX_TEXT
                }
        {
            return Err("invalid-resource");
        }
        Ok(user_resources::ResourceRef {
            id: self.id,
            size,
            media_type: self.media_type,
            name: self.name,
        })
    }
}
enum Pending {
    Write {
        item_id: Uuid,
        ticket: u64,
    },
    DeleteCheck {
        item_id: Uuid,
        expected_revision: String,
        query: ReadQuery,
        deadline: u64,
    },
    Upload {
        handle: u64,
        bytes: Vec<u8>,
        offset: usize,
    },
}
fn resource_error(e: user_resources::Error) -> &'static str {
    match e {
        user_resources::Error::AccessNotActive => "access-not-active",
        user_resources::Error::PermissionDenied => "permission-denied",
        user_resources::Error::InvalidResource => "invalid-resource",
        user_resources::Error::NotFound => "resource-not-found",
        user_resources::Error::QueueFull => "queue-full",
        user_resources::Error::MessageTooLarge => "message-too-large",
        user_resources::Error::Rejected => "rejected",
        user_resources::Error::Unavailable => "unavailable",
    }
}
#[derive(Default)]
struct State {
    replies: replies::Replies,
    task: Option<u64>,
    declaration: Option<u64>,
    catalog_declaration: Option<u64>,
    discovery_declaration: Option<u64>,
    operations: Operations<Pending>,
    execution: execution::Service,
    scene_reads: VecDeque<SceneRead>,
}
struct SceneRead {
    inbound: u64,
    query: u64,
    scene_id: Uuid,
    after: usize,
    expected_revision: Option<String>,
    deadline: u64,
}
thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }
struct Character;
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn selected(c: &runtime_context::Context) -> bool {
    runtime_context::selected_providers(CONTRACT, 2)
        .is_ok_and(|p| p.len() == 1 && caller(&p[0]) == caller(&c.principal))
}
fn workflow(p: &runtime_context::Principal) -> bool {
    runtime_context::selected_providers("rintawa.roleplay.workflow", 2)
        .is_ok_and(|v| v.len() == 1 && caller(&v[0]) == caller(p))
}
fn world_error(e: world_data::Error) -> &'static str {
    match e {
        world_data::Error::AccessNotActive => "access-not-active",
        world_data::Error::InvalidRequest => "invalid-request",
        world_data::Error::AccessDenied => "access-denied",
        world_data::Error::QueueFull => "queue-full",
        world_data::Error::Unavailable => "unavailable",
        world_data::Error::MessageTooLarge => "message-too-large",
    }
}
fn asset_error(e: asset_store::Error) -> &'static str {
    match e {
        asset_store::Error::AccessNotActive => "access-not-active",
        asset_store::Error::PermissionDenied => "permission-denied",
        asset_store::Error::MessageTooLarge => "message-too-large",
        asset_store::Error::Unavailable => "unavailable",
        asset_store::Error::InvalidAsset => "invalid-asset",
        asset_store::Error::Rejected => "rejected",
    }
}
fn property_data(s: String) -> Result<Value, &'static str> {
    serde_json::from_str::<Value>(&s)
        .map(|v| v["data"].clone())
        .map_err(|_| "invalid-stored-data")
}
fn response(r: Result<Value, &str>) -> Vec<u8> {
    let v = match r {
        Ok(v) => json!({"ok":true,"value":v}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    };
    match serde_json::to_vec(&v) {
        Ok(b) if b.len() <= MAX_REPLY => b,
        _ => br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec(),
    }
}
fn load_profile(id: Uuid) -> Result<Option<Profile>, &'static str> {
    world_data::load_property(&id.to_string(), PROFILE)
        .map_err(world_error)?
        .map(|s| serde_json::from_value(property_data(s)?).map_err(|_| "invalid-stored-data"))
        .transpose()
}
fn get(id: Uuid) -> Result<Value, &'static str> {
    let p = load_profile(id)?.ok_or("not-found")?;
    if !p.valid() {
        return Err("invalid-stored-data");
    }
    Ok(json!({"id":id,"profile":p}))
}
fn list(after: Option<Uuid>) -> Result<Value, &'static str> {
    let c = after.map(|u| u.to_string());
    let rows = world_data::find_properties(PROFILE, c.as_deref(), 32).map_err(world_error)?;
    let mut items = Vec::new();
    let mut next = Value::Null;
    for (i, row) in rows.iter().enumerate() {
        let v: Value = serde_json::from_str(row).map_err(|_| "invalid-stored-data")?;
        let p: Profile =
            serde_json::from_value(v["data"].clone()).map_err(|_| "invalid-stored-data")?;
        if !p.valid() {
            return Err("invalid-stored-data");
        }
        items.push(json!({"id":v["item"],"profile":p}));
        if serde_json::to_vec(&json!({"ok":true,"value":{"items":items,"next":v["item"]}}))
            .map_err(|_| "unavailable")?
            .len()
            > MAX_REPLY
        {
            items.pop();
            next = items.last().ok_or("message-too-large")?["id"].clone();
            break;
        }
        if i == 31 {
            next = v["item"].clone();
        }
    }
    Ok(json!({"items":items,"next":next}))
}
fn setup_descriptor() -> discovery::Setup {
    discovery::Setup {
        guidance: "Named non-player individuals with a defined role, including each member of an ensemble.".into(),
        fields: [("personality".into(), "Temperament and voice in one sentence".into())].into(),
    }
}

fn discovered_text(text: &str) -> Result<Option<model::Asset>, &'static str> {
    if text.trim().is_empty() {
        return Ok(None);
    }
    let a = asset_store::import_asset(text.as_bytes(), "text/plain").map_err(asset_error)?;
    Ok(Some(model::Asset {
        digest: a.digest,
        size: a.size.to_string(),
        media_type: a.media_type,
    }))
}
impl State {
    fn discover(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        let request: rintawa_discovery_contracts::Request =
            rintawa_execution_contracts::decode(bytes)?;
        use discovery::Request::*;
        match request{
            Describe=>Ok(json!(discovery::Descriptor{kind:"rintawa.character.actor".into(),label:"Character".into(),editor_label:"Characters".into(),guidance:"A named non-player character physically present and able to act or speak. Exclude narrator labels, absent people, imagined visitors, quotations and hypothetical future actors; include only actual introductions in public story text.".into(),attach_to_scene:true,setup:Some(setup_descriptor())})),
            ListKnown{after}=>{
                let v=list(after)?;
                let items=v["items"].as_array().ok_or("invalid-response")?.iter().map(|r|json!({"itemId":r["id"],"name":r["profile"]["name"]})).collect::<Vec<_>>();
                Ok(json!({"items":items,"next":v["next"]}))
            }
            GetDiscovered{item_id}=>{
                let v=get(item_id)?;Ok(json!({"itemId":item_id,"name":v["profile"]["name"]}))
            }
            BeginEnsureDiscovered{item_id,name,description,fields}=>{
                if !setup_descriptor().accepts(&fields){return Err("invalid-request")}
                if !admission::permits(CONTRACT,p,discovery::CREATE){return Err("access-denied")}
                if !discovery::valid_proposal(item_id,&name,&description){return Err("invalid-request")}
                let description=discovered_text(&description)?;
                let personality=discovered_text(fields.get("personality").map_or("",String::as_str))?;
                self.begin(caller(p),Write::Ensure{item_id,profile:Profile{revision:"0".into(),name,description,personality,portrait:None}})
            }
            Status{..}|Release{..}=>self.dispatch(p,bytes),
        }
    }
    fn maybe_scene_read(&mut self, q: &transport::InboundQuery, now: Option<u64>) -> bool {
        let Ok(v) = serde_json::from_slice::<Value>(&q.payload) else {
            return false;
        };
        if v["method"] != "list-scene-characters" {
            return false;
        }
        let result = (|| -> Result<(), &'static str> {
            if self.scene_reads.len() >= 16 {
                return Err("limit-exceeded");
            }
            let deadline = now.ok_or("clock-unavailable")?.saturating_add(120000);
            let call: Call = serde_json::from_slice(&q.payload).map_err(|_| "invalid-request")?;
            let Call::ListSceneCharacters {
                scene_id,
                after,
                expected_revision,
            } = call
            else {
                return Err("invalid-request");
            };
            if v["sceneId"] != scene_id.to_string() {
                return Err("invalid-request");
            }
            let after = after
                .map(|s| {
                    s.parse::<usize>()
                        .ok()
                        .filter(|n| *n <= 512 && n.to_string() == s)
                        .ok_or("invalid-request")
                })
                .transpose()?
                .unwrap_or(0);
            if after > 0 && expected_revision.is_none() {
                return Err("invalid-request");
            }
            let peers = runtime_context::selected_providers("rintawa.scenes", 2)
                .map_err(|_| "scene-owner-unavailable")?;
            if peers.len() != 1 {
                return Err("scene-owner-unavailable");
            }
            let query = transport::begin_query_to(
                "rintawa/scenes/v2",
                &serde_json::to_vec(&json!({"method":"get-context-members","itemId":scene_id}))
                    .map_err(|_| "invalid-request")?,
                &peers[0],
            )
            .map_err(|_| "scene-owner-unavailable")?;
            self.scene_reads.push_back(SceneRead {
                inbound: q.handle,
                query,
                scene_id,
                after,
                expected_revision,
                deadline,
            });
            Ok(())
        })();
        if let Err(e) = result {
            let bytes = response(Err(e));
            let _ = self.replies.send(q.handle, Some(&bytes));
        }
        true
    }
    fn advance_scene_reads(&mut self, now: Option<u64>) {
        let count = self.scene_reads.len();
        for _ in 0..count {
            let work = self.scene_reads.pop_front().unwrap();
            let result = if now.is_some_and(|n| n >= work.deadline) {
                Some(Err("deadline-exhausted"))
            } else {
                match transport::poll_query(work.query) {
                    Ok(None) => None,
                    Ok(Some(rows)) => Some(scene_characters(&work, rows)),
                    Err(_) => Some(Err("scene-owner-unavailable")),
                }
            };
            if let Some(result) = result {
                let _ = transport::close_query(work.query);
                let bytes = response(result);
                let _ = self.replies.send(work.inbound, Some(&bytes));
            } else {
                self.scene_reads.push_back(work)
            }
        }
    }
    fn poll_operations(&mut self) {
        for token in self.operations.pending_ids() {
            let pending = self.operations.work_mut(&token).unwrap();
            let outcome = match pending {
                Pending::Write { item_id, ticket } => {
                    let outcome = match world_data::poll(*ticket) {
                        Ok(world_data::TicketStatus::Pending) => continue,
                        Ok(world_data::TicketStatus::Committed) => {
                            let _ = transport::publish(
                                "rintawa/character/changed/v2",
                                &serde_json::to_vec(&json!({"v":2,"resource":item_id}))
                                    .unwrap_or_default(),
                            );
                            Outcome::Committed {
                                item_ids: vec![item_id.to_string()],
                            }
                        }
                        Ok(world_data::TicketStatus::Failed(reason)) => Outcome::Failed { reason },
                        Err(_) => Outcome::Unknown {
                            item_ids: vec![item_id.to_string()],
                        },
                    };
                    let _ = world_data::close(*ticket);
                    outcome
                }
                Pending::DeleteCheck {
                    item_id,
                    expected_revision,
                    query,
                    deadline,
                } => {
                    let result = if host::monotonic_millis().is_ok_and(|now| now < *deadline) {
                        owner_reads::advance(
                            query,
                            "rintawa.roleplay.workflow",
                            2,
                            "rintawa/roleplay/v2",
                            br#"{"method":"get-roles"}"#,
                        )
                        .map_err(|_| "role-owner-unavailable")
                    } else {
                        Err("role-owner-unavailable")
                    };
                    match result {
                        Ok(None) => continue,
                        Ok(Some(bytes)) => {
                            query.close(queries::close);
                            let decision = (|| -> Result<u64, &'static str> {
                                let v: Value = serde_json::from_slice(&bytes)
                                    .map_err(|_| "role-owner-unavailable")?;
                                if v["ok"] != true {
                                    return Err("role-owner-unavailable");
                                }
                                let roles = &v["value"];
                                let player = roles["playerId"]
                                    .as_str()
                                    .and_then(|s| Uuid::parse_str(s).ok())
                                    .ok_or("role-owner-unavailable")?;
                                let narrator = roles["narratorId"]
                                    .as_str()
                                    .and_then(|s| Uuid::parse_str(s).ok())
                                    .ok_or("role-owner-unavailable")?;
                                if *item_id == player || *item_id == narrator {
                                    return Err("protected-character");
                                }
                                let input = Write::Delete {
                                    item_id: *item_id,
                                    expected_revision: expected_revision.clone(),
                                };
                                world_data::submit(
                                    WRITE,
                                    &serde_json::to_string(&input)
                                        .map_err(|_| "invalid-request")?,
                                )
                                .map_err(world_error)
                            })();
                            match decision {
                                Ok(ticket) => {
                                    *pending = Pending::Write {
                                        item_id: *item_id,
                                        ticket,
                                    };
                                    continue;
                                }
                                Err(reason) => Outcome::Failed {
                                    reason: reason.into(),
                                },
                            }
                        }
                        Err(reason) => {
                            query.close(queries::close);
                            Outcome::Failed {
                                reason: reason.into(),
                            }
                        }
                    }
                }
                Pending::Upload {
                    handle,
                    bytes,
                    offset,
                } => {
                    if *offset < bytes.len() {
                        let end = (*offset + 32768).min(bytes.len());
                        if let Err(e) = asset_store::append_upload(*handle, &bytes[*offset..end]) {
                            let _ = asset_store::cancel_upload(*handle);
                            Outcome::Failed {
                                reason: asset_error(e).into(),
                            }
                        } else {
                            *offset = end;
                            continue;
                        }
                    } else {
                        match asset_store::finish_upload(*handle) {
                            Ok(_) => Outcome::Committed { item_ids: vec![] },
                            Err(e) => {
                                let _ = asset_store::cancel_upload(*handle);
                                Outcome::Failed {
                                    reason: asset_error(e).into(),
                                }
                            }
                        }
                    }
                }
            };
            let _ = self.operations.finish(&token, outcome);
        }
    }
    fn dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        if bytes.len() > MAX_REPLY {
            return Err("message-too-large");
        }
        let v: Value = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        for key in ["itemId", "sceneId"] {
            if let Some(Value::String(s)) = v.get(key)
                && !Uuid::parse_str(s).is_ok_and(|id| id.to_string() == *s)
            {
                return Err("invalid-request");
            }
        }
        let call: Call = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        let who = caller(p);
        let method = v["method"].as_str().ok_or("invalid-request")?;
        let allowed = admission::permits(CONTRACT, p, method);
        match call {
            Call::DescribeEditor => Ok(
                json!({"contract":"rintawa.character@2","profileSchema":model::profile_schema(),"fields":[{"id":"name","label":"Name","kind":"text","required":true},{"id":"description","label":"Description","kind":"long-text-asset","required":false},{"id":"personality","label":"Personality","kind":"long-text-asset","required":false},{"id":"portrait","label":"Portrait","kind":"image-asset","mediaType":"image/png","required":false}]}),
            ),
            Call::Get { item_id } => get(item_id),
            Call::List { after } => list(after),
            Call::ListSceneCharacters { .. } => Err("invalid-request"),
            Call::GetActors { item_ids } => {
                if item_ids.len() > 64 {
                    return Err("invalid-request");
                }
                let mut items = Vec::new();
                for id in item_ids {
                    if let Some(profile) = load_profile(id)? {
                        if !profile.valid() {
                            return Err("invalid-stored-data");
                        }
                        items.push(json!({"actorId":id,"name":profile.name}));
                    }
                }
                Ok(json!({"items":items}))
            }
            Call::Allocate { count } => {
                if !allowed || !(1..=3).contains(&count) {
                    return Err("access-denied");
                }
                Ok(json!(world_data::new_item_ids(count).map_err(world_error)?))
            }
            Call::BeginEnsureProfile { item_id, profile } => {
                if !allowed && !workflow(p) {
                    return Err("access-denied");
                }
                self.begin(who, Write::Ensure { item_id, profile })
            }
            Call::BeginUpdateProfile {
                item_id,
                expected_revision,
                profile,
            } => {
                if !allowed {
                    return Err("access-denied");
                }
                self.begin(
                    who,
                    Write::Update {
                        item_id,
                        expected_revision,
                        profile,
                    },
                )
            }
            Call::BeginDeleteProfile {
                item_id,
                expected_revision,
            } => {
                // Only the owner's own UI may remove a profile with its edit grant.
                let current = runtime_context::current().map_err(|_| "unavailable")?;
                if p.instance_id != current.principal.instance_id
                    || p.component_id != "ui"
                    || !admission::permits(CONTRACT, p, "begin-update-profile")
                {
                    return Err("access-denied");
                }
                if self.operations.len() + self.execution.len() >= 16 {
                    return Err("limit-exceeded");
                }
                let providers = runtime_context::selected_providers("rintawa.roleplay.workflow", 2)
                    .map_err(|_| "role-owner-unavailable")?;
                if providers.is_empty() {
                    return self.begin(
                        who,
                        Write::Delete {
                            item_id,
                            expected_revision,
                        },
                    );
                }
                if providers.len() != 1 {
                    return Err("role-owner-unavailable");
                }
                let token =
                    URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                let deadline = host::monotonic_millis()
                    .map_err(|_| "clock-unavailable")?
                    .saturating_add(10000);
                self.operations
                    .admit(
                        token.clone(),
                        who,
                        Pending::DeleteCheck {
                            item_id,
                            expected_revision,
                            query: ReadQuery::default(),
                            deadline,
                        },
                    )
                    .map_err(|_| "limit-exceeded")?;
                Ok(json!({"status":"pending","operation":token,"itemIds":[item_id]}))
            }
            Call::BeginStoreAsset { resource } => {
                if !allowed {
                    return Err("access-denied");
                }
                self.store_asset(who, resource)
            }
            Call::DiscardResource { resource } => {
                if !allowed {
                    return Err("access-denied");
                }
                user_resources::release_resource(&resource.native()?).map_err(resource_error)?;
                Ok(Value::Null)
            }
            Call::Status { operation } => match self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
            {
                Some(outcome) => serde_json::to_value(outcome).map_err(|_| "unavailable"),
                None => Ok(json!({"status":"pending"})),
            },
            Call::Release { operation } => {
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(Value::Null)
            }
        }
    }
    fn begin(&mut self, who: Caller, input: Write) -> Result<Value, &'static str> {
        if self.operations.len() + self.execution.len() >= 16 {
            return Err("limit-exceeded");
        }
        let item = input.item_id();
        let existing = load_profile(item)?;
        if let Write::Ensure { profile, .. } = &input {
            if !profile.valid() || profile.revision != "0" {
                return Err("invalid-profile");
            }
            if let Some(existing) = existing {
                if existing == *profile {
                    let token =
                        URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
                    self.operations
                        .admit(
                            token.clone(),
                            who,
                            Pending::Write {
                                item_id: item,
                                ticket: 0,
                            },
                        )
                        .map_err(|_| "limit-exceeded")?;
                    self.operations
                        .finish(
                            &token,
                            Outcome::Committed {
                                item_ids: vec![item.to_string()],
                            },
                        )
                        .map_err(|_| "unavailable")?;
                    return Ok(json!({"status":"pending","operation":token,"itemIds":[item]}));
                }
                return Err("conflicting-initialization");
            }
        }
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        let payload = serde_json::to_string(&input).map_err(|_| "invalid-request")?;
        let ticket = world_data::submit(WRITE, &payload).map_err(world_error)?;
        self.operations
            .admit(
                token.clone(),
                who,
                Pending::Write {
                    item_id: item,
                    ticket,
                },
            )
            .map_err(|_| "limit-exceeded")?;
        Ok(json!({"status":"pending","operation":token,"itemIds":[item]}))
    }
    fn store_asset(&mut self, who: Caller, resource: Resource) -> Result<Value, &'static str> {
        if self.operations.len() + self.execution.len() >= 16 {
            return Err("limit-exceeded");
        }
        let reference = resource.native()?;
        let owned = user_resources::take_resource(&reference).map_err(resource_error)?;
        let result = (|| {
            let bytes =
                user_resources::read_resource(&owned, owned.size).map_err(resource_error)?;
            if bytes.len() as u64 != owned.size {
                return Err("invalid-resource");
            }
            if owned.media_type == "text/plain" && std::str::from_utf8(&bytes).is_err() {
                return Err("invalid-resource");
            }
            if owned.media_type == "image/png" && !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err("invalid-resource");
            }
            let upload =
                asset_store::begin_upload(&owned.media_type, owned.size).map_err(asset_error)?;
            Ok((bytes, upload))
        })();
        let release = user_resources::release_resource(&owned).map_err(resource_error);
        let (bytes, handle) = result?;
        if let Err(e) = release {
            let _ = asset_store::cancel_upload(handle);
            return Err(e);
        }
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        if self
            .operations
            .admit(
                token.clone(),
                who,
                Pending::Upload {
                    handle,
                    bytes,
                    offset: 0,
                },
            )
            .is_err()
        {
            let _ = asset_store::cancel_upload(handle);
            return Err("limit-exceeded");
        }
        Ok(json!({"status":"pending","operation":token,"itemIds":[]}))
    }
}
fn scene_characters(work: &SceneRead, rows: Vec<Vec<u8>>) -> Result<Value, &'static str> {
    if rows.len() != 1 {
        return Err("invalid-response");
    }
    let envelope: Value = serde_json::from_slice(&rows[0]).map_err(|_| "invalid-response")?;
    if envelope["ok"] != true {
        return Err("scene-owner-unavailable");
    }
    let v = &envelope["value"];
    let revision = v["revision"].as_str().ok_or("invalid-response")?;
    if work
        .expected_revision
        .as_deref()
        .is_some_and(|r| r != revision)
    {
        return Err("stale-context");
    }
    let members: Vec<Uuid> =
        serde_json::from_value(v["items"].clone()).map_err(|_| "invalid-response")?;
    if members.len() > 512 || work.after > members.len() {
        return Err("invalid-response");
    }
    let end = (work.after + 32).min(members.len());
    let mut items = vec![];
    for id in &members[work.after..end] {
        if let Some(p) = load_profile(*id)? {
            if !p.valid() {
                return Err("invalid-character");
            }
            items.push(json!({"id":id,"name":p.name,"portrait":p.portrait}));
        }
    }
    let next = if end < members.len() {
        Some(end.to_string())
    } else {
        None
    };
    Ok(json!({"sceneId":work.scene_id,"revision":revision,"items":items,"next":next}))
}
impl exports::rintawa::engine::guest::Guest for Character {
    fn register() {
        registration::define_contract(
            discovery::CONTRACT,
            1,
            registration::ResolutionPolicy::Multiple,
        )
        .expect("discovery contribution contract");
        registration::provide_contract(discovery::CONTRACT, 1, &[])
            .expect("Character discovery contributor");

        admission::register(CONTRACT);
        registration::define_contract(CONTRACT, 2, registration::ResolutionPolicy::Single)
            .expect("Character contract");
        registration::provide_contract(CONTRACT, 2, &[]).expect("Character provider");
        for (name, kind, schema) in [
            (
                "rintawa.character.profile",
                world_registration::SchemaKind::Property,
                model::profile_schema(),
            ),
            (
                "rintawa.character.write-profile",
                world_registration::SchemaKind::Command,
                model::write_schema(),
            ),
        ] {
            world_registration::register_world_schema(
                name,
                1,
                kind,
                world_registration::SchemaOwnership::Exclusive,
                &schema.to_string(),
            )
            .expect("Character schema");
        }
    }
    fn start() {
        let task = runtime_tasks::spawn_transport_pump(10).expect("Character task");
        STATE.with_borrow_mut(|s| {
            *s = State::default();
            s.task = Some(task)
        });
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::task_handler::Guest for Character {
    fn on_task(handle: u64) {
        if !queries::flush() {
            return;
        }
        let Ok(context) = runtime_context::current() else {
            return;
        };
        if context.world_id.is_none() || !selected(&context) {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task != Some(handle) {
                return;
            }
            s.poll_operations();
            let now = host::monotonic_millis().ok();
            s.advance_scene_reads(now);
            s.execution.tick(now, s.operations.len());
            if s.catalog_declaration.is_none() {
                s.catalog_declaration =
                    transport::declare_polled("rintawa/scenes/catalogs/v1").ok();
            }
            if let Some(d) = s.catalog_declaration {
                for _ in 0..2 {
                    if !s.replies.flush() {
                        break;
                    }
                    let Ok(Some(q)) = transport::next_query(d) else {
                        break;
                    };
                    let reply = scene_catalog(&context.principal, &q.payload).map(response);
                    if !s.replies.send(q.handle, reply.as_deref()) {
                        break;
                    }
                }
            }
            if s.discovery_declaration.is_none() {
                s.discovery_declaration = transport::declare_polled(discovery::POINT).ok();
            }
            if let Some(d) = s.discovery_declaration {
                for _ in 0..2 {
                    if !s.replies.flush() {
                        break;
                    }
                    let Ok(Some(q)) = transport::next_query(d) else {
                        break;
                    };
                    let reply = response(s.discover(&q.caller, &q.payload));
                    if !s.replies.send(q.handle, Some(&reply)) {
                        break;
                    }
                }
            }
            let d = match s.declaration {
                Some(d) => d,
                None => match transport::declare_polled(POINT) {
                    Ok(d) => {
                        s.declaration = Some(d);
                        d
                    }
                    Err(_) => return,
                },
            };
            for _ in 0..4 {
                if !s.replies.flush() {
                    break;
                }
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                if s.maybe_scene_read(&q, now) {
                    continue;
                }
                let reply = response(s.dispatch(&q.caller, &q.payload));
                if !s.replies.send(q.handle, Some(&reply)) {
                    break;
                }
            }
        });
    }
}
impl exports::rintawa::engine::world_system::Guest for Character {
    fn evaluate(command: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        use exports::rintawa::engine::world_system::Error;
        let result = (|| -> Result<Value, &'static str> {
            let envelope: Value = rintawa_execution_contracts::decode(command.as_bytes())?;
            if let Some(tx) = admission::evaluate(CONTRACT, &envelope)? {
                return Ok(tx);
            }
            if envelope["schema"] != WRITE {
                return Err("invalid-command");
            }
            let input: Write = serde_json::from_value(envelope["payload"].clone())
                .map_err(|_| "invalid-command")?;
            let item = input.item_id();
            let existing = world_system_snapshot::load_property(&item.to_string(), PROFILE)
                .map_err(|_| "snapshot-unavailable")?
                .map(|s| {
                    serde_json::from_value::<Profile>(property_data(s)?)
                        .map_err(|_| "invalid-stored-data")
                })
                .transpose()?;
            let item_exists = world_system_snapshot::load_item(&item.to_string())
                .map_err(|_| "snapshot-unavailable")?
                .is_some();
            model::changes(&input, item_exists, existing.as_ref())
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| Error::Rejected(e.into()))
    }
}
fn native_asset(a: &Asset) -> Result<asset_store::AssetRef, &'static str> {
    if !a.valid(&a.media_type) {
        return Err("invalid-asset");
    }
    Ok(asset_store::AssetRef {
        digest: a.digest.clone(),
        size: a.size.parse().map_err(|_| "invalid-asset")?,
        media_type: a.media_type.clone(),
    })
}
rintawa_guest_sdk::domain::export!(Character with_types_in rintawa_guest_sdk::domain);

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CatalogRecipient {
    instance_id: String,
    component_id: String,
    activation: String,
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum CatalogCall {
    Describe {},
    Search {
        catalog_id: String,
        query: String,
        after: Option<Uuid>,
        provider: CatalogRecipient,
    },
    DescribeItems {
        item_ids: Vec<Uuid>,
    },
}
fn scene_catalog(
    owner: &runtime_context::Principal,
    bytes: &[u8],
) -> Option<Result<Value, &'static str>> {
    let result = (|| -> Result<Option<Value>, &'static str> {
        if bytes.len() > MAX_REPLY {
            return Err("message-too-large");
        }
        let call: CatalogCall = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        let row = |id: Value, data: Value| json!({"itemId":id,"label":data["name"],"detail":""});
        match call {
            CatalogCall::Describe {} => Ok(Some(
                json!({"catalogs":[{"id":"characters","label":"Characters","order":10}]}),
            )),
            CatalogCall::Search {
                catalog_id,
                query,
                after,
                provider,
            } => {
                if provider.instance_id != owner.instance_id
                    || provider.component_id != owner.component_id
                    || provider.activation != owner.activation.to_string()
                {
                    return Ok(None);
                }
                if catalog_id != "characters" || query.len() > 256 {
                    return Err("invalid-request");
                }
                let rows = world_data::find_properties(
                    PROFILE,
                    after.map(|x| x.to_string()).as_deref(),
                    8,
                )
                .map_err(world_error)?;
                let mut items = vec![];
                let mut next = Value::Null;
                let count = rows.len();
                for raw in rows {
                    let v: Value = serde_json::from_str(&raw).map_err(|_| "invalid-stored-data")?;
                    next = v["item"].clone();
                    let label = v["data"]["name"].as_str().unwrap_or("").to_lowercase();
                    if label.contains(&query.to_lowercase()) {
                        items.push(row(v["item"].clone(), v["data"].clone()))
                    }
                }
                if count < 8 {
                    next = Value::Null
                }
                Ok(Some(json!({"items":items,"next":next})))
            }
            CatalogCall::DescribeItems { item_ids } => {
                if item_ids.len() > 32 {
                    return Err("invalid-request");
                }
                let mut items = vec![];
                for id in item_ids {
                    if let Some(p) = load_profile(id)? {
                        items.push(row(json!(id), json!(p)))
                    }
                }
                Ok(Some(json!({"items":items})))
            }
        }
    })();
    match result {
        Ok(None) => None,
        Ok(Some(v)) => Some(Ok(v)),
        Err(e) => Some(Err(e)),
    }
}
