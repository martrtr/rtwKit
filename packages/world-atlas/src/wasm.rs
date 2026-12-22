use crate::model::{self, AUTHOR, Graph, LOCATION, Mutation, Result};
use crate::{lore, lore_batch};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa::engine::{asset_store, registration, runtime_tasks, user_resources};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_domain_operations::{Caller, Operations, Outcome};
use rintawa_execution_contracts::guest_admission as admission;
use rintawa_execution_contracts::guest_context as callable_context;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa_guest_sdk::{
    host, runtime_context, transport, world_data, world_registration, world_system_snapshot,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::cell::RefCell;
use uuid::Uuid;
#[path = "execution.rs"]
mod execution;
use rintawa_discovery_contracts as discovery;
const POINT: &str = "rintawa/world-atlas/v1";
const CONTRACT: &str = "rintawa.world-atlas";
const MAX: usize = 65536;
const PAGE: u32 = 8;
const LORE_PAGE: u32 = 32;
struct WorldAtlas;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Resource {
    id: String,
    size: String,
    media_type: String,
    name: Option<String>,
}
impl Resource {
    fn native(self) -> Result<user_resources::ResourceRef> {
        let size = self.size.parse::<u64>().map_err(|_| "invalid-resource")?;
        if size == 0
            || size > 65536
            || size.to_string() != self.size
            || self.media_type != "text/plain"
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
struct Work {
    ticket: u64,
    ids: Vec<String>,
}
#[derive(Default)]
struct State {
    replies: replies::Replies,
    task: Option<u64>,
    catalog_declaration: Option<u64>,
    discovery_declaration: Option<u64>,
    declaration: Option<u64>,
    operations: Operations<Work>,
    context: callable_context::Service,
}
thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }
#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Read {
    Describe,
    Allocate {
        count: u32,
    },
    ListLocations {
        #[serde(default)]
        after: Option<Uuid>,
    },
    GetLocation {
        item_id: Uuid,
    },
    ListLore {
        #[serde(default)]
        after: Option<Uuid>,
    },
    GetLore {
        item_id: Uuid,
    },
    ValidateNativeLore {
        record: lore::Record,
    },
    SelectLore {
        text: String,
    },
    Status {
        operation: String,
    },
    Release {
        operation: String,
    },
    DiscardResource {
        resource: Resource,
    },
}
fn err(e: world_data::Error) -> &'static str {
    use world_data::Error::*;
    match e {
        AccessNotActive => "access-not-active",
        AccessDenied => "access-denied",
        InvalidRequest => "invalid-request",
        QueueFull => "queue-full",
        Unavailable => "unavailable",
        MessageTooLarge => "message-too-large",
    }
}
fn resource_error(e: user_resources::Error) -> &'static str {
    match e {
        user_resources::Error::Unavailable => "unavailable",
        user_resources::Error::PermissionDenied => "access-denied",
        user_resources::Error::MessageTooLarge => "message-too-large",
        _ => "invalid-resource",
    }
}
fn parse(s: String) -> Result<Value> {
    serde_json::from_str(&s).map_err(|_| "invalid-stored-data")
}
fn prop(row: String) -> Result<Value> {
    parse(row)?
        .get("data")
        .cloned()
        .ok_or("invalid-stored-data")
}
struct Snapshot;
struct Live;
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
}
fn lore_ids(mut read: impl FnMut(Option<String>) -> Result<Vec<String>>) -> Result<Vec<Uuid>> {
    let mut ids = Vec::new();
    let mut after = None;
    loop {
        let rows = read(after.map(|id: Uuid| id.to_string()))?;
        let end = rows.len() < LORE_PAGE as usize;
        for row in rows {
            let row = parse(row)?;
            let id: Uuid =
                serde_json::from_value(row["item"].clone()).map_err(|_| "invalid-stored-data")?;
            if after.is_some_and(|old| old >= id) {
                return Err("invalid-stored-data");
            }
            ids.push(id);
            after = Some(id);
            if ids.len() > lore::MAX_ENTRIES {
                return Ok(ids);
            }
        }
        if end {
            return Ok(ids);
        }
    }
}
impl lore::Graph for Live {
    fn item(&self, id: Uuid) -> Result<Option<Value>> {
        Graph::item(self, id)
    }
    fn property(&self, id: Uuid) -> Result<Option<Value>> {
        Graph::property(self, id, lore::KEY)
    }
    fn ids(&self) -> Result<Vec<Uuid>> {
        lore_ids(|after| {
            world_data::find_properties(lore::KEY, after.as_deref(), LORE_PAGE).map_err(err)
        })
    }
}
impl lore::Graph for Snapshot {
    fn item(&self, id: Uuid) -> Result<Option<Value>> {
        Graph::item(self, id)
    }
    fn property(&self, id: Uuid) -> Result<Option<Value>> {
        Graph::property(self, id, lore::KEY)
    }
    fn ids(&self) -> Result<Vec<Uuid>> {
        lore_ids(|after| {
            world_system_snapshot::find_properties(lore::KEY, after.as_deref(), LORE_PAGE)
                .map_err(|_| "snapshot-unavailable")
        })
    }
}
fn list(key: &str, after: Option<Uuid>) -> Result<Value> {
    let limit = if key == lore::KEY { LORE_PAGE } else { PAGE };
    let rows = world_data::find_properties(key, after.map(|id| id.to_string()).as_deref(), limit)
        .map_err(err)?;
    let mut items = Vec::new();
    let mut next = Value::Null;
    let count = rows.len();
    // Reserve the response envelope and cursor, then fit as many summaries as possible.
    let mut remaining = MAX - 128;
    for row in rows {
        let row = parse(row)?;
        let id = serde_json::from_value(row["item"].clone()).map_err(|_| "invalid-stored-data")?;
        let summary = if key == lore::KEY {
            lore::dto(&Live, id, true)?
        } else {
            model::dto(&Live, id, true)?
        };
        let size = serde_json::to_vec(&summary)
            .map_err(|_| "invalid-stored-data")?
            .len()
            + 1;
        if size > remaining {
            if items.is_empty() {
                return Err("message-too-large");
            }
            break;
        }
        remaining -= size;
        items.push(summary);
        next = json!(id);
    }
    if items.len() == count && count < limit as usize {
        next = Value::Null;
    }
    Ok(json!({"items":items,"next":next}))
}
fn response(r: Result<Value>) -> Vec<u8> {
    let v = match r {
        Ok(v) => json!({"ok":true,"value":v}),
        Err(code) => json!({"ok":false,"error":{"code":code}}),
    };
    match serde_json::to_vec(&v) {
        Ok(b) if b.len() <= MAX => b,
        _ => br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec(),
    }
}
impl exports::rintawa::engine::guest::Guest for WorldAtlas {
    fn register() {
        registration::define_contract(
            discovery::CONTRACT,
            1,
            registration::ResolutionPolicy::Multiple,
        )
        .expect("discovery contribution contract");
        registration::provide_contract(discovery::CONTRACT, 1, &[])
            .expect("Atlas discovery contributor");

        admission::register("rintawa.world-atlas");
        registration::define_contract(CONTRACT, 1, registration::ResolutionPolicy::Single)
            .expect("World Atlas contract");
        registration::provide_contract(CONTRACT, 1, &[]).expect("World Atlas provider");
        for (key, kind, schema) in [
            (
                lore::KEY,
                world_registration::SchemaKind::Property,
                lore::schema(),
            ),
            (
                lore::AUTHOR,
                world_registration::SchemaKind::Command,
                lore::author_schema(),
            ),
            (
                lore_batch::COMMAND,
                world_registration::SchemaKind::Command,
                lore_batch::schema(),
            ),
            (
                LOCATION,
                world_registration::SchemaKind::Property,
                model::record_schema(),
            ),
            (
                AUTHOR,
                world_registration::SchemaKind::Command,
                model::author_schema(),
            ),
        ] {
            let (schema_id, version) = key.rsplit_once('@').expect("versioned schema");
            world_registration::register_world_schema(
                schema_id,
                version.parse().expect("numeric schema version"),
                kind,
                world_registration::SchemaOwnership::Exclusive,
                &schema.to_string(),
            )
            .expect("World Atlas schema");
        }
    }
    fn start() {
        let task = runtime_tasks::spawn_transport_pump(10).expect("World Atlas background-task");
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
impl exports::rintawa::engine::world_system::Guest for WorldAtlas {
    fn evaluate(
        command: String,
    ) -> std::result::Result<String, exports::rintawa::engine::world_system::Error> {
        use exports::rintawa::engine::world_system::Error;
        let result = (|| -> Result<Value> {
            let envelope = rintawa_execution_contracts::decode::<Value>(command.as_bytes())?;
            if let Some(tx) = admission::evaluate("rintawa.world-atlas", &envelope)? {
                return Ok(tx);
            }
            if envelope["schema"] == lore_batch::COMMAND {
                let batch: lore_batch::Batch = serde_json::from_value(envelope["payload"].clone())
                    .map_err(|_| "invalid-command")?;
                return batch.changes(&Snapshot);
            }
            if envelope["schema"] == lore::AUTHOR {
                let m = serde_json::from_value(envelope["payload"].clone())
                    .map_err(|_| "invalid-command")?;
                return lore::changes(&Snapshot, m);
            }
            if envelope["schema"] != AUTHOR {
                return Err("invalid-command");
            }
            let m = serde_json::from_value(envelope["payload"].clone())
                .map_err(|_| "invalid-command")?;
            model::changes(&Snapshot, m)
        })();
        result
            .map(|v| v.to_string())
            .map_err(|e| Error::Rejected(e.into()))
    }
}
impl exports::rintawa::engine::task_handler::Guest for WorldAtlas {
    fn on_task(handle: u64) {
        let Ok(ctx) = runtime_context::current() else {
            return;
        };
        if ctx.world_id.is_none()
            || !runtime_context::selected_providers(CONTRACT, 1).is_ok_and(|ps| {
                ps.len() == 1
                    && ps[0].instance_id == ctx.principal.instance_id
                    && ps[0].component_id == ctx.principal.component_id
                    && ps[0].activation == ctx.principal.activation
            })
        {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if s.task != Some(handle) {
                return;
            }
            s.poll();
            s.context.tick(
                "rintawa.world-atlas",
                &["collect", "revalidate"],
                json!({"maxIndexedLore":lore::MAX_ENTRIES,"selection":"all matches within declared token/context budgets"}),
                execution::invoke,
            );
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
                    let r = scene_catalog(&ctx.principal, &q.payload).map(response);
                    if !s.replies.send(q.handle, r.as_deref()) {
                        break;
                    }
                }
            }
            if s.discovery_declaration.is_none(){s.discovery_declaration=transport::declare_polled(discovery::POINT).ok();}
            if let Some(d)=s.discovery_declaration{
                for _ in 0..2{
                    if !s.replies.flush(){break}
                    let Ok(Some(q))=transport::next_query(d)else{break};
                    let reply=response(s.discover(&ctx,&q.caller,&q.payload));
                    if !s.replies.send(q.handle,Some(&reply)){break}
                }
            }
            let declaration = match s.declaration {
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
                let Ok(Some(q)) = transport::next_query(declaration) else {
                    break;
                };
                let r = s.dispatch(&ctx, &q.caller, &q.payload);
                if !s.replies.send(q.handle, Some(&response(r))) {
                    break;
                }
            }
        });
    }
}
// Multi-record operations allocate no new IDs. The caller already owns the target list.
fn operation_ids(ids: &[String]) -> Vec<String> {
    if ids.len() == 1 {
        ids.to_vec()
    } else {
        Vec::new()
    }
}
impl State {
    fn begin_owner_mutation(
        &mut self,
        who: Caller,
        schema: &str,
        payload: String,
        ids: Vec<String>,
    ) -> Result<Value> {
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        // Reserve quota before submission; a rejected submit never leaves a work slot.
        self.operations
            .admit(
                token.clone(),
                who.clone(),
                Work {
                    ticket: 0,
                    ids: ids.clone(),
                },
            )
            .map_err(|_| "limit-exceeded")?;
        match world_data::submit(schema, &payload) {
            Ok(ticket) => self.operations.work_mut(&token).unwrap().ticket = ticket,
            Err(e) => {
                let _ = self.operations.release(&token, &who);
                let _ = self.operations.finish(
                    &token,
                    Outcome::Failed {
                        reason: err(e).into(),
                    },
                );
                return Err(err(e));
            }
        }
        Ok(json!({"status":"pending","operation":token,"itemIds":operation_ids(&ids)}))
    }
    fn discover(
        &mut self,
        ctx: &runtime_context::Context,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value> {
        use discovery::Request::*;
        let request: discovery::Request = rintawa_execution_contracts::decode(bytes)?;
        match request{
            Describe=>Ok(json!(discovery::Descriptor{kind:"rintawa.world-atlas.location".into(),label:"Location".into(),editor_label:"World Atlas".into(),guidance:"A named concrete place that the scene actually entered or occupies. Do not infer a move from a merely mentioned, imagined, past or hypothetical destination.".into(),attach_to_scene:true,setup:Some(discovery::Setup{guidance:"Specific named places in the setting.".into(),fields:Default::default()})})),
            ListKnown{after}=>{
                let v=list(LOCATION,after)?;
                let items=v["items"].as_array().ok_or("invalid-response")?.iter().map(|r|json!({"itemId":r["id"],"name":r["name"]})).collect::<Vec<_>>();
                Ok(json!({"items":items,"next":v["next"]}))
            }
            GetDiscovered{item_id}=>{
                let v=model::dto(&Live,item_id,false)?;Ok(json!({"itemId":item_id,"name":v["name"]}))
            }
            BeginEnsureDiscovered{item_id,name,description,fields}=>{
                if !fields.is_empty(){return Err("invalid-request")}
                if !admission::permits(CONTRACT,p,discovery::CREATE){return Err("access-denied")}
                if !discovery::valid_proposal(item_id,&name,&description){return Err("invalid-request")}
                let record=model::Record{revision:"1".into(),name,description,archived:false,background:None};
                if Graph::item(&Live,item_id)?.is_some(){
                    if model::record(&Live,item_id)?!=record{return Err("conflicting-initialization")}
                    return Ok(json!({"itemId":item_id,"name":record.name}))
                }
                let mutation=Mutation::BeginCreateLocation{item_id,record};
                let who=Caller{instance_id:p.instance_id.clone(),component_id:p.component_id.clone(),activation:p.activation};
                self.begin_owner_mutation(who,AUTHOR,serde_json::to_string(&mutation).map_err(|_|"invalid-request")?,vec![item_id.to_string()])
            }
            Status{..}|Release{..}=>self.dispatch(ctx,p,bytes),
        }
    }
    fn store_asset(&mut self, who: Caller, resource: Resource) -> Result<Value> {
        if self.operations.len() >= 16 {
            return Err("limit-exceeded");
        }
        let r = resource.native()?;
        let owned = user_resources::take_resource(&r).map_err(resource_error)?;
        let result = (|| {
            let bytes =
                user_resources::read_resource(&owned, owned.size).map_err(resource_error)?;
            if bytes.len() as u64 != owned.size || std::str::from_utf8(&bytes).is_err() {
                return Err("invalid-resource");
            }
            asset_store::import_asset(&bytes, "text/plain").map_err(|_| "asset-import-failed")?;
            Ok(())
        })();
        let release = user_resources::release_resource(&owned).map_err(resource_error);
        result?;
        release?;
        let token = URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_| "unavailable")?);
        self.operations
            .admit(
                token.clone(),
                who,
                Work {
                    ticket: 0,
                    ids: vec![],
                },
            )
            .map_err(|_| "limit-exceeded")?;
        self.operations
            .finish(&token, Outcome::Committed { item_ids: vec![] })
            .map_err(|_| "unavailable")?;
        Ok(json!({"status":"pending","operation":token,"itemIds":[]}))
    }
    fn poll(&mut self) {
        for token in self.operations.pending_ids() {
            let work = self.operations.work_mut(&token).unwrap();
            let outcome = match world_data::poll(work.ticket) {
                Ok(world_data::TicketStatus::Pending) => continue,
                Ok(world_data::TicketStatus::Committed) => {
                    for id in &work.ids {
                        let _ = transport::publish(
                            "rintawa/world-atlas/changed/v1",
                            json!({"v":1,"resource":id}).to_string().as_bytes(),
                        );
                    }
                    Outcome::Committed {
                        item_ids: operation_ids(&work.ids),
                    }
                }
                Ok(world_data::TicketStatus::Failed(reason)) => Outcome::Failed { reason },
                Err(_) => {
                    let _ = world_data::close(work.ticket);
                    Outcome::Unknown {
                        item_ids: operation_ids(&work.ids),
                    }
                }
            };
            let _ = self.operations.finish(&token, outcome);
        }
    }
    fn dispatch(
        &mut self,
        ctx: &runtime_context::Context,
        principal: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value> {
        if bytes.len() > MAX {
            return Err("message-too-large");
        }
        let v: Value = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        for key in ["itemId", "after"] {
            if let Some(Value::String(s)) = v.get(key)
                && !Uuid::parse_str(s).is_ok_and(|id| id.to_string() == *s)
            {
                return Err("invalid-request");
            }
        }
        let who = Caller {
            instance_id: principal.instance_id.clone(),
            component_id: principal.component_id.clone(),
            activation: principal.activation,
        };
        let method = v["method"].as_str().ok_or("invalid-request")?;
        let permission = if method == "begin-edit-lore" {
            "begin-update-lore"
        } else {
            method
        };
        let writer = admission::permits(CONTRACT, principal, permission);
        if v["method"] == "begin-store-asset" {
            if !writer {
                return Err("access-denied");
            }
            let resource: Resource =
                serde_json::from_value(v["resource"].clone()).map_err(|_| "invalid-request")?;
            return self.store_asset(who, resource);
        }
        if v["method"]
            .as_str()
            .is_some_and(|m| m.starts_with("begin-"))
        {
            if !writer {
                return Err("access-denied");
            }
            if matches!(method, "begin-edit-lore" | "begin-remove-lore") {
                let batch: lore_batch::Batch =
                    serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
                return self.begin_owner_mutation(
                    who,
                    lore_batch::COMMAND,
                    serde_json::to_string(&batch).map_err(|_| "invalid-request")?,
                    batch.ids()?,
                );
            }
            let (schema, payload, ids) = if matches!(
                v["method"].as_str(),
                Some("begin-ensure-native-lore" | "begin-create-lore" | "begin-update-lore")
            ) {
                let mutation: lore::Mutation =
                    serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
                (
                    lore::AUTHOR,
                    serde_json::to_string(&mutation).map_err(|_| "invalid-request")?,
                    vec![mutation.id().to_string()],
                )
            } else {
                let mutation: Mutation =
                    serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
                (
                    AUTHOR,
                    serde_json::to_string(&mutation).map_err(|_| "invalid-request")?,
                    mutation
                        .item_ids()
                        .into_iter()
                        .map(|id| id.to_string())
                        .collect(),
                )
            };
            return self.begin_owner_mutation(who, schema, payload, ids);
        }
        match serde_json::from_slice::<Read>(bytes).map_err(|_| "invalid-request")? {
            Read::Describe => Ok(
                json!({"contract":"rintawa.world-atlas@1","point":POINT,"worldId":ctx.world_id,"canRemoveLore":admission::permits(CONTRACT,principal,"begin-remove-lore"),"canAuthor":admission::permits("rintawa.world-atlas", principal, "allocate")}),
            ),
            Read::Allocate { count } => {
                if !writer {
                    return Err("access-denied");
                }
                if !(1..=3).contains(&count) {
                    return Err("invalid-request");
                }
                Ok(json!(world_data::new_item_ids(count).map_err(err)?))
            }
            Read::ListLocations { after } => list(LOCATION, after),
            Read::ListLore { after } => {
                if !writer {
                    return Err("access-denied");
                }
                list(lore::KEY, after)
            }
            Read::GetLore { item_id } => {
                if !writer {
                    return Err("access-denied");
                }
                lore::dto(&Live, item_id, false)
            }
            Read::ValidateNativeLore { record } => {
                if !writer {
                    return Err("access-denied");
                }
                if !record.valid() {
                    return Err("invalid-lore");
                }
                Ok(json!({"valid":true}))
            }
            Read::SelectLore { text } => {
                if !writer {
                    return Err("access-denied");
                }
                lore::select(&Live, &[text]).map(|s| lore::selection_dto(&s))
            }
            Read::GetLocation { item_id } => model::dto(&Live, item_id, false),
            Read::Status { operation } => match self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
            {
                Some(o) => serde_json::to_value(o).map_err(|_| "unavailable"),
                None => Ok(json!({"status":"pending"})),
            },
            Read::Release { operation } => {
                self.operations
                    .release(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                Ok(Value::Null)
            }
            Read::DiscardResource { resource } => {
                if !writer {
                    return Err("access-denied");
                }
                user_resources::release_resource(&resource.native()?).map_err(resource_error)?;
                Ok(Value::Null)
            }
        }
    }
}
rintawa_guest_sdk::domain::export!(WorldAtlas with_types_in rintawa_guest_sdk::domain);

const CATALOG_ID: &str = "locations";
const CATALOG_TITLE: &str = "Locations";
const CATALOG_ORDER: i32 = 20;
const CATALOG_KEY: &str = LOCATION;
const CATALOG_LABEL: &str = "name";
const CATALOG_DETAIL: &str = "description";
// Read-only integration: no dependency on Scenes or its storage.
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
) -> Option<std::result::Result<Value, &'static str>> {
    let result: std::result::Result<Option<Value>, &'static str> = (|| {
        if bytes.len() > 65536 {
            return Err("message-too-large");
        }
        let call: CatalogCall = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
        if serde_json::to_value(&call).map_err(|_| "invalid-request")?
            != serde_json::from_slice::<Value>(bytes).map_err(|_| "invalid-request")?
        {
            return Err("invalid-request");
        }
        let row = |id: Value, data: Value| -> Value {
            let short = |s: &str, n: usize| {
                s.char_indices()
                    .take_while(|(i, c)| i + c.len_utf8() <= n)
                    .map(|(_, c)| c)
                    .collect::<String>()
            };
            json!({"itemId":id,"label":short(data[CATALOG_LABEL].as_str().unwrap_or("Unnamed"),256),"detail":short(data[CATALOG_DETAIL].as_str().unwrap_or(""),512)})
        };
        match call {
            CatalogCall::Describe {} => Ok(Some(
                json!({"catalogs":[{"id":CATALOG_ID,"label":CATALOG_TITLE,"order":CATALOG_ORDER}]}),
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
                if catalog_id != CATALOG_ID || query.len() > 256 {
                    return Err("invalid-request");
                }
                let rows = world_data::find_properties(
                    CATALOG_KEY,
                    after.map(|id| id.to_string()).as_deref(),
                    8,
                )
                .map_err(|_| "unavailable")?;
                let count = rows.len();
                let mut items = vec![];
                let mut next = Value::Null;
                let query = query.to_lowercase();
                for raw in rows {
                    let r: Value = serde_json::from_str(&raw).map_err(|_| "invalid-stored-data")?;
                    next = r["item"].clone();
                    let dto = row(r["item"].clone(), r["data"].clone());
                    if dto["label"]
                        .as_str()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains(&query)
                    {
                        items.push(dto);
                    }
                }
                if count < 8 {
                    next = Value::Null;
                }
                Ok(Some(json!({"items":items,"next":next})))
            }
            CatalogCall::DescribeItems { item_ids } => {
                if item_ids.len() > 32
                    || item_ids
                        .iter()
                        .collect::<std::collections::BTreeSet<_>>()
                        .len()
                        != item_ids.len()
                {
                    return Err("invalid-request");
                }
                let mut items = vec![];
                for id in item_ids {
                    if let Some(raw) = world_data::load_property(&id.to_string(), CATALOG_KEY)
                        .map_err(|_| "unavailable")?
                    {
                        let v: Value =
                            serde_json::from_str(&raw).map_err(|_| "invalid-stored-data")?;
                        let mut dto = row(json!(id), v["data"].clone());
                        dto["detail"] = json!("");
                        items.push(dto);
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
