//! One active snapshot, a staged refresh and at most one user-initiated RTW.
use super::{
    artifact_store,
    download::{Document, Download, Request},
    preferences, runtime_context, runtime_policy, social,
};
use crate::{
    feed,
    hub::{self, Blob, Index, Items, Result, Selection, github},
    kit::{Kit, SOURCE, Template},
    nostr,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};

const SEQUENCE: &str = "hub-sequence";
pub const RECEIPTS: &str = "hub-receipts";

pub fn receipts() -> Result<nostr::Receipts> {
    match preferences::get(RECEIPTS).map_err(|_| "unavailable")? {
        None => Ok(Default::default()),
        Some(value) => nostr::receipts(&value).ok_or("invalid"),
    }
}

fn active_builds() -> Result<BTreeMap<String, Vec<String>>> {
    let mut active = BTreeMap::<String, Vec<String>>::new();
    for a in super::scoped_composition::list_activations("host").map_err(|_| "unavailable")? {
        if a.enabled {
            active.entry(a.subject).or_default().push(a.digest);
        }
    }
    Ok(active)
}

// The optional channel index never authorizes a new Hub listing. Both signatures
// and all active General dependencies must agree before we offer another file.
type Sources = BTreeMap<String, (String, Template)>;
struct Channel {
    platform: String,
    channel: String,
    index: Document,
}
impl Channel {
    fn start() -> Option<Self> {
        let platform = runtime_context::build_info().ok()?.platform;
        let channel = super::updates::selected_channel();
        let index = Document::get(format!("{SOURCE}{channel}/{platform}.json")).ok()?;
        Some(Self {
            platform,
            channel,
            index,
        })
    }
    fn resolve(&mut self, items: &mut Items) -> Result<Option<Sources>> {
        let Some(data) = self.index.poll()? else {
            return Ok(None);
        };
        let kit = Kit::parse(&data, &self.platform, &self.channel)?;
        let active = active_builds()?;
        let mut sources = BTreeMap::new();
        for (id, t) in kit.templates {
            let Some(row) = items.get_mut(&id) else {
                continue;
            };
            if row.content != "rintawa.world-template@1"
                || row.file.digest == t.digest
                || !t.matches(&active)
            {
                continue;
            }
            row.file = Blob {
                file: format!("{}.rtw", &t.digest[7..]),
                digest: t.digest.clone(),
                bytes: t.bytes,
            };
            row.card.version = format!("{} · {}", self.channel, &kit.commit[..8]);
            row.history.retain(|v| v.file.digest != row.file.digest);
            sources.insert(id, (self.channel.clone(), t));
        }
        Ok(Some(sources))
    }
}

struct Refresh {
    requested: Option<Selection>,
    channel: Option<Channel>,
    sources: Sources,
    doc: Document,
    index: Option<Index>,
    page: usize,
    items: Items,
}

impl Refresh {
    fn advance(&mut self, active: Option<&Index>) -> Result<bool> {
        if let Some(index) = &self.index
            && self.page == index.pages.len()
        {
            if let Some(channel) = &mut self.channel {
                match channel.resolve(&mut self.items) {
                    Ok(None) => return Ok(false),
                    Ok(Some(sources)) => self.sources = sources,
                    Err(_) => {} // An unavailable optional feed must not suppress the signed Hub.
                }
            }
            preferences::set(SEQUENCE, &index.sequence.to_string()).map_err(|_| "unavailable")?;
            return Ok(true);
        }
        let Some(bytes) = self.doc.poll()? else {
            return Ok(false);
        };
        if let Some(index) = &self.index {
            hub::append(&mut self.items, &index.pages[self.page], &bytes)?;
            self.page += 1;
        } else {
            let floor = preferences::get(SEQUENCE)
                .map_err(|_| "unavailable")?
                .map(|value| value.parse().map_err(|_| "invalid"))
                .transpose()?
                .unwrap_or(1);
            let index = Index::parse(&bytes, &feed::public_key(hub::KEY)?, floor)?;
            if active.is_some_and(|old| old.sequence >= index.sequence && old != &index) {
                return Err("stale-release");
            }
            // Check the latest signed root on every download. Reuse pages only
            // when their descriptors and all other index fields still match.
            if self.requested.is_some() && active == Some(&index) {
                return Ok(true);
            }
            self.channel = Channel::start();
            self.index = Some(index);
        }
        let index = self.index.as_ref().ok_or("invalid")?;
        if let Some(page) = index.pages.get(self.page) {
            self.doc = Document::get(github::object(&page.file))?;
            return Ok(false);
        }
        if self.items.len() != index.count {
            return Err("invalid");
        }
        Ok(false)
    }
}

