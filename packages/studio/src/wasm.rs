//! Host-only project queue. The panel can close without interrupting a build.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::cell::RefCell;
wit_bindgen::generate!({path:"../../wit",world:"task-runtime-plugin", with: {"rintawa:engine/host@0.0.2": rintawa_guest_sdk::host, "rintawa:engine/runtime-context@0.0.2": rintawa_guest_sdk::runtime_context, "rintawa:engine/transport@0.0.2": rintawa_guest_sdk::transport, "rintawa:engine/world-registration@0.0.2": rintawa_guest_sdk::world_registration}, generate_all});
use rintawa::engine::{
    composition, preferences, registration, runtime_policy, runtime_tasks, scoped_composition,
    scoped_runtime_policy, world_sessions,
};
use rintawa_guest_sdk::{host, runtime_context, transport};
const ACTION: &str = "rtw.project";
const KEY: &str = "projects";
type Reply = Result<Value, String>;
fn error(e: impl std::fmt::Debug) -> String {
    format!("{e:?}")
}
#[derive(Default, Clone, Serialize, Deserialize)]
struct Project {
    path: String,
    scopes: Vec<String>,
    subject: Option<String>,
    startup: bool,
    watch: bool,
    targets: Vec<Target>,
    #[serde(default)]
    builds: Vec<String>,
    #[serde(skip)]
    work: Work,
}
#[derive(Default, Clone, Serialize)]
struct Work {
    stamp: Option<String>,
    queued: bool,
    building: bool,
    due: Option<u64>,
    digest: Option<String>,
    name: Option<String>,
    version: Option<String>,
    error: Option<String>,
    issues: std::collections::BTreeMap<String, String>,
    #[serde(skip)]
    next_target: Option<usize>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Target {
    scope: String,
    instance: String,
    digest: String,
    slot: Option<String>,
}
enum Job {
    Scan(Vec<String>),
    Build(String),
    Tool,
}
#[derive(Default)]
struct State {
    declaration: Option<u64>,
    projects: Vec<Project>,
    pending: Option<(u64, Job)>,
    next_scan: u64,
    scan_offset: usize,
    queued_tool: Option<Value>,
    tool: Option<Value>,
    loaded: bool,
    // A batch stages artifacts only. The shell reviews installed instances together.
    batch: Option<u64>,
    revision: u64,
}
thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
struct Studio;
impl exports::rintawa::engine::guest::Guest for Studio {
    fn register() {
        registration::define_contract(
            "rintawa.development",
            1,
            registration::ResolutionPolicy::Single,
        )
        .expect("development contract");
        registration::provide_contract("rintawa.development", 1, &[])
            .expect("development provider");
    }
    fn start() {
        let _ = runtime_tasks::spawn_transport_pump(120);
    }
    fn stop() {
        STATE.with_borrow_mut(|s| *s = State::default());
    }
}
impl exports::rintawa::engine::task_handler::Guest for Studio {
    fn on_task(_: u64) {
        let (Ok(ctx), Ok(now)) = (runtime_context::current(), host::monotonic_millis()) else {
            return;
        };
        if ctx.world_id.is_some()
            || !runtime_context::selected_providers("rintawa.development", 1).is_ok_and(|owners| {
                owners.len() == 1
                    && owners[0].instance_id == ctx.principal.instance_id
                    && owners[0].component_id == ctx.principal.component_id
            })
        {
            return;
        }
        STATE.with_borrow_mut(|s| {
            if !s.loaded {
                let Ok(raw) = preferences::get(KEY) else {
                    return;
                };
                let Ok(projects) = serde_json::from_str(&raw.unwrap_or_else(|| "[]".into())) else {
                    return;
                };
                s.projects = projects;
                for p in &mut s.projects {
                    p.work.queued = p.startup
                }
                s.loaded = true;
            }
            if s.declaration.is_none() {
                s.declaration = transport::declare_polled("rintawa/development/v1").ok()
            }
            let Some(d) = s.declaration else { return };
            for _ in 0..4 {
                let Ok(Some(q)) = transport::next_query(d) else {
                    break;
                };
                let request = serde_json::from_slice::<Value>(&q.payload).map_err(error);
                let result = if q.caller.instance_id == ctx.principal.instance_id
                    && q.caller.component_id == "ui"
                {
                    request.and_then(|v| s.request(v, &ctx.principal.instance_id))
                } else if request.is_ok_and(|v| v["method"]=="local-builds")
                    && runtime_context::selected_providers("rintawa.packages",1)
                        .is_ok_and(|providers| matches!(providers.as_slice(), [p] if p.instance_id==q.caller.instance_id))
                {
                    let mut builds=std::collections::BTreeMap::new();
                    for p in &s.projects {
                        if let Some(subject)=&p.subject {
                            for digest in p.builds.iter().chain(p.targets.iter().map(|t| &t.digest)) {
                                builds.insert(digest,subject);
                            }
                        }
                    }
                    Ok(json!(builds))
                } else {
                    Err("permission-denied".into())
                };
                let response = match result {
                    Ok(v) => json!({"ok":true,"value":v}),
                    Err(e) => json!({"ok":false,"error":{"code":e}}),
                };
                let mut bytes = response.to_string();
                if bytes.len() > 60000 {
                    bytes = r#"{"ok":false,"error":{"code":"message-too-large"}}"#.into()
                }
                let _ = transport::reply_query(q.handle, Some(bytes.as_bytes()));
            }
            s.tick(now, &ctx.principal.instance_id);
        })
    }
}
export!(Studio);

fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str, String> {
    v[k].as_str().ok_or_else(|| "invalid-request".into())
}
fn save(projects: &[Project]) -> Result<(), String> {
    preferences::set(KEY, &serde_json::to_string(projects).map_err(error)?).map_err(error)
}
fn scopes(v: &Value) -> Result<Vec<String>, String> {
    let ids: Vec<String> = serde_json::from_value(v["scopes"].clone()).map_err(error)?;
    if ids.iter().enumerate().any(|(i, id)| {
        ids[..i].contains(id) || !(id == "host" || id.starts_with("world:") && id.len() <= 128)
    }) {
        return Err("invalid-scope".into());
    }
    Ok(ids)
}
impl State {
    fn begin(&mut self, job: Job, v: Value) -> Result<(), String> {
        if self.pending.is_some() {
            return Err("busy".into());
        }
        if !runtime_policy::native_action_available(ACTION) {
            return Err("native-action-unbound".into());
        }
        let ticket = runtime_policy::begin_native_action(ACTION, &v.to_string()).map_err(error)?;
        self.pending = Some((ticket, job));
        Ok(())
    }
    fn building(&self) -> bool {
        self.projects
            .iter()
            .any(|p| p.work.building || p.work.queued || p.work.due.is_some())
    }
    fn batch_items(&self, scope: &str) -> Reply {
        let list = scoped_composition::list_activations(scope).map_err(error)?;
        let grants = scoped_runtime_policy::list_components(scope).map_err(error)?;
        let mut items = Vec::new();
        for a in list {
            let mut candidates = self
                .projects
                .iter()
                .filter(|p| p.subject.as_ref() == Some(&a.subject) && p.work.error.is_none());
            let Some(p) = candidates.next() else { continue };
            let digest = p.work.digest.as_deref().ok_or("build-first")?;
            if candidates.any(|other| other.work.digest != p.work.digest) {
                return Err("ambiguous-project".into());
            }
            if a.digest == digest {
                continue;
            }
            let info = runtime_policy::inspect_artifact(digest).map_err(error)?;
            let review = review_item(scope, a.slot.as_deref(), digest, &info, Some(&a), &grants);
            items.push(review.0);
        }
        Ok(json!(items))
    }
    fn request(&mut self, v: Value, owner: &str) -> Reply {
        let method = field(&v, "method")?;
        match method {
            "status" => {
                let selected = v["path"]
                    .as_str()
                    .filter(|path| self.projects.iter().any(|p| p.path == *path))
                    .or_else(|| self.projects.first().map(|p| p.path.as_str()));
                let rows = self
                    .projects
                    .iter()
                    .map(|p| {
                        let mut row = json!({"config":p,"work":p.work});
                        row["config"].as_object_mut().unwrap().remove("builds");
                        // Keep long compiler logs out of the sidebar response.
                        if selected != Some(p.path.as_str()) && p.work.error.is_some() {
                            row["work"]["error"] = json!("build-error");
                        }
                        row
                    })
                    .collect::<Vec<_>>();
                return Ok(
                    json!({"projects":rows,"available":runtime_policy::native_action_available(ACTION),"instance":owner,
                    "batch":self.batch,"busy":self.batch.is_some() && self.building() || self.queued_tool.is_some() || matches!(self.pending,Some((_,Job::Tool|Job::Build(_)))),"tool":self.tool,
                    "restart":composition::baseline_status().ok().flatten().map(|c|c.message)}),
                );
            }
            "build-all" => {
                if self.projects.is_empty()
                    || self.building()
                    || self.queued_tool.is_some()
                    || matches!(self.pending, Some((_, Job::Tool)))
                {
                    return Err("busy".into());
                }
                if !runtime_policy::native_action_available(ACTION) {
                    return Err("native-action-unbound".into());
                }
                self.revision += 1;
                self.batch = Some(self.revision);
                for p in &mut self.projects {
                    p.work = Work {
                        queued: true,
                        ..Default::default()
                    };
                }
                return Ok(json!(self.revision));
            }
            "batch-items" => {
                if self.batch.is_none() || self.batch != v["batch"].as_u64() || self.building() {
                    return Err("stale-build".into());
                }
                return self.batch_items(field(&v, "scope")?);
            }
            "worlds" => {
                return Ok(json!(
                    world_sessions::list_worlds()
                        .map_err(error)?
                        .iter()
                        .map(|w| json!({"scope":format!("world:{}",w.world_id),"title":w.title}))
                        .collect::<Vec<_>>()
                ));
            }
            "discover" | "card" | "save" | "publish" => {
                if method == "save" || method == "publish" {
                    let p = self.get(field(&v, "project")?)?;
                    if p.work.digest.as_deref() != Some(field(&v, "digest")?)
                        || p.work.error.is_some()
                    {
                        return Err("stale-build".into());
                    }
                }
                let mut input = v;
                input.as_object_mut().unwrap().remove("project");
                if matches!(self.pending, Some((_, Job::Scan(_)))) && self.queued_tool.is_none() {
                    self.queued_tool = Some(input);
                } else {
                    self.begin(Job::Tool, input)?;
                }
                self.tool = None;
                return Ok(Value::Null);
            }
            _ => {}
        }
        if self.batch.is_some() && self.building() {
            return Err("busy".into());
        }
        let path = field(&v, "path")?;
        if method == "connect" {
            if path.len() > 768
                || self.projects.iter().any(|p| p.path == path)
                || !self
                    .tool
                    .as_ref()
                    .and_then(|r| r["projects"].as_array())
                    .is_some_and(|list| list.iter().any(|p| p["path"] == path))
            {
                return Err("invalid-project".into());
            }
            let mut projects = self.projects.clone();
            self.batch = None;
            projects.push(Project {
                path: path.into(),
                scopes: scopes(&v)?,
                startup: true,
                work: Work {
                    queued: true,
                    ..Default::default()
                },
                ..Default::default()
            });
            save(&projects)?;
            self.projects = projects;
            return Ok(Value::Null);
        }
        let mut projects = self.projects.clone();
        let p = projects
            .iter_mut()
            .find(|p| p.path == path)
            .ok_or("not-found")?;
        if p.work.building {
            return Err("busy".into());
        }
        match method {
            "remove" => {
                self.batch = None;
                projects.retain(|p| p.path != path)
            }
            "configure" => {
                p.startup = v["startup"] == true;
                p.watch = v["watch"] == true;
                if !p.watch {
                    p.work.due = None;
                    p.work.stamp = None
                }
                p.scopes = scopes(&v)?;
                p.targets
                    .retain(|t| p.scopes.contains(&t.scope) && v["unlink"] != t.instance);
                p.work
                    .issues
                    .retain(|id, _| p.targets.iter().any(|t| &t.instance == id));
            }
            "build" => {
                if !runtime_policy::native_action_available(ACTION) {
                    return Err("native-action-unbound".into());
                }
                self.batch = None;
                self.get(path)?.work.queued = true;
                return Ok(Value::Null);
            }
            "review" => {
                return Ok(p
                    .review(field(&v, "scope")?, v["slot"].as_str(), owner)?
                    .dialog);
            }
            "follow" => {
                let digest = field(&v, "digest")?;
                if p.work.digest.as_deref() != Some(digest) {
                    return Err("stale-build".into());
                }
                let slot = v["slot"].as_str();
                let scope = field(&v, "scope")?;
                if !p.scopes.iter().any(|s| s == scope) {
                    return Err("selection-changed".into());
                }
                let a = scoped_composition::list_activations(scope)
                    .map_err(error)?
                    .into_iter()
                    .find(|a| {
                        a.slot.as_deref() == slot
                            && a.digest == digest
                            && a.enabled
                            && a.instance_id != owner
                    })
                    .ok_or("selection-changed")?;
                p.targets.retain(|t| t.scope != scope || t.slot != a.slot);
                p.work.issues.remove(&a.instance_id);
                p.targets.push(Target {
                    scope: scope.into(),
                    instance: a.instance_id,
                    digest: a.digest,
                    slot: a.slot,
                });
            }
            _ => return Err("invalid-request".into()),
        }
        save(&projects)?;
        self.projects = projects;
        Ok(Value::Null)
    }
    fn get(&mut self, path: &str) -> Result<&mut Project, String> {
        self.projects
            .iter_mut()
            .find(|p| p.path == path)
            .ok_or_else(|| "not-found".into())
    }
    fn tick(&mut self, now: u64, owner: &str) {
        if let Some((ticket, _)) = self.pending {
            let result = match runtime_policy::poll_native_action(ticket) {
                Ok(None) => return,
                Ok(Some(raw)) => serde_json::from_str(&raw)
                    .unwrap_or_else(|_| json!({"error":"invalid response"})),
                Err(e) => {
                    let reason = if runtime_policy::native_action_available(ACTION) {
                        match e {
                            runtime_policy::Error::Rejected => "native-action-failed".to_owned(),
                            other => error(other),
                        }
                    } else {
                        "native-action-unbound".to_owned()
                    };
                    json!({"error":reason})
                }
            };
            match self.pending.take().unwrap().1 {
                Job::Tool => self.tool = Some(result),
                Job::Scan(paths) => {
                    for (i, path) in paths.iter().enumerate() {
                        if let Ok(p) = self.get(path)
                            && p.watch
                        {
                            let Some(next) = result["stamps"][i].as_str() else {
                                p.work.error = Some("project-unavailable".into());
                                p.work.stamp = None;
                                p.work.due = None;
                                continue;
                            };
                            if let Some(old) = p.work.stamp.replace(next.into())
                                && old != next
                            {
                                p.work.due = Some(now + 750);
                                self.batch = None;
                            }
                        }
                    }
                }
                Job::Build(path) => {
                    let follow = self.batch.is_none();
                    let Ok(p) = self.get(&path) else { return };
                    p.work.building = false;
                    if result["stale"] == true {
                        p.work.due = Some(now + 750);
                        return;
                    }
                    let previous = p.builds.last().cloned();
                    if let Err(e) = p.finish(&result, follow) {
                        p.work.error = Some(e)
                    } else if previous.as_ref() != p.builds.last()
                        && let Err(e) = save(&self.projects)
                    {
                        self.get(&path).unwrap().work.error = Some(e)
                    }
                }
            }
        }
        // Bound each cooperative callback to one instance. A blocked World cannot stall the rest.
        if let Some(index) = self
            .projects
            .iter()
            .position(|p| p.work.next_target.is_some())
        {
            let p = &mut self.projects[index];
            let i = p.work.next_target.take().unwrap();
            let target = &p.targets[i];
            let mut changed = false;
            match p.apply(target, owner) {
                Ok(Some(digest)) => {
                    p.targets[i].digest = digest;
                    changed = true;
                }
                Ok(None) => {}
                Err(e) => {
                    p.work.issues.insert(target.instance.clone(), e);
                }
            }
            p.work.building = i + 1 < p.targets.len();
            p.work.next_target = p.work.building.then_some(i + 1);
            if changed && let Err(e) = save(&self.projects) {
                self.projects[index].work.error = Some(e)
            }
            return;
        }
        if !runtime_policy::native_action_available(ACTION) {
            return;
        }
        if let Some(input) = self.queued_tool.take() {
            if let Err(e) = self.begin(Job::Tool, input) {
                self.tool = Some(json!({"error":e}));
            }
            return;
        }
        if let Some(p) = self
            .projects
            .iter_mut()
            .find(|p| p.work.queued || p.work.due.is_some_and(|t| t <= now))
        {
            let path = p.path.clone();
            p.work = Work {
                building: true,
                stamp: p.work.stamp.take(),
                ..Default::default()
            };
            if let Err(e) = self.begin(
                Job::Build(path.clone()),
                json!({"method":"build","path":path}),
            ) {
                let p = self.get(&path).unwrap();
                p.work.building = false;
                p.work.error = Some(e);
            }
        } else if now >= self.next_scan {
            // Each CLI scan accepts up to sixteen paths. Finish the batch before waiting.
            const BATCH: usize = 16;
            let mut watched = self
                .projects
                .iter()
                .filter(|p| p.watch)
                .skip(self.scan_offset);
            let paths: Vec<_> = watched
                .by_ref()
                .take(BATCH)
                .map(|p| p.path.clone())
                .collect();
            let more = watched.next().is_some();
            let next = self.scan_offset + BATCH;
            self.scan_offset = 0;
            self.next_scan = now + 1000;
            if !paths.is_empty() {
                let request = json!({"method":"scan","paths":paths});
                if self.begin(Job::Scan(paths), request).is_ok() && more {
                    self.scan_offset = next;
                    self.next_scan = now;
                }
            }
        }
    }
}
struct Review {
    dialog: Value,
    previous: Option<scoped_composition::Activation>,
    needs_consent: bool,
}
impl Project {
    fn review(&self, scope: &str, slot: Option<&str>, owner: &str) -> Result<Review, String> {
        if !self.scopes.iter().any(|s| s == scope) {
            return Err("selection-changed".into());
        }
        if scope != "host"
            && !world_sessions::list_worlds()
                .map_err(error)?
                .iter()
                .any(|w| {
                    Some(w.world_id.as_str()) == scope.strip_prefix("world:")
                        && !w.active
                        && w.pending_active.is_none()
                })
        {
            return Err("stop-world".into());
        }
        let digest = self.work.digest.as_deref().ok_or("build-first")?;
        let info = runtime_policy::inspect_artifact(digest).map_err(error)?;
        let list = scoped_composition::list_activations(scope).map_err(error)?;
        let candidates = list
            .into_iter()
            .filter(|a| a.subject == info.subject)
            .collect::<Vec<_>>();
        if candidates.iter().any(|a| a.instance_id == owner) {
            return Err("self-update".into());
        }
        let slots = candidates
            .iter()
            .map(|a| a.slot.clone())
            .collect::<Vec<_>>();
        let previous = candidates.into_iter().find(|a| a.slot.as_deref() == slot);
        let grants = scoped_runtime_policy::list_components(scope).map_err(error)?;
        let (item, needs_consent) =
            review_item(scope, slot, digest, &info, previous.as_ref(), &grants);
        let dialog = json!({"slots":slots,"item":item});
        Ok(Review {
            dialog,
            previous,
            needs_consent,
        })
    }
    fn finish(&mut self, r: &Value, follow: bool) -> Result<(), String> {
        if let Some(err) = r["error"].as_str() {
            return Err(err.into());
        }
        let digest = field(r, "digest")?;
        let info = runtime_policy::inspect_artifact(digest).map_err(error)?;
        if self.subject.as_ref().is_some_and(|id| id != &info.subject) {
            return Err("identity-changed".into());
        }
        // Keep earlier local builds while they are still in the library. A build
        // can be in use in General even when the next one is only being tested.
        if self.builds.last().is_none_or(|last| last != digest) {
            self.builds
                .retain(|d| d != digest && runtime_policy::inspect_artifact(d).is_ok());
            self.builds.push(digest.into());
        }
        self.subject = Some(info.subject);
        self.work.digest = Some(digest.into());
        self.work.name = Some(info.name);
        self.work.version = Some(info.version);
        self.work.stamp = Some(field(r, "stamp")?.into());
        self.work.building = follow && !self.targets.is_empty();
        self.work.next_target = self.work.building.then_some(0);
        Ok(())
    }
    fn apply(&self, target: &Target, owner: &str) -> Result<Option<String>, String> {
        let review = self.review(&target.scope, target.slot.as_deref(), owner)?;
        if !review.previous.is_some_and(|a| {
            a.instance_id == target.instance && a.digest == target.digest && a.enabled
        }) {
            return Err("selection-changed".into());
        }
        let digest = self.work.digest.as_deref().ok_or("build-first")?;
        if digest == target.digest {
            return Ok(None);
        }
        if review.needs_consent {
            return Err("review-required".into());
        }
        let selected = scoped_composition::select_artifact(
            &target.scope,
            digest,
            target.slot.as_deref(),
            None,
        )
        .map_err(error)?;
        if selected.instance_id != target.instance {
            return Err("selection-changed".into());
        }
        Ok(Some(selected.digest))
    }
}

fn review_item(
    scope: &str,
    slot: Option<&str>,
    digest: &str,
    info: &runtime_policy::ArtifactPolicy,
    previous: Option<&scoped_composition::Activation>,
    grants: &[runtime_policy::ComponentPolicy],
) -> (Value, bool) {
    let mut needs_consent = false;

    let components = info
        .components
        .iter()
        .map(|c| {
            let granted = grants
                .iter()
                .find(|g| {
                    Some(&g.instance_id) == previous.as_ref().map(|a| &a.instance_id)
                        && g.component_id == c.component_id
                })
                .map(|g| g.granted.as_slice())
                .unwrap_or_default();
            needs_consent |= c
                .requested
                .iter()
                .any(|r| r == "native-action" || !granted.contains(r));
            json!({"componentId":c.component_id,"requested":c.requested,"granted":granted})
        })
        .collect::<Vec<_>>();
    let item = json!({
            "artifact":digest,"version":info.version,"subject":info.subject,"slot":slot,"components":components,"important":scope=="host" && previous.is_some(),
            "previous":previous.as_ref().map(|a|json!({"instanceId":a.instance_id,"artifact":a.digest,"enabled":a.enabled}))
    });
    (item, needs_consent)
}
