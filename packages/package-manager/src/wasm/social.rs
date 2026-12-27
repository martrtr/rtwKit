//! Host only. Only downloads with verified receipts count as installations. Anonymous reads are on demand.
use super::{
    artifact_store, host, preferences,
    rintawa::engine::{secrets, websocket as ws},
    settings_changed,
};
use crate::nostr::{self, Items, Publication, Receipts};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const ENABLED: &str = "hub-statistics";
const ACK: &str = "hub-last-ack";
const LIKES: &str = "hub-likes";
const RELAY: &str = "wss://nos.lol";
const INTERVAL: u64 = 60_000;

fn saved_likes() -> Option<Items> {
    match preferences::get(LIKES).ok()? {
        Some(data) => {
            let likes: Items = serde_json::from_str(&data).ok()?;
            likes
                .iter()
                .all(|id| crate::hub::valid_id(id))
                .then_some(likes)
        }
        None => Some(Items::new()),
    }
}

pub fn enabled() -> bool {
    preferences::get(ENABLED).is_ok_and(|v| matches!(v.as_deref(), None | Some("true")))
}

#[derive(Default)]
pub struct Social {
    next: u64,
    scan: Option<Scan>,
    pending: Option<Delivery>,
    pub reactions: Reactions,
    installed: Items,
    pub likes: Items,
}

struct Scan {
    receipts: Receipts,
    after: Option<String>,
    found: Items,
    present: Receipts,
}

struct Delivery {
    socket: u64,
    event: Publication,
    fingerprint: String,
    deadline: u64,
}

impl Drop for Delivery {
    fn drop(&mut self) {
        let _ = ws::close(self.socket);
    }
}

impl Social {
    pub fn retry(&mut self) {
        self.changed();
        self.reactions.next = 0;
        settings_changed();
    }

    pub fn changed(&mut self) {
        self.next = 0;
        self.scan = None;
    }
    pub fn set_enabled(&mut self, value: bool) -> Result<(), String> {
        preferences::set(ENABLED, if value { "true" } else { "false" }).map_err(super::error)?;
        *self = Self::default();
        settings_changed();
        Ok(())
    }

    pub fn like(&mut self, id: String, value: bool) -> Result<(), String> {
        if !enabled() {
            return Err("access-denied".into());
        }
        let mut likes = saved_likes().ok_or("invalid")?;
        if value {
            likes.insert(id);
        } else {
            likes.remove(&id);
        }
        let now = host::monotonic_millis().map_err(super::error)?;
        preferences::set(LIKES, &serde_json::json!(likes).to_string()).map_err(super::error)?;
        self.likes = likes;
        settings_changed();
        self.scan = None;
        // Do not replace an event with another one in the same UTC second.
        self.next = now.saturating_add(1500);
        Ok(())
    }

    pub fn tick(&mut self, now: u64) {
        self.reactions.tick(now);
        if self.pending.is_none() && now < self.next {
            return;
        }
        if !enabled() {
            *self = Self {
                next: now.saturating_add(INTERVAL),
                ..Self::default()
            };
            return;
        }
        if self.advance(now).is_none() {
            self.pending = None;
            self.scan = None;
            self.next = now.saturating_add(INTERVAL);
        }
    }