#[derive(Default)]
pub struct Hub {
    sources: Sources,
    items: Items,
    index: Option<Index>,
    refresh: Option<Refresh>,
    error: Option<&'static str>,
    transfer: Option<(Selection, Download)>,
    outcome: Option<Value>,
    previews: BTreeMap<String, Option<Body>>,
    ready: VecDeque<String>,
    queue: VecDeque<Blob>,
    media: Vec<(Blob, Media)>,
    counts: Option<(u32, Document)>,
    downloads: BTreeMap<String, u64>,
}

impl Hub {
    pub fn idle(&self) -> bool {
        self.transfer.is_none() && self.refresh.is_none()
    }
    pub fn check(&mut self, requested: Option<Selection>) -> Result<()> {
        if !self.idle() {
            return Err("busy");
        }
        if let Some(selection) = &requested {
            selection.resolve(&self.items)?;
        }
        self.error = None;
        self.outcome = None;
        match Document::get(github::INDEX.into()) {
            Ok(doc) => {
                self.refresh = Some(Refresh {
                    requested,
                    doc,
                    index: None,
                    channel: None,
                    sources: BTreeMap::new(),
                    page: 0,
                    items: Items::new(),
                })
            }
            Err(e) => self.error = Some(e),
        }
        Ok(())
    }
    fn sequence(&self) -> u64 {
        self.index.as_ref().map_or(0, |index| index.sequence)
    }
    pub fn status(&self) -> Value {
        json!({"sequence":self.sequence().to_string(),"checking":self.refresh.is_some(),"counting":self.counts.is_some(),
            "error":self.error,"outcome":self.outcome,
            "transfer":self.transfer.as_ref().map(|(s,d)|json!({"id":s.id,"digest":s.digest,"received":d.received}))})
    }
    pub fn page(&self, sequence: &str, after: Option<String>) -> Result<Value> {
        if self.sequence().to_string() != sequence || self.index.is_none() {
            return Err("stale-release");
        }
        let mut rows = vec![];
        let mut size = 0;
        let mut next = None;
        let mut last = None;
        for (id, row) in self.items.range((
            std::ops::Bound::Excluded(after.unwrap_or_default()),
            std::ops::Bound::Unbounded,
        )) {
            let mut data = json!(row);
            data["downloads"] = json!(self.downloads.get(&row.file.digest));
            size += data.to_string().len() + 1;
            if size > 54 * 1024 {
                next = last;
                break;
            }
            last = Some(id);
            rows.push(data);
        }
        let platform = runtime_context::build_info()
            .map_err(|_| "unavailable")?
            .platform;
        Ok(json!({"rows":rows,"next":next,"platform":platform}))
    }
    fn download(&mut self, selection: Selection) -> Result<()> {
        let (row, file, _) = selection.resolve(&self.items)?;
        if row.platform != "any"
            && row.platform
                != runtime_context::build_info()
                    .map_err(|_| "unavailable")?
                    .platform
        {
            return Err("platform");
        }
        let url = if !selection.historical
            && let Some((channel, template)) = self.sources.get(&selection.id)
        {
            if *channel != super::updates::selected_channel()
                || !template.matches(&active_builds()?)
            {
                return Err("stale-release");
            }
            format!("{SOURCE}{channel}/{}", file.file)
        } else {
            github::object(&file.file)
        };
        let transfer = Download::start(url, file.bytes, &file.digest)?;
        self.transfer = Some((selection, transfer));
        self.outcome = None;
        Ok(())
    }
    fn accept(&self, selection: &Selection) -> Result<()> {
        let (row, file, version) = selection.resolve(&self.items)?;
        let digest = &file.digest;
        if let Some(subject) = &row.subject {
            let info = runtime_policy::inspect_artifact(digest).map_err(|_| "invalid")?;
            if &info.subject != subject || info.version != version {
                return Err("identity");
            }
        } else {
            let data = artifact_store::read_rtw_file(digest, "rtw.toml", 64 * 1024)
                .map_err(|_| "invalid")?;
            let manifest: toml::Value =
                toml::from_str(std::str::from_utf8(&data).map_err(|_| "invalid")?)
                    .map_err(|_| "invalid")?;
            if manifest.get("content").and_then(|s| s.as_str()) != Some(&row.content) {
                return Err("identity");
            }
        }
        let mut known = receipts()?;
        known.insert(digest.clone(), selection.id.clone());
        preferences::set(RECEIPTS, &json!(known).to_string()).map_err(|_| "unavailable")
    }

