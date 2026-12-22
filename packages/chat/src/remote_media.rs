//! Bounded, caller-owned HTTP media loads using the existing host permission gate.
use rintawa_domain_operations::Caller;
use rintawa_guest_sdk::{domain::rintawa::engine::http_request, host};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const LIMIT: usize = 32 * 1024 * 1024;
const BUFFER_LIMIT: usize = 16 * 1024 * 1024;
type Media = (String, Vec<u8>);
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
        if let Some(size) = expected.filter(|_| {
            header("content-encoding").is_none_or(|v| v.eq_ignore_ascii_case("identity"))
        }) {
            self.bytes.reserve_exact(size);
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
        self.bytes.extend(bytes);
        self.received = next;
        Ok(())
    }
    fn finish(&mut self) -> Result<Media, &'static str> {
        let media = self.media.as_ref().ok_or("media-unavailable")?;
        if self.received == 0 || self.expected.is_some_and(|n| n != self.received) {
            return Err("media-unavailable");
        }
        Ok((media.clone(), std::mem::take(&mut self.bytes)))
    }
    fn advance(&mut self) -> Option<Result<Media, &'static str>> {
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
    }
}
enum Status {
    Pending(Pending),
    Ready(Media),
    Failed(&'static str),
}
struct Job {
    caller: Caller,
    expires: u64,
    status: Status,
}

#[derive(Default)]
pub struct MediaLoads {
    jobs: BTreeMap<String, Job>,
}
impl MediaLoads {
    pub fn begin(&mut self, caller: Caller, url: String) -> Result<Value, &'static str> {
        if url.len() > 4096 || !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err("invalid-url");
        }
        // Ready bodies also retain up to LIMIT bytes until release or expiry.
        if self.jobs.len() >= 128
            || self
                .jobs
                .values()
                .filter(|j| !matches!(j.status, Status::Failed(_)))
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
                expires: now.saturating_add(90_000),
                status: Status::Pending(Pending {
                    handle,
                    media: None,
                    bytes: vec![],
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
            Status::Ready(_) => json!({"status":"ready"}),
            Status::Failed(reason) => json!({"status":"failed","reason":reason}),
        })
    }
    pub fn chunk(&self, caller: Caller, token: &str, offset: usize) -> Result<Value, &'static str> {
        let job = self
            .jobs
            .get(token)
            .filter(|j| j.caller == caller)
            .ok_or("invalid-operation")?;
        let Status::Ready((media, data)) = &job.status else {
            return Err("invalid-operation");
        };
        if offset >= data.len() {
            return Err("invalid");
        }
        let end = data.len().min(offset + 42 * 1024);
        let bytes = base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            &data[offset..end],
        );
        Ok(json!({"bytes":bytes,"size":data.len(),"mediaType":media}))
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
                Ok(media) => Status::Ready(media),
                Err(reason) => Status::Failed(reason),
            };
        }
    }
}
