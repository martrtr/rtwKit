//! Owner-backed setup and RP lifecycle. Each foreign write is made through its owner.
use crate::model::{self, *};
use crate::personas;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{
    asset_store, preferences, registration, runtime_tasks, user_resources, world_sessions,
};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations};
use rintawa_execution_contracts::guest_admission as admission;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::queries;
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::BTreeMap};
use uuid::Uuid;
#[path = "card.rs"]
mod card;
#[path = "context.rs"]
mod context;
#[path = "openings.rs"]
mod openings;
use openings::OpeningWork;
const POINT: &str = "rintawa/narrator/v1";
const WORKFLOW: &str = "rintawa/roleplay/v2";
struct Narrator;
type R<T> = model::Result<T>;
fn decode<T: serde::de::DeserializeOwned>(v: &Value) -> R<T> {
    serde_json::from_value(v.clone()).map_err(|_| "invalid-request")
}
fn parse(raw: String) -> R<Value> {
    serde_json::from_str(&raw).map_err(|_| "invalid-stored-data")
}
fn prop(raw: String) -> R<Value> {
    parse(raw)?
        .get("data")
        .cloned()
        .ok_or("invalid-stored-data")
}
fn load(id: &str, key: &str, snapshot: bool) -> R<Option<Value>> {
    let raw = if snapshot {
        world_system_snapshot::load_property(id, key).map_err(|_| "snapshot-unavailable")?
    } else {
        world_data::load_property(id, key).map_err(|_| "unavailable")?
    };
    raw.map(prop).transpose()
}
fn setup() -> R<Setup> {
    let s: Setup = decode(&load(ROOT, SETUP, false)?.ok_or("unsupported-model")?)?;
    s.validate()?;
    Ok(s)
}
fn narration(snapshot: bool) -> R<Narration> {
    load(ROOT, MODE, snapshot)?
        .as_ref()
        .map(decode)
        .transpose()
        .map(Option::unwrap_or_default)
}
fn world_view(mut world: Value) -> R<Value> {
    if !world.is_object() {
        return Err("invalid-stored-data");
    }
    world["narration"] = json!(narration(false)?);
    Ok(world)
}
fn roles() -> R<World> {
    if setup()?.phase != "ready" {
        return Err("setup-incomplete");
    }
    let w: World = decode(&load(ROOT, WORLD, false)?.ok_or("missing-narrator")?)?;
    w.validate()?;
    Ok(w)
}
fn persona_worlds() -> R<BTreeMap<Uuid, String>> {
    let rows = world_sessions::list_worlds().map_err(|_| "persona-library-unavailable")?;
    Ok(rows
        .into_iter()
        .filter_map(|row| row.world_id.parse().ok().map(|id| (id, row.title)))
        .collect())
}
fn current_world() -> R<Uuid> {
    runtime_context::current()
        .ok()
        .and_then(|context| context.world_id)
        .and_then(|id| id.parse().ok())
        .ok_or("persona-library-unavailable")
}
fn read_persona(id: Uuid) -> R<personas::Publication> {
    use personas::Publication;
    use preferences::PublishedError;
    match preferences::read_world_publication(&id.to_string()) {
        Ok(Some(raw)) => Ok(Publication::Value(raw)),
        Ok(None) => Ok(Publication::Missing),
        Err(PublishedError::Unavailable | PublishedError::MessageTooLarge) => {
            Ok(Publication::Unavailable)
        }
        Err(PublishedError::AccessNotActive | PublishedError::PermissionDenied) => {
            Err("persona-library-unavailable")
        }
    }
}
fn publish_persona(mut profile: Character) -> R<()> {
    profile.revision = "0".into();
    profile.validate()?;
    let value = serde_json::to_string(&profile).map_err(|_| "invalid-persona")?;
    preferences::publish_world_preference(Some(&value)).map_err(|_| "persona-library-unavailable")
}

#[derive(Default)]
struct PersonaPublisher {
    next_refresh: u64,
    pending: Option<(Uuid, Rpc)>,
    published: Option<Character>,
}
impl PersonaPublisher {
    fn tick(&mut self, now: u64) {
        if self.pending.is_none() {
            if now < self.next_refresh {
                return;
            }
            self.next_refresh = now.saturating_add(5000);
            let Ok(world) = roles() else { return };
            self.pending = Some((world.player_id, Rpc::default()));
        }
        let (id, rpc) = self.pending.as_mut().unwrap();
        let result = rpc.advance(
            "rintawa.character",
            2,
            "rintawa/character/v2",
            json!({"method":"get","itemId":id}),
        );
        if matches!(result, Ok(None)) {
            return;
        }
        self.pending = None;
        if let Ok(Some(value)) = result
            && let Ok(profile) = decode::<Character>(&value["profile"])
            && self.published.as_ref() != Some(&profile)
            && publish_persona(profile.clone()).is_ok()
        {
            self.published = Some(profile);
        }
    }
}
fn caller(p: &runtime_context::Principal) -> Caller {
    Caller {
        instance_id: p.instance_id.clone(),
        component_id: p.component_id.clone(),
        activation: p.activation,
    }
}
fn selected(id: &str, version: u32, p: &runtime_context::Principal) -> bool {
    runtime_context::selected_providers(id, version)
        .is_ok_and(|v| v.len() == 1 && caller(&v[0]) == caller(p))
}
fn response(v: R<Value>) -> Vec<u8> {
    rintawa_execution_contracts::encode(&match v {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    })
    .unwrap_or_else(|_| br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec())
}
fn random() -> R<String> {
    Ok(URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?))
}
fn ids(count: u32) -> R<Vec<Uuid>> {
    let mut result = Vec::new();
    while result.len() < count as usize {
        let n = (count as usize - result.len()).min(32) as u32;
        for id in world_data::new_item_ids(n).map_err(|_| "unavailable")? {
            result.push(id.parse().map_err(|_| "unavailable")?);
        }
    }
    Ok(result)
}

fn native(a: &Asset) -> R<asset_store::AssetRef> {
    Ok(asset_store::AssetRef {
        digest: a.digest.clone(),
        size: a.size.parse().map_err(|_| "invalid-asset")?,
        media_type: a.media_type.clone(),
    })
}
fn asset(a: asset_store::AssetRef) -> Asset {
    Asset {
        digest: a.digest,
        size: a.size.to_string(),
        media_type: a.media_type,
    }
}