    fn advance(&mut self, now: u64) -> Option<()> {
        if let Some(delivery) = &self.pending {
            if now >= delivery.deadline {
                return None;
            }
            match ws::poll(delivery.socket).ok()? {
                ws::Event::Opened(_) => {
                    ws::send(
                        delivery.socket,
                        &ws::Message::Text(delivery.event.message.clone()),
                    )
                    .ok()?;
                }
                ws::Event::Received(ws::Message::Text(text)) => {
                    match delivery.event.acknowledgement(&text) {
                        Some(true) => {
                            preferences::set(ACK, &delivery.fingerprint).ok()?;
                            self.reactions.next = 0;
                            self.pending = None;
                        }
                        Some(false) => return None,
                        None => {}
                    }
                }
                ws::Event::Pending
                | ws::Event::Received(ws::Message::Ping(_) | ws::Message::Pong(_)) => {}
                _ => {
                    return None;
                }
            }
            return Some(());
        }
        if self.scan.is_none() {
            // Private backend metadata. Never infer origin from a subject,
            // a matching build in an index, or a client-supplied list.
            let receipts = super::hub::receipts().ok()?;
            self.scan = Some(Scan {
                receipts,
                after: None,
                found: Items::new(),
                present: Receipts::new(),
            });
        }
        let scan = self.scan.as_mut()?;
        let page = if scan.receipts.is_empty() {
            Vec::new()
        } else {
            artifact_store::list_rtw(scan.after.as_deref(), 32).ok()?
        };
        for row in &page {
            if row.error.is_none()
                && let Some(digest) = &row.digest
                && let Some(id) = scan.receipts.get(digest)
            {
                scan.present.insert(digest.clone(), id.clone());
                scan.found.insert(id.clone());
            }
        }
        if page.len() == 32 {
            scan.after = Some(page.last()?.key.clone());
            return Some(());
        }
        self.next = now.saturating_add(INTERVAL);
        let Scan {
            receipts,
            found,
            present,
            ..
        } = self.scan.take()?;
        let likes = saved_likes()?;
        if present != receipts {
            preferences::set(
                super::hub::RECEIPTS,
                &serde_json::json!(present).to_string(),
            )
            .ok()?;
        }
        if self.installed != found || self.likes != likes {
            self.installed = found;
            self.likes = likes;
            settings_changed();
        }
        let content = nostr::content(&self.installed, &self.likes);
        let fingerprint = hex::encode(Sha256::digest(content.as_bytes()));
        let prior = preferences::get(ACK).ok()?;
        let synced = prior.as_ref() == Some(&fingerprint);
        if prior.is_none() && self.installed.is_empty() && self.likes.is_empty() {
            return Some(());
        }
        // Restore the publisher identity for previously acknowledged likes.
        // A public catalog read never asks the host to create a key.
        if synced && (self.reactions.author.is_some() || preferences::get(LIKES).ok()?.is_none()) {
            return Some(());
        }
        let key = Zeroizing::new(secrets::get_or_create("nostr").ok()?);
        if self.reactions.author.is_none() {
            self.reactions.author = Some(nostr::author(&key)?);
            // Keep the last peer sample visible during the first publication.
            self.reactions.next = 0;
        }
        if synced {
            return Some(());
        }
        let event = Publication::sign(
            &content,
            host::unix_millis().ok()? / 1000,
            &key,
            &host::random_bytes(32).ok()?.try_into().ok()?,
        )?;
        let socket = socket()?;
        self.pending = Some(Delivery {
            socket,
            event,
            fingerprint,
            deadline: now.saturating_add(15_000),
        });
        Some(())
    }
}
fn socket() -> Option<u64> {
    ws::connect(
        &ws::Client {
            url: RELAY.into(),
            headers: vec![],
            protocols: vec![],
        },
        ws::Options {
            handshake_timeout_ms: 8000,
            max_message_bytes: 64 * 1024,
        },
    )
    .ok()
}

// A short public read when a catalog page is visible. No key or inventory is required.
#[derive(Default)]
pub struct Reactions {
    author: Option<String>,
    next: u64,
    reading: Option<Subscription>,
    counts: Option<std::collections::BTreeMap<String, usize>>,
}
struct Subscription {
    socket: u64,
    deadline: u64,
    tally: nostr::Tally,
    remaining: usize,
}
impl Drop for Subscription {
    fn drop(&mut self) {
        let _ = ws::close(self.socket);
    }
}
impl Subscription {
    fn poll(&mut self, now: u64) -> Option<bool> {
        if now >= self.deadline {
            return None;
        }
        match ws::poll(self.socket).ok()? {
            ws::Event::Opened(_) => {
                ws::send(self.socket,&ws::Message::Text(
                    serde_json::json!(["REQ","hub",{"kinds":[31997],"#d":["rtw-hub-v1"],"limit":500}]).to_string()
                )).ok()?;
            }
            ws::Event::Received(ws::Message::Text(raw)) => {
                let msg: serde_json::Value = serde_json::from_str(&raw).ok()?;
                if msg[1] == "hub" {
                    if msg[0] == "EOSE" {
                        return Some(true);
                    }
                    if msg[0] == "CLOSED" {
                        return None;
                    }
                    if msg[0] == "EVENT" {
                        self.remaining = self.remaining.checked_sub(1)?;
                        self.tally.record(&msg[2], host::unix_millis().ok()? / 1000);
                    }
                }
            }
            ws::Event::Pending
            | ws::Event::Received(ws::Message::Ping(_) | ws::Message::Pong(_)) => {}
            _ => return None,
        }
        Some(false)
    }
}
impl Reactions {
    pub fn request(&mut self) {
        let Ok(now) = host::monotonic_millis() else {
            return;
        };
        if self.reading.is_some() || now < self.next || !enabled() {
            return;
        }
        self.next = now.saturating_add(INTERVAL);
        let Some(socket) = socket() else { return };
        self.reading = Some(Subscription {
            socket,
            deadline: now.saturating_add(20000),
            tally: Default::default(),
            remaining: 500,
        });
    }
    pub fn likes(&self, id: &str, liked: bool) -> usize {
        self.counts
            .as_ref()
            .and_then(|map| map.get(id))
            .copied()
            .unwrap_or_default()
            + usize::from(liked)
    }
    pub fn tick(&mut self, now: u64) {
        let Some(sub) = &mut self.reading else { return };
        if !enabled() {
            *self = Self::default();
            return;
        }
        match sub.poll(now) {
            Some(false) => return,
            Some(true) => {
                self.counts = Some(std::mem::take(&mut sub.tally).counts(self.author.as_deref()));
            }
            None => {}
        }
        self.reading = None;
        settings_changed();
    }
}
