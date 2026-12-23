//! Stream immutable RTW archives into the existing Host transfer, one bounded
//! HTTP range at a time. Never expose a filesystem path or buffer the archive.
use crate::wasm::rintawa::engine::{http_request as http, world_sessions as storage};
use sha2::{Digest, Sha256};

type Result<T> = std::result::Result<T, &'static str>;
const PART: u64 = 8 * 1024 * 1024;

pub struct Request {
    handle: u64,
    url: String,
    part: Option<(u64, u64)>,
}
impl Drop for Request {
    fn drop(&mut self) {
        let _ = http::close(self.handle);
    }
}
impl Request {
    pub fn get(url: String, part: Option<(u64, u64)>) -> Result<Self> {
        let mut request = http::Request {
            method: "GET".into(),
            url: url.clone(),
            headers: vec![],
            body: vec![],
            max_response_bytes: 128 * 1024,
        };
        if url.starts_with("https://api.github.com/") {
            request.headers.push(http::Header {
                name: "user-agent".into(),
                value: "Rintawa-Packages".into(),
            });
        }
        if let Some((start, end)) = part {
            request.headers.push(http::Header {
                name: "range".into(),
                value: format!("bytes={start}-{}", end - 1),
            });
            request.max_response_bytes = (end - start) as u32;
        }
        http::start_with_timeout(&request, if part.is_some() { 120_000 } else { 15_000 })
            .map(|handle| Self { handle, url, part })
            .map_err(|e| match e {
                http::Error::PermissionDenied | http::Error::ForbiddenDestination => "permission",
                _ => "network",
            })
    }

    // A bounded amount of work per cooperative task invocation.
    pub fn pump(
        &mut self,
        range: Option<&str>,
        mut write: impl FnMut(&[u8]) -> Result<()>,
    ) -> Result<bool> {
        for _ in 0..8 {
            match http::poll(self.handle, 16 * 1024).map_err(|_| "network")? {
                http::Event::Pending => break,
                http::Event::Response(head) if head.status == 302 => {
                    let location = head
                        .headers
                        .into_iter()
                        .find(|h| h.name.eq_ignore_ascii_case("location"))
                        .map(|h| h.value)
                        .filter(|to| crate::feed::github_asset(&self.url, to))
                        .ok_or("network")?;
                    *self = Self::get(location, self.part)?;
                    return Ok(false);
                }
                http::Event::Response(head) if head.status == 404 && range.is_none() => {
                    return Err("unpublished");
                }
                http::Event::Response(head) => match range {
                    None if head.status == 200 => {}
                    Some(expected)
                        if head.status == 206
                            && head.headers.iter().any(|h| {
                                h.name.eq_ignore_ascii_case("content-range") && h.value == expected
                            }) => {}
                    _ => return Err("network"),
                },
                http::Event::Data(chunk) => write(&chunk)?,
                http::Event::Completed => return Ok(true),
                http::Event::Failed(_) => return Err("network"),
            }
        }
        Ok(false)
    }
}

/// Small JSON responses, including release manifests and Hub pages.
pub struct Document {
    request: Request,
    bytes: Vec<u8>,
}
impl Document {
    pub fn get(url: String) -> Result<Self> {
        Ok(Self {
            request: Request::get(url, None)?,
            bytes: Vec::new(),
        })
    }
    pub fn poll(&mut self) -> Result<Option<Vec<u8>>> {
        let complete = self.request.pump(None, |data| {
            self.bytes.extend_from_slice(data);
            Ok(())
        })?;
        Ok(complete.then(|| std::mem::take(&mut self.bytes)))
    }
}

pub struct Download {
    handle: u64,
    expected: String,
    hash: Sha256,
    pub received: u64,
    size: u64,
    url: String,
    part: Option<(Request, u64, String)>,
}
impl Drop for Download {
    fn drop(&mut self) {
        let _ = storage::close_package_transfer(self.handle);
    }
}

impl Download {
    pub fn start(url: String, size: u64, digest: &str) -> Result<Self> {
        let handle = storage::begin_package_upload(size).map_err(|_| "busy")?;
        Ok(Self {
            handle,
            expected: digest.to_owned(),
            hash: Sha256::new(),
            received: 0,
            size,
            url,
            part: None,
        })
    }

    pub fn poll(&mut self) -> Result<Option<String>> {
        if self.received == self.size && self.part.is_none() {
            return match storage::poll_package_transfer(self.handle) {
                Ok(storage::TransferStatus::Pending) => Ok(None),
                Ok(storage::TransferStatus::Installed(digest)) if digest == self.expected => {
                    Ok(Some(digest))
                }
                _ => Err("download"),
            };
        }
        if self.part.is_none() {
            let start = self.received;
            let end = (start + PART).min(self.size);
            let range = format!("bytes {start}-{}/{}", end - 1, self.size);
            self.part = Some((
                Request::get(self.url.clone(), Some((start, end)))?,
                end,
                range,
            ));
        }
        let (request, end, range) = self.part.as_mut().ok_or("download")?;
        if request.pump(Some(range), |bytes| {
            self.received = storage::append_package_upload(self.handle, self.received, bytes)
                .map_err(|_| "download")?;
            self.hash.update(bytes);
            Ok(())
        })? {
            if self.received != *end {
                return Err("download");
            }
            self.part = None;
            if self.received == self.size {
                // Never commit mismatched bytes to the shared library.
                if format!("sha256:{:x}", self.hash.finalize_reset()) != self.expected {
                    return Err("signature");
                }
                storage::finish_package_upload(self.handle).map_err(|_| "download")?;
            }
        }
        Ok(None)
    }
}