#[derive(Default)]
struct Document {
    reader: Option<u64>,
    bytes: Vec<u8>,
}
impl Document {
    fn read(&mut self, a: &Asset, kind: &str, max: u64) -> R<Option<Vec<u8>>> {
        a.validate(kind, max)?;
        if self.reader.is_none() {
            self.reader =
                Some(asset_store::open_asset(&native(a)?).map_err(|_| "asset-unavailable")?)
        }
        for _ in 0..2 {
            let b = asset_store::read_asset(self.reader.unwrap(), 32768)
                .map_err(|_| "asset-unavailable")?;
            if b.is_empty() {
                asset_store::close_asset(self.reader.unwrap()).map_err(|_| "asset-unavailable")?;
                self.reader = None;
                if self.bytes.len().to_string() != a.size {
                    return Err("invalid-asset");
                }
                return Ok(Some(std::mem::take(&mut self.bytes)));
            }
            if self.bytes.len() as u64 + b.len() as u64 > max {
                return Err("source-too-large");
            }
            self.bytes.extend(b)
        }
        Ok(None)
    }
}
impl Drop for Document {
    fn drop(&mut self) {
        if let Some(h) = self.reader.take() {
            let _ = asset_store::close_asset(h);
        }
    }
}
#[derive(Default)]
struct Rpc {
    query: Option<u64>,
    operation: Option<String>,
    peer: Option<Caller>,
    target: Option<Caller>,
    terminal: Option<Value>,
}
impl Rpc {
    fn advance(
        &mut self,
        contract: &str,
        version: u32,
        point: &str,
        payload: Value,
    ) -> R<Option<Value>> {
        if self.query.is_none() {
            let ps = if let Some(target) = &self.target {
                runtime_context::resolve_provider(
                    contract,
                    version,
                    &target.instance_id,
                    &target.component_id,
                )
                .map_err(|_| "owner-unavailable")?
                .filter(|p| caller(p) == *target)
                .into_iter()
                .collect::<Vec<_>>()
            } else {
                runtime_context::selected_providers(contract, version)
                    .map_err(|_| "owner-unavailable")?
            };
            if ps.len() != 1 {
                return Err("owner-unavailable");
            }
            let peer = caller(&ps[0]);
            if self.peer.as_ref().is_some_and(|p| p != &peer) {
                return Err("outcome-unknown");
            }
            self.peer = Some(peer);
            let q = if self.terminal.is_some() {
                json!({"method":"release","operation":self.operation})
            } else if self.operation.is_some() {
                json!({"method":"status","operation":self.operation})
            } else {
                payload
            };
            let bytes = rintawa_execution_contracts::encode(&q)?;
            self.query = Some(
                if self.target.is_some() {
                    transport::begin_query_peer(point, &bytes, &ps[0])
                } else {
                    transport::begin_query_to(point, &bytes, &ps[0])
                }
                .map_err(|_| "owner-unavailable")?,
            );
            return Ok(None);
        }
        let h = self.query.unwrap();
        let Some(rows) = transport::poll_query(h).map_err(|_| "outcome-unknown")? else {
            return Ok(None);
        };
        queries::close(h);
        self.query = None;
        if let Some(v) = self.terminal.take() {
            self.operation = None;
            self.peer = None;
            self.target = None;
            return Ok(Some(v));
        }
        if rows.len() != 1 {
            return Err("outcome-unknown");
        }
        let v: Value = serde_json::from_slice(&rows[0]).map_err(|_| "invalid-owner-response")?;
        if v["ok"] != true {
            return Err(match v["error"]["code"].as_str() {
                Some("stale-context") => "stale-context",
                Some("conflicting-initialization") => "conflicting-initialization",
                Some("setup-closed") => "setup-closed",
                Some("invalid-opening") => "invalid-opening",
                Some("opening-closed") => "opening-closed",
                Some("access-denied") => "access-denied",
                _ => "owner-request-failed",
            });
        }
        let v = v["value"].clone();
        if let Some(op) = v["operation"].as_str() {
            self.operation = Some(op.into());
            return Ok(None);
        }
        match v["status"].as_str() {
            Some("pending") => Ok(None),
            Some("committed") => {
                self.terminal = Some(v);
                Ok(None)
            }
            Some("unknown") => Err("outcome-unknown"),
            Some("failed") => {
                host::log(
                    host::LogLevel::Warn,
                    &format!("Owner {contract} operation failed: {}", v["reason"]),
                );
                Err(match v["reason"].as_str() {
                    Some("conflicting-initialization") => "conflicting-initialization",
                    Some("stale-context") => "stale-context",
                    Some("invalid-opening") => "invalid-opening",
                    Some("opening-closed") => "opening-closed",
                    Some("invalid-source") => "invalid-source",
                    Some("invalid-card") => "invalid-card",
                    Some("unsupported-card-version") => "unsupported-card-version",
                    Some("missing-card-metadata") => "missing-card-metadata",
                    Some("invalid-card-image") => "invalid-card-image",
                    Some("invalid-lore") => "invalid-lore",
                    Some("access-denied") => "access-denied",
                    Some("message-too-large") => "message-too-large",
                    Some("source-too-large") => "source-too-large",
                    Some("draft-too-large") => "draft-too-large",
                    Some("unavailable") => "unavailable",
                    _ => "owner-write-failed",
                })
            }
            _ => {
                self.peer = None;
                Ok(Some(v))
            }
        }
    }
}
impl Drop for Rpc {
    fn drop(&mut self) {
        if let Some(q) = self.query.take() {
            queries::close(q)
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Resource {
    id: String,
    media_type: String,
    size: String,
    name: Option<String>,
}
impl Resource {
    fn native(&self) -> R<user_resources::ResourceRef> {
        Ok(user_resources::ResourceRef {
            id: self.id.clone(),
            media_type: self.media_type.clone(),
            size: self.size.parse().map_err(|_| "invalid-resource")?,
            name: self.name.clone(),
        })
    }
}
struct ImportDoc {
    resource: Option<user_resources::ResourceRef>,
    upload: Option<u64>,
    bytes: Vec<u8>,
    offset: usize,
    media_type: String,
}
impl ImportDoc {
    fn new(r: Resource) -> R<Self> {
        let r = r.native()?;
        if !matches!(r.media_type.as_str(), "text/plain" | "application/json")
            || r.size == 0
            || r.size > 4 * 1024 * 1024
        {
            return Err("invalid-document");
        }
        Ok(Self {
            media_type: r.media_type.clone(),
            resource: Some(user_resources::take_resource(&r).map_err(|_| "invalid-resource")?),
            upload: None,
            bytes: vec![],
            offset: 0,
        })
    }
    fn advance(&mut self) -> R<Option<Value>> {
        if self.upload.is_none() {
            let r = self.resource.as_ref().ok_or("invalid-resource")?;
            self.bytes = user_resources::read_resource(r, 4 * 1024 * 1024)
                .map_err(|_| "resource-unavailable")?;
            if self.bytes.len() as u64 != r.size {
                return Err("invalid-resource");
            }
            if self.media_type == "text/plain" {
                std::str::from_utf8(&self.bytes).map_err(|_| "invalid-document")?;
            } else {
                serde_json::from_slice::<Value>(&self.bytes).map_err(|_| "invalid-document")?;
            }
            self.upload = Some(
                asset_store::begin_upload(&self.media_type, r.size)
                    .map_err(|_| "asset-unavailable")?,
            );
        }
        let end = (self.offset + 32768).min(self.bytes.len());
        if end > self.offset {
            asset_store::append_upload(self.upload.unwrap(), &self.bytes[self.offset..end])
                .map_err(|_| "asset-unavailable")?;
            self.offset = end;
            return Ok(None);
        }
        let a = asset_store::finish_upload(self.upload.take().unwrap())
            .map_err(|_| "asset-unavailable")?;
        Ok(Some(json!({"status":"committed","asset":asset(a)})))
    }
}
impl Drop for ImportDoc {
    fn drop(&mut self) {
        if let Some(h) = self.upload.take() {
            let _ = asset_store::cancel_upload(h);
        }
        if let Some(r) = self.resource.take() {
            let _ = user_resources::release_resource(&r);
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Write {
    Setup {
        expected_revision: String,
        setup: Setup,
    },
    EnsureNative {
        narrator_id: Uuid,
        profile: Profile,
        world: World,
        narration: Narration,
    },
    Configure {
        narrator_id: Uuid,
        expected_revision: String,
        profile: Profile,
        expected_world_revision: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        narration: Option<Narration>,
        scenario: Option<Asset>,
    },
}
fn submit(v: Write) -> R<u64> {
    world_data::submit(
        WRITE,
        &serde_json::to_string(&v).map_err(|_| "invalid-request")?,
    )
    .map_err(|_| "unavailable")
}
fn poll(t: &mut Option<u64>) -> R<bool> {
    let Some(h) = *t else { return Ok(false) };
    match world_data::poll(h) {
        Ok(world_data::TicketStatus::Pending) => Ok(false),
        Ok(world_data::TicketStatus::Committed) => {
            let _ = world_data::close(h);
            *t = None;
            Ok(true)
        }
        Ok(world_data::TicketStatus::Failed(e)) => {
            let _ = world_data::close(h);
            *t = None;
            Err(if e.contains("stale-context") {
                "stale-context"
            } else if e.contains("setup-closed") {
                "setup-closed"
            } else if e.contains("conflicting-initialization") {
                "conflicting-initialization"
            } else {
                "write-failed"
            })
        }
        Err(_) => Err("outcome-unknown"),
    }
}

fn write_tick(command: &Write, ticket: &mut Option<u64>) -> R<Option<Value>> {
    if ticket.is_none() {
        *ticket = Some(submit(decode(
            &serde_json::to_value(command).map_err(|_| "invalid-request")?,
        )?)?);
        return Ok(None);
    }
    Ok(poll(ticket)?.then(|| json!({"status":"committed","itemIds":[]})))
}
fn save_draft_tick(
    base: &Setup,
    asset: &Asset,
    document: &mut Document,
    ticket: &mut Option<u64>,
) -> R<Option<Value>> {
    if ticket.is_some() {
        return Ok(poll(ticket)?.then(|| json!({"status":"committed","itemIds":[]})));
    }
    let Some(bytes) = document.read(asset, "application/json", 4 * 1024 * 1024)? else {
        return Ok(None);
    };
    let draft: Draft = serde_json::from_slice(&bytes).map_err(|_| "invalid-draft")?;
    let mut next = base.clone();
    next.revision = revision(&base.revision)?
        .checked_add(1)
        .ok_or("revision-exhausted")?
        .to_string();
    next.draft_ref = Some(asset.clone());
    next.assets = draft.references()?;
    let command = Write::Setup {
        expected_revision: base.revision.clone(),
        setup: next,
    };
    if serde_json::to_vec(&command)
        .map_err(|_| "invalid-draft")?
        .len()
        > 1024 * 1024 - 96 * 1024
    {
        return Err("draft-manifest-too-large");
    }
    *ticket = Some(submit(command)?);
    Ok(None)
}

struct Freeze {
    owners: card::Owners,
    base: Setup,
    document: Document,
    ticket: Option<u64>,
    draft: Option<Draft>,
    opening_checked: bool,
    lore_index: usize,
    rpc: Rpc,
}
impl Freeze {
    fn advance(&mut self) -> R<Option<Value>> {
        if self.ticket.is_some() {
            return Ok(poll(&mut self.ticket)?.then(|| json!({"status":"committed","itemIds":[]})));
        }
        let a = self.base.draft_ref.as_ref().ok_or("invalid-draft")?;
        if self.draft.is_none() {
            let Some(bytes) = self.document.read(a, "application/json", 4 * 1024 * 1024)? else {
                return Ok(None);
            };
            let draft: Draft = serde_json::from_slice(&bytes).map_err(|_| "invalid-draft")?;
            draft.validate()?;
            if self.base.assets != draft.references()? {
                return Err("invalid-draft-dependencies");
            }
            self.draft = Some(draft);
            return Ok(None);
        }
        let d = self.draft.as_ref().unwrap();
        if !self.opening_checked {
            if let Some(id) = &d.opening_id {
                let opening = d
                    .story
                    .openings
                    .iter()
                    .find(|o| &o.id == id)
                    .ok_or("invalid-opening")?;
                if opening
                    .text
                    .as_ref()
                    .is_some_and(|a| a.size.parse::<u64>().unwrap_or(u64::MAX) > 16384)
                {
                    return Err("opening-too-large");
                }
                let Some(bytes) = self.document.read(
                    opening.text.as_ref().ok_or("invalid-opening")?,
                    "text/plain",
                    16384,
                )?
                else {
                    return Ok(None);
                };
                let raw = String::from_utf8(bytes).map_err(|_| "invalid-opening")?;
                let text = expand(
                    &raw,
                    d.story
                        .narrator
                        .prompt_name
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&d.story.narrator.name),
                    &d.player.name,
                    "",
                );
                if text.trim().is_empty() || text.len() > 16384 {
                    return Err("invalid-opening");
                }
                let id = Uuid::nil();
                rintawa_execution_contracts::encode(&json!({"method":"begin-select-opening","openingId":d.opening_id,"conversationId":id,"messageId":id,"entryId":id,"expectedConversationRevision":"0","expectedLastEntryId":null,"text":text,"attribution":{"kind":"actor","actorId":id,"name":d.story.narrator.name,"generatedBy":null}})).map_err(|_|"opening-too-large")?;
            }
            self.opening_checked = true;
            return Ok(None);
        }
        if self.lore_index < d.story.lore.len() {
            let mut record = d.story.lore[self.lore_index].clone();
            record.as_object_mut().ok_or("invalid-lore")?.remove("id");
            record["revision"] = json!("1");
            if let Some(v) = self.rpc.advance(
                "rintawa.world-atlas",
                1,
                "rintawa/world-atlas/v1",
                json!({"method":"validate-native-lore","record":record}),
            )? {
                if v != json!({"valid":true}) {
                    return Err("invalid-lore");
                }
                self.lore_index += 1;
            }
            return Ok(None);
        }
        if !self.owners.check(d)? {
            return Ok(None);
        }
        let split = 5 + d.story.lore.len();
        let allocated = ids((split + d.selected_entities().count()) as u32)?;
        let mut frozen = self.base.clone();
        frozen.phase = "finalizing".into();
        frozen.frozen_snapshot_ref = Some(a.clone());
        frozen.reserved_ids = Some(Reserved {
            narrator: allocated[0],
            player: allocated[1],
            context: allocated[2],
            message: allocated[3],
            entry: allocated[4],
            lore: allocated[5..split].to_vec(),
            entities: allocated[split..].to_vec(),
        });
        frozen.revision = revision(&self.base.revision)?
            .checked_add(1)
            .ok_or("revision-exhausted")?
            .to_string();
        self.ticket = Some(submit(Write::Setup {
            expected_revision: self.base.revision.clone(),
            setup: frozen,
        })?);
        Ok(None)
    }
}

struct AssetUpload {
    bytes: Vec<u8>,
    offset: usize,
    handle: Option<u64>,
}
impl AssetUpload {
    fn advance(&mut self) -> R<Option<Asset>> {
        if self.handle.is_none() {
            self.handle = Some(
                asset_store::begin_upload("application/json", self.bytes.len() as u64)
                    .map_err(|_| "asset-unavailable")?,
            );
        }
        let end = (self.offset + 32768).min(self.bytes.len());
        if end > self.offset {
            asset_store::append_upload(self.handle.unwrap(), &self.bytes[self.offset..end])
                .map_err(|_| "asset-unavailable")?;
            self.offset = end;
            return Ok(None);
        }
        let a = asset_store::finish_upload(self.handle.take().unwrap())
            .map_err(|_| "asset-unavailable")?;
        Ok(Some(asset(a)))
    }
}
impl Drop for AssetUpload {
    fn drop(&mut self) {
        if let Some(h) = self.handle.take() {
            let _ = asset_store::cancel_upload(h);
        }
    }
}

struct Finalize {
    entities: card::Apply,
    setup: Setup,
    draft: Option<Draft>,
    read: Document,
    opening: Option<String>,
    stage: usize,
    rpc: Rpc,
    ticket: Option<u64>,
    profile: Option<Profile>,
    openings_asset: Option<Asset>,
    openings_upload: Option<AssetUpload>,
}
impl Finalize {
    fn advance(&mut self) -> R<Option<Value>> {
        if self.draft.is_none() {
            let Some(b) = self.read.read(
                self.setup
                    .frozen_snapshot_ref
                    .as_ref()
                    .ok_or("invalid-setup")?,
                "application/json",
                4 * 1024 * 1024,
            )?
            else {
                return Ok(None);
            };
            let d: Draft = serde_json::from_slice(&b).map_err(|_| "invalid-draft")?;
            d.validate()?;
            if self.setup.reserved_ids.as_ref().is_none_or(|r| {
                r.lore.len() != d.story.lore.len()
                    || r.entities.len() != d.selected_entities().count()
            }) {
                return Err("invalid-setup");
            }
            self.draft = Some(d);
            return Ok(None);
        }
        let d = self.draft.as_ref().unwrap();
        let ids = self.setup.reserved_ids.as_ref().ok_or("invalid-setup")?;
        if self.stage == 0 {
            if let Some(id) = &d.opening_id {
                let o = d
                    .story
                    .openings
                    .iter()
                    .find(|o| &o.id == id)
                    .ok_or("invalid-opening")?;
                let Some(b) = self.read.read(
                    o.text.as_ref().ok_or("invalid-opening")?,
                    "text/plain",
                    16384,
                )?
                else {
                    return Ok(None);
                };
                let raw = String::from_utf8(b).map_err(|_| "invalid-document")?;
                self.opening = Some(expand(
                    &raw,
                    d.story
                        .narrator
                        .prompt_name
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&d.story.narrator.name),
                    &d.player.name,
                    "",
                ));
            }
            self.stage = 1;
            return Ok(None);
        }
        if self.stage == 4 && !self.entities.advance(d, ids)? {
            return Ok(None);
        }
        let members = || {
            [ids.narrator, ids.player]
                .into_iter()
                .chain(
                    d.selected_entities()
                        .zip(&ids.entities)
                        .filter_map(|(e, id)| e.present.then_some(*id)),
                )
                .collect::<std::collections::BTreeSet<_>>()
        };
        let finished=match self.stage {
            1=>self.rpc.advance("rintawa.character",2,"rintawa/character/v2",json!({"method":"begin-ensure-profile","itemId":ids.narrator,"profile":d.story.narrator.character()}))?.is_some(),
            2=>self.rpc.advance("rintawa.character",2,"rintawa/character/v2",json!({"method":"begin-ensure-profile","itemId":ids.player,"profile":d.player}))?.is_some(),
            3=>{
                if self.openings_asset.is_none(){if self.openings_upload.is_none(){let bytes=serde_json::to_vec(&d.story.openings).map_err(|_|"invalid-draft")?;if bytes.len()>4*1024*1024{return Err("openings-too-large")}self.openings_upload=Some(AssetUpload{bytes,offset:0,handle:None});}
if let Some(a)=self.openings_upload.as_mut().unwrap().advance()?{self.openings_asset=Some(a);self.openings_upload=None;}return Ok(None)}
                if self.ticket.is_none(){let n=&d.story.narrator;let profile=Profile{revision:"0".into(),prompt_name:n.prompt_name.clone(),instructions:n.instructions.clone(),post_history_instructions:n.post_history_instructions.clone(),dialogue_examples:n.dialogue_examples.clone(),openings_ref:self.openings_asset.clone(),source:d.story.source.clone()};self.profile=Some(profile.clone());self.ticket=Some(submit(Write::EnsureNative{narrator_id:ids.narrator,profile,narration:d.narration,world:World{revision:"0".into(),narrator_id:ids.narrator,player_id:ids.player,initial_context_id:ids.context,scenario:d.story.scenario.clone()}})?);return Ok(None)}poll(&mut self.ticket)?
            }
            4=>self.rpc.advance("rintawa.scenes",2,"rintawa/scenes/v2",json!({"method":"begin-ensure-context","itemId":ids.context,"title":d.title,"description":d.scene_description,"members":members(),"copyFrom":null}))?.is_some(),
            5=>self.rpc.advance("rintawa.chat",1,"rintawa/chat/v1",json!({"method":"begin-ensure-create","conversationId":ids.context,"title":d.title}))?.is_some(),
            n if n<6+d.story.lore.len()=>{
                let i=n-6;self.rpc.advance("rintawa.world-atlas",1,"rintawa/world-atlas/v1",json!({"method":"begin-ensure-native-lore","itemId":ids.lore[i],"lore":({let mut lore=d.story.lore[i].clone();lore.as_object_mut().ok_or("invalid-lore")?.remove("id");lore["revision"]=json!("1");lore})}))?.is_some()
            }
            n if n==6+d.story.lore.len()=>{
                if let Some(text)=&self.opening {self.rpc.advance("rintawa.chat",1,"rintawa/chat/v1",json!({"method":"begin-select-opening","openingId":d.opening_id,"conversationId":ids.context,"messageId":ids.message,"entryId":ids.entry,"expectedConversationRevision":"0","expectedLastEntryId":null,"text":text,"attribution":{"kind":"actor","actorId":ids.narrator,"name":d.story.narrator.name,"generatedBy":null}}))?.is_some()}else{true}
            }
            n if n==7+d.story.lore.len()=>{
                if let Some(v)=self.rpc.advance("rintawa.character",2,"rintawa/character/v2",json!({"method":"get","itemId":ids.narrator}))?{if v["profile"]!=json!(d.story.narrator.character()){return Err("conflicting-initialization")}true}else{false}
            }
            n if n==8+d.story.lore.len()=>{
                if let Some(v)=self.rpc.advance("rintawa.character",2,"rintawa/character/v2",json!({"method":"get","itemId":ids.player}))?{if v["profile"]!=json!(d.player){return Err("conflicting-initialization")}true}else{false}
            }
            n if n==9+d.story.lore.len()=>{
                if let Some(v)=self.rpc.advance("rintawa.scenes",2,"rintawa/scenes/v2",json!({"method":"get-context-members","itemId":ids.context}))?{let actual:Vec<Uuid>=decode(&v["items"])?;if actual.into_iter().collect::<std::collections::BTreeSet<_>>() !=members(){return Err("conflicting-initialization")}true}else{false}
            }
            n if n==10+d.story.lore.len()=>{
                if let Some(v)=self.rpc.advance("rintawa.scenes",2,"rintawa/scenes/v2",json!({"method":"get-scene","sceneId":ids.context}))?{if v["scene"]["title"]!=d.title||v["scene"]["description"]!=d.scene_description{return Err("conflicting-initialization")}true}else{false}
            }
            n if n==11+d.story.lore.len()=>{
                if let Some(v)=self.rpc.advance("rintawa.chat",1,"rintawa/chat/v1",json!({"method":"recent","conversationId":ids.context}))?{if v["conversation"]["title"]!=d.title{return Err("conflicting-initialization")}
let rows=v["items"].as_array().ok_or("invalid-response")?;if let Some(text)=&self.opening{if rows.len()!=1||rows[0]["messageId"]!=json!(ids.message)||rows[0]["entryId"]!=json!(ids.entry)||rows[0]["message"]["text"]!=*text||rows[0]["attribution"]["actorId"]!=json!(ids.narrator){return Err("conflicting-initialization")}}else if !rows.is_empty(){return Err("conflicting-initialization")}true}else{false}
            }
            n if n<12+2*d.story.lore.len()=>{
                let i=n-(12+d.story.lore.len());if let Some(v)=self.rpc.advance("rintawa.world-atlas",1,"rintawa/world-atlas/v1",json!({"method":"get-lore","itemId":ids.lore[i]}))?{let mut expected=d.story.lore[i].clone();expected["id"]=json!(ids.lore[i]);expected["revision"]=json!("1");if v!=expected{return Err("conflicting-initialization")}true}else{false}
            }
            _=>{
                if self.ticket.is_none(){let current=setup()?;if current.phase=="ready"{return Ok(Some(json!({"status":"committed","conversationId":ids.context,"itemIds":[ids.context]})))}
if current.frozen_snapshot_ref!=self.setup.frozen_snapshot_ref||current.reserved_ids!=self.setup.reserved_ids{return Err("conflicting-initialization")}
let p:Profile=decode(&load(&ids.narrator.to_string(),PROFILE,false)?.ok_or("missing-narrator")?)?;if Some(&p)!=self.profile.as_ref(){return Err("conflicting-initialization")}
let mut ready=current.clone();ready.phase="ready".into();ready.revision=revision(&ready.revision)?.checked_add(1).ok_or("revision-exhausted")?.to_string();ready.receipts=vec!["verified-initial-profiles-scene-history-lore".into()];self.ticket=Some(submit(Write::Setup{expected_revision:current.revision,setup:ready})?);return Ok(None)}
if poll(&mut self.ticket)?{
    let _ = publish_persona(d.player.clone());
    return Ok(Some(json!({"status":"committed","conversationId":ids.context,"itemIds":[ids.context]})))
}false
            }
        };
        if finished {
            self.stage += 1
        }
        Ok(None)
    }
}
pub(super) fn expand(raw: &str, name: &str, user: &str, original: &str) -> String {
    // One pass prevents replacements inside substituted user-controlled names.
    let mut out = String::new();
    let mut rest = raw;
    while let Some(i) = rest.find("{{") {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let mut found = false;
        for (token, value) in [
            ("{{narrator.name}}", name),
            ("{{player.name}}", user),
            ("{{defaults}}", original),
        ] {
            if let Some(tail) = rest.strip_prefix(token) {
                out.push_str(value);
                rest = tail;
                found = true;
                break;
            }
        }
        if !found {
            out.push_str("{{");
            rest = &rest[2..]
        }
    }
    out.push_str(rest);
    out
}

struct Lifecycle {
    id: Uuid,
    title: String,
    source: Option<Uuid>,
    request: Value,
    stage: u8,
    rpc: Rpc,
    opening: Option<OpeningWork>,
}
impl Lifecycle {
    fn advance(&mut self) -> R<Option<Value>> {
        let w = roles()?;
        match self.stage {
            0 => {
                let mut members = vec![w.player_id];
                // Forks inherit the source membership, including an absent narrator.
                if self.source.is_none()
                    && self
                        .request
                        .get("includeNarrator")
                        .map(decode::<bool>)
                        .transpose()?
                        .unwrap_or(true)
                {
                    members.push(w.narrator_id);
                }
                if self.source.is_none()
                    && let Some(extra) = self.request.get("members")
                {
                    let additional: Vec<Uuid> = decode(extra)?;
                    if additional.len() > 510 {
                        return Err("context-too-large");
                    }
                    members.extend(
                        additional
                            .into_iter()
                            .filter(|id| *id != w.narrator_id && *id != w.player_id),
                    );
                }
                if self
                    .rpc
                    .advance(
                        "rintawa.scenes",
                        2,
                        "rintawa/scenes/v2",
                        json!({
                            "method":"begin-ensure-context", "itemId":self.id, "title":self.title,
                            "description":"", "members":members, "copyFrom":self.source
                        }),
                    )?
                    .is_some()
                {
                    self.stage = 1;
                }
                Ok(None)
            }
            1 => {
                let payload = if self.source.is_some() {
                    {
                        let mut r = self.request.clone();
                        r["method"] = json!("begin-ensure-fork");
                        r
                    }
                } else {
                    json!({"method":"begin-ensure-create","conversationId":self.id,"title":self.title})
                };
                if self
                    .rpc
                    .advance("rintawa.chat", 1, "rintawa/chat/v1", payload)?
                    .is_some()
                {
                    self.stage = 2
                }
                Ok(None)
            }
            _ if self.source.is_none() && self.request["includeNarrator"] != false => {
                if self.opening.is_none() {
                    self.opening = Some(OpeningWork::new(self.id, None, "0".into(), None)?);
                }
                self.opening.as_mut().unwrap().advance()
            }
            _ => Ok(Some(
                json!({"status":"committed","conversationId":self.id,"itemIds":[self.id]}),
            )),
        }
    }
}
enum Work {
    Analyze(Box<card::Analyze>),
    Write {
        command: Write,
        ticket: Option<u64>,
    },
    Freeze(Box<Freeze>),
    SaveDraft {
        base: Setup,
        asset: Asset,
        document: Document,
        ticket: Option<u64>,
    },
    Store(ImportDoc),
    Finalize(Box<Finalize>),
    Lifecycle(Lifecycle),
    Opening(OpeningWork),
    Import {
        rpc: Rpc,
        resource: Value,
    },
}
struct Pending {
    item_ids: Vec<Uuid>,
    work: Work,
    deadline: u64,
}
impl Drop for Pending {
    fn drop(&mut self) {
        let ticket = match &mut self.work {
            Work::Write { ticket, .. } | Work::SaveDraft { ticket, .. } => ticket.take(),
            Work::Freeze(work) => work.ticket.take(),
            Work::Finalize(work) => work.ticket.take(),
            _ => None,
        };
        if let Some(ticket) = ticket {
            let _ = world_data::close(ticket);
        }
    }
}
struct Terminal {
    value: Value,
    expires: u64,
}
#[derive(Default)]
struct State {
    task: Option<u64>,
    declaration: Option<u64>,
    workflow: Option<u64>,
    replies: replies::Replies,
    operations: Operations<Pending, Terminal>,
    context: context::Service,
    personas: PersonaPublisher,
    directory: personas::Directory,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
impl State {
    fn begin(&mut self, p: &runtime_context::Principal, work: Work) -> R<Value> {
        let now = host::monotonic_millis().map_err(|_| "unavailable")?;
        if !self.operations.pending_ids().is_empty() {
            return Err("operation-in-progress");
        }
        let token = random()?;
        let item_ids = match &work {
            Work::Finalize(f) => f
                .setup
                .reserved_ids
                .as_ref()
                .map(|r| vec![r.context])
                .unwrap_or_default(),
            Work::Lifecycle(l) => vec![l.id],
            Work::Opening(o) => vec![o.conversation_id],
            _ => vec![],
        };
        self.operations
            .admit(
                token.clone(),
                caller(p),
                Pending {
                    item_ids: item_ids.clone(),
                    deadline: now
                        + if matches!(work, Work::Analyze(_)) {
                            330000
                        } else {
                            120000
                        },
                    work,
                },
            )
            .map_err(|_| "limit-exceeded")?;
        Ok(json!({"status":"pending","operation":token,"itemIds":item_ids}))
    }
    fn dispatch(&mut self, p: &runtime_context::Principal, bytes: &[u8]) -> R<Value> {
        let v: Value = rintawa_execution_contracts::decode(bytes)?;
        let method = v["method"].as_str().ok_or("invalid-request")?;
        match method {
            "describe" => {
                let ctx = runtime_context::current().map_err(|_| "unavailable")?;
                Ok(
                    json!({"contract":"rintawa.roleplay.workflow@2","instanceId":ctx.principal.instance_id,"componentId":"ui"}),
                )
            }
            "get-setup" => {
                let mut state = json!(setup()?);
                state.as_object_mut().unwrap().remove("assets");
                Ok(
                    json!({"setup":state,"world":load(ROOT,WORLD,false)?.map(world_view).transpose()?}),
                )
            }
            "list-player-personas" => {
                let context = runtime_context::current().map_err(|_| "unavailable")?;
                if p.instance_id != context.principal.instance_id || p.component_id != "ui" {
                    return Err("access-denied");
                }
                let after: Option<Uuid> = decode(&v["after"])?;
                Ok(json!(self.directory.page(
                    current_world()?,
                    after,
                    persona_worlds,
                    read_persona
                )?))
            }
            "get-roles" => {
                let w = roles()?;
                let p: Profile = decode(
                    &load(&w.narrator_id.to_string(), PROFILE, false)?.ok_or("missing-narrator")?,
                )?;
                Ok(
                    json!({"narration":narration(false)?,"narratorId":w.narrator_id,"playerId":w.player_id,"revision":w.revision,"promptName":p.prompt_name}),
                )
            }
            "get-narrator" => {
                let w = roles()?;
                Ok(
                    json!({"id":w.narrator_id,"profile":load(&w.narrator_id.to_string(),PROFILE,false)?.ok_or("missing-narrator")?,"world":world_view(json!(w))?}),
                )
            }
            "status" => {
                let op = v["operation"].as_str().ok_or("invalid-operation")?;
                if let Some(result) = self
                    .operations
                    .status(op, &caller(p))
                    .map_err(|_| "invalid-operation")?
                {
                    return Ok(result.value.clone());
                }
                // Only expose progress after checking the operation's caller.
                match self.operations.work_mut(op).map(|w| &w.work) {
                    Some(Work::Analyze(a)) => {
                        Ok(json!({"status":"pending","analysisProgress":a.progress()}))
                    }
                    _ => Ok(json!({"status":"pending"})),
                }
            }
            "release" => {
                self.operations
                    .release(
                        v["operation"].as_str().ok_or("invalid-operation")?,
                        &caller(p),
                    )
                    .map_err(|_| "invalid-operation")?;
                Ok(json!({}))
            }
            _ => {
                if !admission::permits("rintawa.narrator", p, method) {
                    return Err("access-denied");
                }
                if !self.operations.pending_ids().is_empty() {
                    return Err("operation-in-progress");
                }
                if self.operations.len() + self.context.len() >= 16 {
                    return Err("limit-exceeded");
                }
                match method {
                    "begin-store-document" => {
                        self.begin(p, Work::Store(ImportDoc::new(decode(&v["resource"])?)?))
                    }
                    "begin-analyze-card" => {
                        let s = setup()?;
                        if s.phase != "draft" {
                            return Err("setup-closed");
                        }
                        if v["expectedRevision"].as_str() != Some(&s.revision) {
                            return Err("stale-context");
                        }
                        let asset = s.draft_ref.ok_or("invalid-draft")?;
                        let comment = match v.get("comment") {
                            Some(Value::String(text)) if text.chars().count() <= 1024 => {
                                text.trim().to_owned()
                            }
                            None => String::new(),
                            _ => return Err("invalid-request"),
                        };
                        self.begin(
                            p,
                            Work::Analyze(Box::new(card::Analyze::new(asset, comment))),
                        )
                    }
                    "begin-import" => {
                        if setup()?.phase != "draft" {
                            return Err("setup-closed");
                        }
                        self.begin(
                            p,
                            Work::Import {
                                rpc: Rpc {
                                    target: Some(Caller {
                                        instance_id: v["provider"]["instanceId"]
                                            .as_str()
                                            .ok_or("invalid-provider")?
                                            .into(),
                                        component_id: v["provider"]["componentId"]
                                            .as_str()
                                            .ok_or("invalid-provider")?
                                            .into(),
                                        activation: v["provider"]["activation"]
                                            .as_str()
                                            .ok_or("invalid-provider")?
                                            .parse()
                                            .map_err(|_| "invalid-provider")?,
                                    }),
                                    query: None,
                                    operation: None,
                                    peer: None,
                                    terminal: None,
                                },
                                resource: v["resource"].clone(),
                            },
                        )
                    }
                    "begin-save-draft" => {
                        let base = setup()?;
                        if base.phase != "draft" {
                            return Err("setup-closed");
                        }
                        if v["expectedRevision"].as_str() != Some(&base.revision) {
                            return Err("stale-context");
                        }
                        let asset: Asset = decode(&v["draft"])?;
                        asset.validate("application/json", 4 * 1024 * 1024)?;
                        self.begin(
                            p,
                            Work::SaveDraft {
                                base,
                                asset,
                                document: Document::default(),
                                ticket: None,
                            },
                        )
                    }
                    "begin-finalize" => {
                        let s = setup()?;
                        if s.phase == "ready" {
                            return Err("setup-closed");
                        }
                        if s.phase == "draft" {
                            if v["expectedRevision"].as_str() != Some(&s.revision) {
                                return Err("stale-context");
                            }
                            return self.begin(
                                p,
                                Work::Freeze(Box::new(Freeze {
                                    owners: Default::default(),
                                    base: s,
                                    document: Document::default(),
                                    ticket: None,
                                    draft: None,
                                    opening_checked: false,
                                    lore_index: 0,
                                    rpc: Rpc::default(),
                                })),
                            );
                        }
                        self.begin(
                            p,
                            Work::Finalize(Box::new(Finalize {
                                entities: Default::default(),
                                setup: s,
                                draft: None,
                                read: Document::default(),
                                opening: None,
                                stage: 0,
                                rpc: Rpc::default(),
                                ticket: None,
                                profile: None,
                                openings_asset: None,
                                openings_upload: None,
                            })),
                        )
                    }
                    "begin-select-opening" => {
                        let conversation_id = decode(&v["conversationId"])?;
                        let opening_id = v["openingId"]
                            .as_str()
                            .filter(|s| !s.is_empty() && s.len() <= 128)
                            .ok_or("invalid-opening")?
                            .to_owned();
                        let revision = v["expectedConversationRevision"]
                            .as_str()
                            .ok_or("invalid-request")?
                            .to_owned();
                        model::revision(&revision)?;
                        let head: Uuid = decode(&v["expectedLastEntryId"])?;
                        self.begin(
                            p,
                            Work::Opening(OpeningWork::new(
                                conversation_id,
                                Some(opening_id),
                                revision,
                                Some(head),
                            )?),
                        )
                    }
                    "begin-create" | "begin-fork" => {
                        let _ = roles()?;
                        let id = if v["conversationId"].is_null() {
                            ids(1)?[0]
                        } else {
                            decode(&v["conversationId"])?
                        };
                        let title = v["title"].as_str().ok_or("invalid-title")?.to_string();
                        if title.trim().is_empty() || title.len() > 256 {
                            return Err("invalid-title");
                        }
                        let source = if method == "begin-fork" {
                            Some(decode(&v["sourceConversationId"])?)
                        } else {
                            None
                        };
                        let mut request = v.clone();
                        request["conversationId"] = json!(id);
                        self.begin(
                            p,
                            Work::Lifecycle(Lifecycle {
                                id,
                                title,
                                source,
                                request,
                                stage: 0,
                                rpc: Rpc::default(),
                                opening: None,
                            }),
                        )
                    }
                    "begin-configure" => {
                        let w = roles()?;
                        let profile: Profile = decode(&v["profile"])?;
                        let command = Write::Configure {
                            narrator_id: w.narrator_id,
                            expected_revision: v["expectedRevision"]
                                .as_str()
                                .ok_or("invalid-request")?
                                .into(),
                            profile,
                            expected_world_revision: v["expectedWorldRevision"]
                                .as_str()
                                .ok_or("invalid-request")?
                                .into(),
                            narration: decode(&v["narration"])?,
                            scenario: decode(&v["scenario"])?,
                        };
                        self.begin(
                            p,
                            Work::Write {
                                command,
                                ticket: None,
                            },
                        )
                    }
                    _ => Err("unsupported-method"),
                }
            }
        }
    }
}
impl exports::rintawa::engine::guest::Guest for Narrator {
    fn register() {
        admission::register("rintawa.narrator");
        for (id, version) in [("rintawa.narrator", 1), ("rintawa.roleplay.workflow", 2)] {
            registration::define_contract(id, version, registration::ResolutionPolicy::Single)
                .expect("contract");
            registration::provide_contract(id, version, &[]).expect("provider")
        }
        for (key, schema) in model::schemas() {
            world_registration::register_world_schema(
                key.strip_suffix("@1").unwrap(),
                1,
                world_registration::SchemaKind::Property,
                world_registration::SchemaOwnership::Exclusive,
                &schema.to_string(),
            )
            .expect("property")
        }
        world_registration::register_world_schema(
            "rintawa.narrator.write",
            1,
            world_registration::SchemaKind::Command,
            world_registration::SchemaOwnership::Exclusive,
            &model::write_schema().to_string(),
        )
        .expect("command");
    }
    fn start() {
        if runtime_context::current().is_ok_and(|context| context.world_id.is_none()) {
            return;
        }
        STATE.with_borrow_mut(|s| {
            *s = State {
                task: runtime_tasks::spawn_transport_pump(10).ok(),
                ..State::default()
            }
        })
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default())
    }
}
impl exports::rintawa::engine::task_handler::Guest for Narrator {
    fn on_task(task: u64) {
        let Ok(ctx) = runtime_context::current() else {
            return;
        };
        if ctx.world_id.is_none() || !selected("rintawa.narrator", 1, &ctx.principal) {
            return;
        }
        STATE.with_borrow_mut(|s|{if s.task!=Some(task){return}
// A transient unavailable clock is not a deadline. Leave all work and
        // terminal receipts intact, and reconsider on the next periodic tick.
        let Ok(now)=host::monotonic_millis() else{return};queries::flush();s.operations.retain_terminal(|t|t.expires>now);
        for token in s.operations.pending_ids(){let w=s.operations.work_mut(&token).unwrap();let result=if now>=w.deadline{Err("outcome-unknown")}else{match &mut w.work{Work::Analyze(a)=>a.advance(),Work::Write{command,ticket}=>write_tick(command,ticket),Work::Freeze(f)=>f.advance(),Work::SaveDraft{base,asset,document,ticket}=>save_draft_tick(base,asset,document,ticket),Work::Store(d)=>d.advance(),Work::Finalize(f)=>f.advance(),Work::Lifecycle(l)=>l.advance(),Work::Opening(o)=>o.advance(),Work::Import{rpc,resource}=>{if setup().is_ok_and(|s|s.phase=="draft"){rpc.advance("rintawa.world-setup.source",1,"rintawa/world-setup/sources/v1",json!({"method":"begin-decode","resource":resource}))}else{Err("setup-closed")}}}};
            let mut terminal=match result{Ok(None)=>continue,Ok(Some(v))=>v,Err(e)=>json!({"status":if e=="outcome-unknown"{"unknown"}else{"failed"},"reason":e,"itemIds":w.item_ids})};
            if terminal["reason"] == "access-denied"
                && let Work::Finalize(f) = &w.work
                && f.stage == 4
                && let Some(action) = f.draft.as_ref().and_then(|d| f.entities.denied_action(d))
            {
                host::log(host::LogLevel::Warn, &format!("Narrator setup access denied: {action}"));
                terminal["deniedAction"] = action;
            }
            let _=s.operations.finish(&token,Terminal{value:terminal,expires:now+120000});}
        s.context.tick(now,s.operations.len());
        s.personas.tick(now);
        for point in [POINT,WORKFLOW]{let declaration=if point==POINT{&mut s.declaration}else{&mut s.workflow};let Some(d)=*declaration else{*declaration=transport::declare_polled(point).ok();continue};for _ in 0..4{if !s.replies.flush(){break}
let Ok(Some(q))=transport::next_query(d)else{break};let result=s.dispatch(&q.caller,&q.payload);if !s.replies.send(q.handle,Some(&response(result))){break}}}
    })
    }
}
impl exports::rintawa::engine::world_system::Guest for Narrator {
    fn evaluate(
        raw: String,
    ) -> std::result::Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| {
            let v = parse(raw)?;
            if let Some(tx) = admission::evaluate("rintawa.narrator", &v)? {
                return Ok(tx);
            }
            if v["schema"] != WRITE {
                return Err("invalid-command");
            }
            let root = Uuid::parse_str(ROOT).unwrap();
            let old: Setup = decode(&load(ROOT, SETUP, true)?.ok_or("unsupported-model")?)?;
            match decode::<Write>(&v["payload"])? {
                Write::Setup {
                    expected_revision,
                    setup: new,
                } => {
                    if old.revision != expected_revision {
                        return Err("stale-context");
                    }
                    model::setup_changes(&old, &new)
                }
                Write::EnsureNative {
                    narrator_id,
                    profile,
                    world,
                    narration,
                } => {
                    if old.phase != "finalizing"
                        || old.reserved_ids.as_ref().is_none_or(|r| {
                            r.narrator != narrator_id
                                || r.player != world.player_id
                                || r.context != world.initial_context_id
                        })
                    {
                        return Err("conflicting-initialization");
                    };
                    profile.validate()?;
                    world.validate()?;
                    let p = serde_json::to_value(profile).map_err(|_| "invalid-profile")?;
                    let w = serde_json::to_value(world).map_err(|_| "invalid-profile")?;
                    let mode = json!(narration);
                    for (id, key, value) in [
                        (narrator_id.to_string(), PROFILE, &p),
                        (ROOT.into(), WORLD, &w),
                        (ROOT.into(), MODE, &mode),
                    ] {
                        if load(&id, key, true)?.is_some_and(|old| old != *value) {
                            return Err("conflicting-initialization");
                        }
                    }
                    Ok(
                        json!({"changes":[model::set(narrator_id,PROFILE,p),model::set(root,WORLD,w),model::set(root,MODE,mode)]}),
                    )
                }
                Write::Configure {
                    narrator_id,
                    expected_revision,
                    mut profile,
                    expected_world_revision,
                    narration,
                    scenario,
                } => {
                    if old.phase != "ready" {
                        return Err("setup-incomplete");
                    }
                    let mut w: World =
                        decode(&load(ROOT, WORLD, true)?.ok_or("missing-narrator")?)?;
                    let current: Profile = decode(
                        &load(&narrator_id.to_string(), PROFILE, true)?
                            .ok_or("missing-narrator")?,
                    )?;
                    if w.narrator_id != narrator_id
                        || current.revision != expected_revision
                        || w.revision != expected_world_revision
                    {
                        return Err("stale-context");
                    };
                    profile.revision = (revision(&expected_revision)? + 1).to_string();
                    w.revision = (revision(&w.revision)? + 1).to_string();
                    w.scenario = scenario;
                    profile.validate()?;
                    w.validate()?;
                    if profile.source != current.source
                        || profile.openings_ref != current.openings_ref
                    {
                        return Err("setup-closed");
                    }
                    let mut changes = vec![
                        model::set(narrator_id, PROFILE, profile),
                        model::set(root, WORLD, w),
                    ];
                    if let Some(mode) = narration {
                        changes.push(model::set(root, MODE, mode));
                    }
                    Ok(json!({"changes":changes}))
                }
            }
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| exports::rintawa::engine::world_system::Error::Rejected(e.into()))
    }
}
rintawa_guest_sdk::domain::export!(Narrator with_types_in rintawa_guest_sdk::domain);
