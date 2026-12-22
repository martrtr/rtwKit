//! Host Packages owns the feed, scheduling and explicit user choice. A check
//! may only offer a release. Only a confirmed digest can enter the installer.
use crate::{
    feed::{Build, Release, Source},
    wasm::{
        APPLICATION_UPDATE,
        download::{Download, Request},
        rintawa::engine::{artifact_store, preferences, runtime_policy},
    },
};
use serde_json::{Value, json};

type Result<T> = std::result::Result<T, &'static str>;
const INTERVAL: u64 = 6 * 60 * 60 * 1000;
const RETRY_INTERVAL: u64 = 60 * 1000;

enum Phase {
    Idle,
    Checking(Request, Vec<u8>),
    Downloading(Download),
    Verifying(u64),
    Restarting,
}

pub struct Updates {
    current: Build,
    source: Source,
    channel: String,
    dismissed: Option<String>,
    release: Option<Release>,
    phase: Phase,
    error: Option<&'static str>,
    next_check: u64,
    last_progress: u64,
}

pub fn selected_channel() -> String {
    preferences::get("update-channel")
        .ok()
        .flatten()
        .or_else(|| {
            rintawa_guest_sdk::runtime_context::build_info()
                .ok()?
                .channel
        })
        .filter(|s| matches!(s.as_str(), "main" | "dev"))
        .unwrap_or_else(|| "dev".to_owned())
}

pub fn save_channel(channel: &str) -> Result<()> {
    if !matches!(channel, "main" | "dev") {
        return Err("invalid-channel");
    }
    preferences::set("update-channel", channel).map_err(|_| "unavailable")
}

pub fn configured() -> Option<Updates> {
    let source = match preferences::get("update-source")
        .ok()?
        .or_else(|| option_env!("RTWKIT_UPDATE_FEED").map(String::from))
    {
        None => Source::Official,
        Some(url) if url.trim_end_matches('/').is_empty() => return None,
        Some(url) => Source::Mirror(url.trim_end_matches('/').into()),
    };
    let info = rintawa_guest_sdk::runtime_context::build_info().ok()?;
    let current = Build {
        version: info.version,
        platform: info.platform,
        commit: info.commit?,
        channel: info.channel?,
        build: info.build?,
    };
    if !matches!(current.channel.as_str(), "main" | "dev") {
        return None;
    }
    Some(Updates::new(current, source))
}

impl Updates {
    pub fn new(current: Build, source: Source) -> Self {
        let channel = selected_channel();
        Self {
            current,
            source,
            channel,
            dismissed: preferences::get("dismissed-commit").ok().flatten(),
            release: None,
            phase: Phase::Idle,
            error: None,
            next_check: 0,
            last_progress: 0,
        }
    }

    pub fn badge(&self) -> Value {
        if self.release.is_none() && self.error == Some("permission") {
            return json!({"componentId":"settings","behind":null,"needsAccess":true});
        }
        self.release
            .as_ref()
            .filter(|r| self.dismissed.as_ref() != Some(&r.identity.commit))
            .map_or(Value::Null, Release::badge)
    }

    pub fn status(&self) -> Value {
        let (phase, received) = match &self.phase {
            Phase::Idle => ("idle", 0),
            Phase::Checking(..) => ("checking", 0),
            Phase::Downloading(d) => ("downloading", d.received),
            Phase::Verifying(_) => ("verifying", 0),
            Phase::Restarting => ("restarting", 0),
        };
        json!({"current":self.current,"channel":self.channel,"release":self.release,"phase":phase,
               "received":received,"error":self.error,
               "canInstall":runtime_policy::native_action_available(APPLICATION_UPDATE)})
    }

    pub fn idle(&self) -> bool {
        matches!(self.phase, Phase::Idle)
    }

