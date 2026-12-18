//! One active snapshot, a staged refresh and at most one user-initiated RTW.
use super::{
    artifact_store, asset_store,
    download::{Document, Download, Request},
    preferences, runtime_context, runtime_policy, social,
};
use crate::{
    feed,
    hub::{self, Blob, Index, Items, Result, github},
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

struct Refresh {
    doc: Document,
    index: Option<Index>,
    page: usize,
    items: Items,
}

impl Refresh {
    fn advance(&mut self) -> Result<Option<u64>> {
        let Some(bytes) = self.doc.poll()? else {
            return Ok(None);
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
            self.index = Some(Index::parse(&bytes, &feed::public_key(hub::KEY)?, floor)?);
        }
        let index = self.index.as_ref().ok_or("invalid")?;
        if let Some(page) = index.pages.get(self.page) {
            self.doc = Document::get(github::object(&page.file))?;
            return Ok(None);
        }
        if self.items.len() != index.count {
            return Err("invalid");
        }
        preferences::set(SEQUENCE, &index.sequence.to_string()).map_err(|_| "unavailable")?;
        Ok(Some(index.sequence))
    }
}

#[derive(Default)]
pub struct Hub {
    items: Items,
    sequence: u64,
    refresh: Option<Refresh>,
    error: Option<&'static str>,
    transfer: Option<(String, Download)>,
    outcome: Option<Value>,
    previews: BTreeMap<String, Value>,
    queue: VecDeque<Blob>,
    media: Vec<(Blob, Media)>,
    counts: Option<(u32, Document)>,
    downloads: BTreeMap<String, u64>,
}

impl Hub {
    pub fn idle(&self) -> bool {
        self.transfer.is_none()
    }
    pub fn check(&mut self) -> Result<()> {
        if !self.idle() || self.refresh.is_some() {
            return Err("busy");
        }
        self.error = None;
        self.outcome = None;
        match Document::get(github::INDEX.into()) {
            Ok(doc) => {
                self.refresh = Some(Refresh {
                    doc,
                    index: None,
                    page: 0,
                    items: Items::new(),
                })
            }
            Err(e) => self.error = Some(e),
        }
        Ok(())
    }
    pub fn status(&self) -> Value {
        json!({"sequence":self.sequence.to_string(),"checking":self.refresh.is_some(),"counting":self.counts.is_some(),
            "error":self.error,"outcome":self.outcome,
            "transfer":self.transfer.as_ref().map(|(id,d)|json!({"id":id,"received":d.received}))})
    }
    pub fn page(&self, sequence: &str, after: Option<String>) -> Result<Value> {
        if self.sequence.to_string() != sequence || self.sequence == 0 {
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
    pub fn download(&mut self, id: String, digest: String) -> Result<()> {
        if !self.idle() || self.refresh.is_some() {
            return Err("busy");
        }
        let row = self
            .items
            .get(&id)
            .filter(|r| r.file.digest == digest)
            .ok_or("stale-release")?;
        if row.platform != "any"
            && row.platform
                != runtime_context::build_info()
                    .map_err(|_| "unavailable")?
                    .platform
        {
            return Err("platform");
        }
        let transfer = Download::start(github::object(&row.file.file), row.file.bytes, &digest)?;
        self.transfer = Some((id, transfer));
        self.outcome = None;
        Ok(())
    }
    fn accept(&self, id: &str, digest: &str) -> Result<()> {
        let row = self.items.get(id).ok_or("identity")?;
        if let Some(subject) = &row.subject {
            let info = runtime_policy::inspect_artifact(digest).map_err(|_| "invalid")?;
            if &info.subject != subject || info.version != row.card.version {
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
        known.insert(digest.into(), id.into());
        preferences::set(RECEIPTS, &json!(known).to_string()).map_err(|_| "unavailable")
    }

    pub fn preview(&mut self, id: &str, digest: &str) -> Result<Value> {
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
        if let Some(reference) = self.previews.get(digest) {
            return Ok(reference.clone());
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
        if let Some(refresh) = &mut self.refresh {
            match refresh.advance() {
                Ok(None) => {}
                Ok(Some(sequence)) => {
                    self.sequence = sequence;
                    self.items = std::mem::take(&mut refresh.items);
                    self.refresh = None;
                    self.queue.clear();
                    self.media.clear();
                    self.previews.clear();
                    self.downloads.clear();
                    self.counts = Document::get(github::counts(1)).ok().map(|d| (1, d));
                }
                Err(code) => {
                    self.error = Some(code);
                    self.refresh = None;
                }
            }
        }
        if let Some((id, transfer)) = &mut self.transfer {
            let result = transfer.poll();
            if !matches!(result, Ok(None)) {
                let id = id.clone();
                let digest = &self.items[&id].file.digest;
                let result = result.and_then(|hash| self.accept(&id, &hash.ok_or("download")?));
                if result.is_ok() {
                    social.changed()
                }
                self.outcome = Some(json!({"id":id,"digest":digest,"error":result.err()}));
                self.transfer = None;
            }
        }
        // Leave capacity for the package, release checks and application update.
        if self.media.len() < 3
            && let Some(p) = self.queue.pop_front()
        {
            match Media::new(&p) {
                Ok(job) => self.media.push((p, job)),
                Err(_) => {
                    self.previews.insert(p.digest, Value::Null);
                }
            }
        }
        self.media.retain_mut(|(p, job)| match job.poll(p) {
            Ok(None) => true,
            result => {
                self.previews.insert(
                    p.digest.clone(),
                    result.ok().flatten().unwrap_or(Value::Null),
                );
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
            rows.insert(
                id.clone(),
                json!({"downloads":self.downloads.get(&item.file.digest),
                "likes":social.reactions.likes(&id),"liked":enabled && social.likes.contains(&id)}),
            );
        }
        Ok(json!({"rows":rows,"enabled":enabled}))
    }
}

struct Media {
    request: Request,
    handle: u64,
    hash: Sha256,
    range: String,
}
impl Drop for Media {
    fn drop(&mut self) {
        let _ = asset_store::cancel_upload(self.handle);
    }
}
impl Media {
    fn new(p: &Blob) -> Result<Self> {
        let request = Request::get(github::object(&p.file), Some((0, p.bytes)))?;
        let media = match p.file.rsplit_once('.').map(|(_, ext)| ext) {
            Some("png") => "image/png",
            Some("webp") => "image/webp",
            Some("mp4") => "video/mp4",
            Some("webm") => "video/webm",
            _ => return Err("invalid"),
        };
        let handle = asset_store::begin_upload(media, p.bytes).map_err(|_| "permission")?;
        Ok(Self {
            request,
            handle,
            hash: Sha256::new(),
            range: format!("bytes 0-{}/{}", p.bytes - 1, p.bytes),
        })
    }
    fn poll(&mut self, p: &Blob) -> Result<Option<Value>> {
        if !self.request.pump(Some(&self.range), |bytes| {
            asset_store::append_upload(self.handle, bytes).map_err(|_| "download")?;
            self.hash.update(bytes);
            Ok(())
        })? {
            return Ok(None);
        }
        if format!("sha256:{:x}", self.hash.finalize_reset()) != p.digest {
            return Err("signature");
        }
        let asset = asset_store::finish_upload(self.handle).map_err(|_| "download")?;
        Ok(Some(
            json!({"digest":asset.digest,"size":asset.size.to_string(),"mediaType":asset.media_type}),
        ))
    }
}