    pub fn preview(&mut self, id: &str, digest: &str, offset: usize) -> Result<Value> {
        let p = self
            .items
            .get(id)
            .and_then(|r| {
                r.previews
                    .iter()
                    .chain(r.avatar.iter().map(|a| &a.image))
                    .find(|p| p.digest == digest)
            })
            .ok_or("invalid")?;
        if let Some(preview) = self.previews.get(digest) {
            let Some((media, data)) = preview else {
                return Ok(Value::Null);
            };
            if offset >= data.len() {
                return Err("invalid");
            }
            let end = data.len().min(offset + 42 * 1024);
            let bytes = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                &data[offset..end],
            );
            return Ok(json!({"bytes":bytes,"size":data.len(),"mediaType":media}));
        }
        if self.queue.len() < 32
            && !self.queue.iter().any(|q| q.digest == digest)
            && !self.media.iter().any(|(p, _)| p.digest == digest)
        {
            self.queue.push_back(p.clone());
        }
        Ok(json!({"pending":true}))
    }

    pub fn tick(&mut self, social: &mut social::Social) {
        if let Some(mut refresh) = self.refresh.take() {
            match refresh.advance(self.index.as_ref()) {
                Ok(false) => self.refresh = Some(refresh),
                Ok(true) => {
                    if let Some(index) = refresh.index {
                        // Publish the newer catalog even when it revoked the
                        // selection. Never retry a change of identity or role.
                        if refresh
                            .requested
                            .as_ref()
                            .is_some_and(|request| !request.unchanged(&self.items, &refresh.items))
                        {
                            refresh.requested = None;
                            self.error = Some("stale-release");
                        }
                        self.index = Some(index);
                        self.sources = refresh.sources;
                        self.items = refresh.items;
                        self.queue.clear();
                        self.media.clear();
                        self.previews.clear();
                        self.ready.clear();
                        self.downloads.clear();
                        self.counts = Document::get(github::counts(1)).ok().map(|d| (1, d));
                    }
                    if let Some(selection) = refresh.requested {
                        self.error = self.download(selection).err();
                    }
                }
                Err(code) => self.error = Some(code),
            }
        }
        if let Some((selection, mut transfer)) = self.transfer.take() {
            match transfer.poll() {
                Ok(None) => self.transfer = Some((selection, transfer)),
                result => {
                    let result = result.and_then(|hash| {
                        if hash.as_ref() != Some(&selection.digest) {
                            return Err("download");
                        }
                        self.accept(&selection)
                    });
                    if result.is_ok() {
                        social.changed()
                    }
                    self.outcome = Some(json!({"id":selection.id,"digest":selection.digest,
                        "historical":selection.historical,"error":result.err()}));
                }
            }
        }
        // Leave capacity for the package, release checks and application update.
        if self.media.len() < 3
            && let Some(p) = self.queue.pop_front()
        {
            match Media::new(&p) {
                Ok(job) => self.media.push((p, job)),
                Err(_) => {
                    self.previews.insert(p.digest, None);
                }
            }
        }
        self.media.retain_mut(|(p, job)| match job.poll(p) {
            Ok(None) => true,
            result => {
                // Keep only a bounded hand-off window. The Web UI owns persistence.
                if result.is_ok() {
                    self.ready.push_back(p.digest.clone());
                    if self.ready.len() > 6
                        && let Some(old) = self.ready.pop_front()
                    {
                        self.previews.remove(&old);
                    }
                }
                self.previews
                    .insert(p.digest.clone(), result.ok().flatten());
                false
            }
        });
        if self.counts.is_some() && self.count_page().is_err() {
            self.counts = None;
        }
    }

    // GitHub counts requests (including ranges), not unique users.
    fn count_page(&mut self) -> Result<()> {
        #[derive(Deserialize)]
        struct Asset {
            name: String,
            download_count: u64,
        }
        let (page, request) = self.counts.as_mut().ok_or("invalid")?;
        let Some(data) = request.poll()? else {
            return Ok(());
        };
        let list: Vec<Asset> = serde_json::from_slice(&data).map_err(|_| "invalid")?;
        let more = list.len() == 30 && *page < 20;
        for asset in list {
            if let Some(hash) = asset.name.strip_suffix(".rtw").filter(|s| feed::hex(s, 64)) {
                self.downloads
                    .insert(format!("sha256:{hash}"), asset.download_count);
            }
        }
        self.counts = if more {
            Some((*page + 1, Document::get(github::counts(*page + 1))?))
        } else {
            None
        };
        Ok(())
    }
    pub fn contains(&self, id: &str) -> bool {
        self.items.contains_key(id)
    }

    pub fn metrics(&self, ids: Vec<String>, social: &mut social::Social) -> Result<Value> {
        if ids.len() > 48 {
            return Err("invalid");
        }
        let enabled = social::enabled();
        if enabled {
            social.reactions.request()
        }
        let mut rows = BTreeMap::new();
        for id in ids {
            let item = self.items.get(&id).ok_or("stale-release")?;
            let liked = enabled && social.likes.contains(&id);
            rows.insert(
                id.clone(),
                json!({"downloads":self.downloads.get(&item.file.digest),
                "likes":social.reactions.likes(&id, liked),"liked":liked}),
            );
        }
        Ok(json!({"rows":rows,"enabled":enabled}))
    }
}