    pub fn check(&mut self, channel: Option<String>, now: u64) -> Result<()> {
        if !self.idle() {
            return Err("busy");
        }
        if let Some(channel) = channel {
            save_channel(&channel)?;
            if self.channel != channel {
                self.release = None;
                self.channel = channel;
            }
        }
        self.error = None;
        self.next_check = now.saturating_add(INTERVAL);
        let url = self.source.index(&self.channel, &self.current.platform);
        match Request::get(url, None) {
            Ok(request) => self.phase = Phase::Checking(request, Vec::new()),
            Err(error) => {
                self.error = Some(error);
                self.next_check = now.saturating_add(RETRY_INTERVAL);
            }
        }
        super::settings_changed();
        Ok(())
    }

    pub fn choose(&mut self, digest: &str, install: bool) -> Result<()> {
        if !self.idle() {
            return Err("busy");
        }
        let release = self
            .release
            .as_ref()
            .filter(|r| r.digest == digest)
            .ok_or("stale-release")?;
        if install {
            let url = self.source.archive(&self.channel, &digest[7..]);
            self.phase = Phase::Downloading(Download::start(url, release.bytes, digest)?);
            self.error = None;
        } else {
            preferences::set("dismissed-commit", &release.identity.commit)
                .map_err(|_| "unavailable")?;
            self.dismissed = Some(release.identity.commit.clone());
        }
        super::settings_changed();
        Ok(())
    }

    pub fn tick(&mut self, now: u64) {
        if self.idle() {
            if now >= self.next_check {
                let _ = self.check(None, now);
            }
            return;
        }
        match self.advance() {
            Ok(Some(next)) => self.phase = next,
            Ok(None)
                if matches!(self.phase, Phase::Downloading(_))
                    && now.saturating_sub(self.last_progress) >= 750 =>
            {
                self.last_progress = now
            }
            Ok(None) => return,
            Err(code) => {
                if matches!(self.phase, Phase::Checking(..))
                    && matches!(code, "network" | "permission")
                {
                    self.next_check = now.saturating_add(RETRY_INTERVAL);
                }
                self.error = Some(code);
                self.phase = Phase::Idle;
            }
        }
        super::settings_changed();
    }

    fn advance(&mut self) -> Result<Option<Phase>> {
        match &mut self.phase {
            Phase::Checking(request, bytes) => {
                if !request.pump(None, |data| {
                    bytes.extend_from_slice(data);
                    Ok(())
                })? {
                    return Ok(None);
                }
                self.release = Release::parse(bytes, &self.current, &self.channel)?;
                Ok(Some(Phase::Idle))
            }
            Phase::Downloading(download) => {
                let Some(digest) = download.poll()? else {
                    return Ok(None);
                };
                let release = self.release.as_ref().ok_or("invalid")?;
                let bytes = artifact_store::read_rtw_file(&digest, "release.json", 4096)
                    .map_err(|_| "invalid")?;
                let metadata: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid")?;
                if metadata["identity"] != json!(release.identity) {
                    return Err("identity");
                }
                let request = if release.identity.channel != self.current.channel {
                    json!({"digest":digest,"target":release.identity})
                } else {
                    json!(digest)
                };
                let ticket =
                    runtime_policy::begin_native_action(APPLICATION_UPDATE, &request.to_string())
                        .map_err(|_| "busy")?;
                Ok(Some(Phase::Verifying(ticket)))
            }
            Phase::Verifying(ticket) => {
                let Some(text) =
                    runtime_policy::poll_native_action(*ticket).map_err(|_| "unavailable")?
                else {
                    return Ok(None);
                };
                let reply: Value = serde_json::from_str(&text).map_err(|_| "invalid")?;
                if reply["build"].is_u64() {
                    return Ok(Some(Phase::Restarting));
                }
                Err(match reply["error"].as_str() {
                    Some("busy") => "busy",
                    Some("identity") => "identity",
                    Some("version") => "version",
                    Some("platform") => "platform",
                    Some("signature") => "signature",
                    _ => "invalid",
                })
            }
            Phase::Idle | Phase::Restarting => Ok(None),
        }
    }
}
