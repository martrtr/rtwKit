//! Checks fetch only the index. A transfer populates the library, never the composition.
use super::{
    download::{Download, Request},
    runtime_policy, scoped_composition,
};
use crate::kit::{Kit, SOURCE};
use rintawa_guest_sdk::runtime_context;
use serde_json::{Value, json};
use std::collections::VecDeque;

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
pub struct Extensions {
    channel: String,
    kit: Option<Kit>,
    checking: Option<(String, Request, Vec<u8>)>,
    queue: VecDeque<String>,
    current: Option<Download>,
    error: Option<&'static str>,
}

impl Extensions {
    pub fn idle(&self) -> bool {
        self.checking.is_none() && self.queue.is_empty()
    }

    pub fn status(&self) -> Value {
        json!({"channel":self.channel,"kit":self.kit,"checking":self.checking.is_some(),"downloading":self.queue.front(),
               "received":self.current.as_ref().map_or(0, |d|d.received), "error":self.error})
    }

    pub fn check(&mut self) -> Result<()> {
        if !self.idle() {
            return Err("busy");
        }
        *self = Self::default();
        self.channel = super::updates::selected_channel();
        let platform = runtime_context::build_info()
            .map_err(|_| "unavailable")?
            .platform;
        match Request::get(format!("{SOURCE}{}/{platform}.json", self.channel), None) {
            Ok(req) => self.checking = Some((platform, req, Vec::new())),
            Err(error) => self.error = Some(error),
        }
        Ok(())
    }

    pub fn download(&mut self, scope: &str, digests: &[String]) -> Result<()> {
        if !self.idle() {
            return Err("busy");
        }
        if self.channel != super::updates::selected_channel() {
            return Err("stale-release");
        }
        let kit = self.kit.as_ref().ok_or("invalid")?;
        let selected = scoped_composition::list_activations(scope).map_err(|_| "unavailable")?;
        let queue: VecDeque<_> = kit
            .packages
            .iter()
            .filter(|(id, p)| {
                digests.contains(&p.digest)
                    && selected
                        .iter()
                        .any(|a| &a.subject == *id && a.digest != p.digest)
            })
            .map(|(id, _)| id.clone())
            .collect();
        if queue.is_empty() || queue.len() != digests.len() {
            return Err("identity");
        }
        self.queue = queue;
        self.error = None;
        Ok(())
    }

    pub fn tick(&mut self) {
        if let Err(error) = self.advance() {
            self.checking = None;
            self.current = None;
            self.queue.clear();
            self.error = Some(error);
        }
    }

    fn advance(&mut self) -> Result<()> {
        if let Some((platform, request, bytes)) = &mut self.checking {
            if request.pump(None, |data| {
                bytes.extend_from_slice(data);
                Ok(())
            })? {
                self.kit = Some(Kit::parse(bytes, platform, &self.channel)?);
                self.checking = None;
            }
            return Ok(());
        }
        let Some(id) = self.queue.front() else {
            return Ok(());
        };
        let p = self
            .kit
            .as_ref()
            .and_then(|kit| kit.packages.get(id))
            .ok_or("invalid")?;
        if self.current.is_none() {
            let url = format!("{SOURCE}{}/{}.rtw", self.channel, &p.digest[7..]);
            self.current = Some(Download::start(url, p.bytes, &p.digest)?);
        }
        if let Some(digest) = self.current.as_mut().ok_or("download")?.poll()? {
            let info = runtime_policy::inspect_artifact(&digest).map_err(|_| "invalid")?;
            if &info.subject != id || info.version != p.version {
                return Err("identity");
            }
            self.queue.pop_front();
            self.current = None;
        }
        Ok(())
    }
}
