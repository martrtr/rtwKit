//! Bounded, caller-owned HTTP media loads using the existing host permission gate.
use crate::model::AssetRef;
use rintawa_domain_operations::Caller;
use rintawa_guest_sdk::{
    domain::rintawa::engine::{asset_store, http_request, preferences},
    host,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

const LIMIT: usize = 32 * 1024 * 1024;
const BUFFER_LIMIT: usize = 16 * 1024 * 1024;
const CACHE_KEY: &str = "rintawa.chat.remote-images.v1";
const CACHE_ENTRIES: usize = 128;

#[derive(Clone, Serialize, Deserialize)]
struct CachedMedia {
    url_hash: String,
    reference: AssetRef,
}
#[derive(Default)]
struct Cache {
    entries: Vec<CachedMedia>,
}
impl Cache {
    fn load() -> Self {
        let entries: Vec<CachedMedia> = preferences::get(CACHE_KEY)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        Self {
            entries: entries
                .into_iter()
                .rev()
                .take(CACHE_ENTRIES)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect(),
        }
    }
    fn get(&mut self, key: &str) -> Option<AssetRef> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.url_hash == key)?;
        let entry = self.entries.remove(index);
        let value = entry.reference.clone();
        self.entries.push(entry);
        Some(value)
    }
    fn insert(&mut self, key: String, reference: AssetRef) {
        self.entries.retain(|e| e.url_hash != key);
        self.entries.push(CachedMedia {
            url_hash: key,
            reference,
        });
        if self.entries.len() > CACHE_ENTRIES {
            self.entries.remove(0);
        }
        self.persist();
    }
    fn forget(&mut self, key: &str) {
        let before = self.entries.len();
        self.entries.retain(|entry| entry.url_hash != key);
        if self.entries.len() != before {
            self.persist();
        }
    }
    fn persist(&self) {
        if let Ok(raw) = serde_json::to_string(&self.entries) {
            let _ = preferences::set(CACHE_KEY, &raw);
        }
    }
}
fn url_hash(url: &str) -> String {
    format!("{:x}", Sha256::digest(url.as_bytes()))
}

fn supported_media(media: &str) -> bool {
    matches!(
        media,
        "image/png"
            | "image/jpeg"
            | "image/gif"
            | "image/webp"
            | "image/avif"
            | "video/mp4"
            | "video/webm"
    )
}
struct Pending {
    handle: u64,
    media: Option<String>,
    bytes: Vec<u8>,
    upload: Option<u64>,
    expected: Option<usize>,
    received: usize,
}
impl Pending {
    fn response(&mut self, head: http_request::ResponseHead) -> Result<(), &'static str> {
        if !(200..300).contains(&head.status) {
            return Err("media-unavailable");
        }
        let header = |name: &str| {
            head.headers
                .iter()
                .find(|h| h.name.eq_ignore_ascii_case(name))
                .map(|h| h.value.as_str())
        };
        let media = header("content-type")
            .map(|v| {
                v.split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase()
            })
            .filter(|v| supported_media(v))
            .ok_or("unsupported-media")?;
        let expected = header("content-length").and_then(|v| v.parse::<usize>().ok());
        if expected.is_some_and(|n| n == 0 || n > LIMIT) {
            return Err("media-too-large");
        }
        // Stream declared, unencoded responses directly to host-owned staging.
        if let Some(size) = expected.filter(|_| {
            header("content-encoding").is_none_or(|v| v.eq_ignore_ascii_case("identity"))
        }) {
            self.upload = Some(
                asset_store::begin_upload(&media, size as u64).map_err(|_| "media-unavailable")?,
            );
            self.expected = Some(size);
        }
        self.media = Some(media);
        Ok(())
    }
    fn append(&mut self, bytes: Vec<u8>) -> Result<(), &'static str> {
        if self.media.is_none() {
            return Err("media-unavailable");
        }
        let next = self.received.saturating_add(bytes.len());
        if next > self.expected.unwrap_or(BUFFER_LIMIT) {
            return Err("media-too-large");
        }
        if let Some(handle) = self.upload {
            asset_store::append_upload(handle, &bytes).map_err(|_| "media-unavailable")?;
        } else {
            self.bytes.extend(bytes);
        }
        self.received = next;
        Ok(())
    }
    fn finish(&mut self) -> Result<AssetRef, &'static str> {
        let media = self.media.as_ref().ok_or("media-unavailable")?;
        if self.received == 0 || self.expected.is_some_and(|n| n != self.received) {
            return Err("media-unavailable");
        }
        let result = if let Some(handle) = self.upload {
            let reference = asset_store::finish_upload(handle).map_err(|_| "media-unavailable")?;
            self.upload = None;
            reference
        } else {
            asset_store::import_asset(&self.bytes, media).map_err(|_| "media-unavailable")?
        };
        Ok(AssetRef {
            digest: result.digest,
            size: result.size.to_string(),
            media_type: result.media_type,
        })
    }
    fn advance(&mut self) -> Option<Result<AssetRef, &'static str>> {
        // Drain several ready chunks per scheduler turn without blocking.
        for _ in 0..8 {
            let result = match http_request::poll(self.handle, 16 * 1024) {
                Ok(http_request::Event::Pending) => return None,
                Ok(http_request::Event::Response(head)) => self.response(head),
                Ok(http_request::Event::Data(bytes)) => self.append(bytes),
                Ok(http_request::Event::Completed) => return Some(self.finish()),
                Ok(http_request::Event::Failed(http_request::Error::ResponseTooLarge)) => {
                    Err("media-too-large")
                }
                _ => Err("media-unavailable"),
            };
            if let Err(error) = result {
                return Some(Err(error));
            }
        }
        None
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        let _ = http_request::close(self.handle);
        if let Some(handle) = self.upload.take() {
            let _ = asset_store::cancel_upload(handle);
        }
    }
}
enum Status {
    Pending(Pending),
    Ready(AssetRef),
    Failed(&'static str),
}
struct Job {
    caller: Caller,
    url_hash: String,
    expires: u64,
    status: Status,
}

#[derive(Default)]
pub struct MediaLoads {
    jobs: BTreeMap<String, Job>,
    cache: Option<Cache>,
}
impl MediaLoads {
    /// The local Chat UI can resolve warm media directly to its existing CAS assets.
    /// This exposes only the bounded URL-hash index already owned by this World.
    pub fn cached_media(&mut self) -> Value {
        let cache = self.cache.get_or_insert_with(Cache::load);
        json!(
            cache
                .entries
                .iter()
                .map(|entry| json!({"urlHash":entry.url_hash,"reference":entry.reference}))
                .collect::<Vec<_>>()
        )
    }