type Body = (&'static str, Vec<u8>);
struct Media {
    request: Request,
    media: &'static str,
    bytes: Vec<u8>,
    hash: Sha256,
    range: String,
}
impl Media {
    fn new(p: &Blob) -> Result<Self> {
        let request = Request::get(github::object(&p.file), Some((0, p.bytes)))?;
        let media = match p.file.rsplit_once('.').map(|(_, ext)| ext) {
            Some("png") => "image/png",
            Some("webp") => "image/webp",
            Some("gif") => "image/gif",
            Some("jpeg") => "image/jpeg",
            Some("mp4") => "video/mp4",
            Some("webm") => "video/webm",
            _ => return Err("invalid"),
        };
        Ok(Self {
            request,
            media,
            bytes: Vec::with_capacity(p.bytes as usize),
            hash: Sha256::new(),
            range: format!("bytes 0-{}/{}", p.bytes - 1, p.bytes),
        })
    }
    fn poll(&mut self, p: &Blob) -> Result<Option<Body>> {
        if !self.request.pump(Some(&self.range), |bytes| {
            if self.bytes.len() + bytes.len() > p.bytes as usize {
                return Err("download");
            }
            self.bytes.extend_from_slice(bytes);
            self.hash.update(bytes);
            Ok(())
        })? {
            return Ok(None);
        }
        if format!("sha256:{:x}", self.hash.finalize_reset()) != p.digest {
            return Err("signature");
        }
        Ok(Some((self.media, std::mem::take(&mut self.bytes))))
    }
}