    pub fn begin(
        &mut self,
        caller: Caller,
        url: String,
        refresh: bool,
    ) -> Result<Value, &'static str> {
        if url.len() > 4096 || !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err("invalid-url");
        }
        let key = url_hash(&url);
        let cache = self.cache.get_or_insert_with(Cache::load);
        if refresh {
            cache.forget(&key);
        }
        if let Some(reference) = cache.get(&key) {
            return Ok(json!({"status":"ready","reference":reference}));
        }
        // Completed operations keep their result for the caller, but must not
        // occupy the limited concurrent HTTP slots if a view closed before release.
        if self.jobs.len() >= 128
            || self
                .jobs
                .values()
                .filter(|job| matches!(job.status, Status::Pending(_)))
                .count()
                >= 2
        {
            return Err("limit-exceeded");
        }
        let now = host::monotonic_millis().map_err(|_| "unavailable")?;
        let handle = http_request::start_with_timeout(
            &http_request::Request {
                method: "GET".into(),
                url,
                headers: vec![],
                body: vec![],
                max_response_bytes: LIMIT as u32,
            },
            60_000,
        )
        .map_err(|_| "media-unavailable")?;
        let token = base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            host::random_bytes(32).map_err(|_| {
                let _ = http_request::close(handle);
                "unavailable"
            })?,
        );
        self.jobs.insert(
            token.clone(),
            Job {
                caller,
                url_hash: key,
                expires: now.saturating_add(90_000),
                status: Status::Pending(Pending {
                    handle,
                    media: None,
                    bytes: vec![],
                    upload: None,
                    expected: None,
                    received: 0,
                }),
            },
        );
        Ok(json!({"status":"pending","operation":token}))
    }
    pub fn status(&self, caller: Caller, token: &str) -> Result<Value, &'static str> {
        let job = self
            .jobs
            .get(token)
            .filter(|j| j.caller == caller)
            .ok_or("invalid-operation")?;
        Ok(match &job.status {
            Status::Pending(_) => json!({"status":"pending"}),
            Status::Ready(reference) => json!({"status":"ready","reference":reference}),
            Status::Failed(reason) => json!({"status":"failed","reason":reason}),
        })
    }
    pub fn release(&mut self, caller: Caller, token: &str) -> Result<Value, &'static str> {
        if !self.jobs.get(token).is_some_and(|j| j.caller == caller) {
            return Err("invalid-operation");
        }
        self.jobs.remove(token);
        Ok(Value::Null)
    }
    pub fn tick(&mut self) {
        let Ok(now) = host::monotonic_millis() else {
            return;
        };
        self.jobs.retain(|_, job| job.expires > now);
        for job in self.jobs.values_mut() {
            let Status::Pending(p) = &mut job.status else {
                continue;
            };
            let Some(result) = p.advance() else { continue };
            job.status = match result {
                Ok(reference) => {
                    self.cache
                        .get_or_insert_with(Cache::load)
                        .insert(job.url_hash.clone(), reference.clone());
                    Status::Ready(reference)
                }
                Err(reason) => Status::Failed(reason),
            };
        }
    }
}
