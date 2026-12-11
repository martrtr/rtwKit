//! Diagnostic inventories are private component preferences, not shared configuration.
use super::{Config, Connection, api_key, catalog};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use flate2::{Compression, read::DeflateDecoder, write::DeflateEncoder};
use rintawa::engine::preferences;
use rintawa_guest_sdk::{domain::rintawa, host};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use uuid::Uuid;

// 32 visible providers fit within the 1 MiB component preference budget,
// leaving room for the catalog and index. Compress first, trim only when
// an unusually large/incompressible inventory still exceeds this allowance.
const ENTRY_BYTES: usize = 30 * 1024;
const DECODE_BYTES: u64 = 64 * 1024;
const INDEX: &str = "rintawa.ai.models.v1";
fn entry(id: Uuid) -> String {
    format!("{INDEX}.{id}")
}

#[derive(Clone, Serialize, Deserialize)]
struct CredentialContext {
    salt: Vec<u8>,
    fingerprint: Vec<u8>,
}
impl CredentialContext {
    fn new(key: &str) -> Option<Self> {
        let salt = host::random_bytes(32).ok()?;
        Some(Self {
            fingerprint: Self::digest(&salt, key),
            salt,
        })
    }
    fn digest(salt: &[u8], key: &str) -> Vec<u8> {
        let mut hash = Sha256::new();
        hash.update(salt);
        hash.update(key.as_bytes());
        hash.finalize().to_vec()
    }
    fn matches(&self, key: &str) -> bool {
        self.fingerprint == Self::digest(&self.salt, key)
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Context {
    id: Uuid,
    local: bool,
    url: String,
    credential: Option<CredentialContext>,
}
impl Context {
    pub(super) fn new(connection: &Connection, key: Option<&str>) -> Option<Self> {
        Self::for_config(
            connection.id,
            connection.local_only,
            &connection.config,
            key,
        )
    }
    pub(super) fn for_config(
        id: Uuid,
        local: bool,
        config: &Config,
        key: Option<&str>,
    ) -> Option<Self> {
        Some(Self {
            id,
            local,
            url: config.canonical_url().ok()?,
            credential: if let Some(key) = key {
                Some(CredentialContext::new(key)?)
            } else {
                None
            },
        })
    }
    fn matches_config(&self, connection: &Connection) -> bool {
        self.id == connection.id
            && self.local == connection.local_only
            && connection
                .config
                .canonical_url()
                .is_ok_and(|url| url == self.url)
            && self.credential.is_some() == connection.config.requires_api_key
    }
    pub(super) fn matches(&self, connection: &Connection) -> Result<bool, &'static str> {
        if !self.matches_config(connection) {
            return Ok(false);
        }
        if let Some(credential) = &self.credential {
            return api_key(connection).map(|key| credential.matches(&key));
        }
        Ok(true)
    }
    pub(super) fn still_current(&self) -> bool {
        catalog()
            .ok()
            .and_then(|catalog| catalog.connections.into_iter().find(|c| c.id == self.id))
            .is_some_and(|connection| self.matches(&connection) == Ok(true))
    }
    pub(super) fn invalidate(&self) {
        // Do not remove a newer credential context's successful inventory.
        if self.still_current() {
            forget(self.id);
        }
    }
    pub(super) fn persist(
        &self,
        models: &[rintawa_ai_provider::model_catalog::ModelChoice],
        omitted: usize,
    ) {
        let Ok(catalog) = catalog() else { return };
        let Some(connection) = catalog.connections.iter().find(|c| c.id == self.id) else {
            return;
        };
        if self.matches(connection) != Ok(true) {
            return;
        }
        let mut ids = reconcile(&catalog.connections);
        if !ids.contains(&self.id) {
            ids.push(self.id);
            // Never create an untracked durable entry. A failed cache write does not
            // affect discovery; do not evict inventories of other live providers.
            let Ok(raw) = serde_json::to_string(&ids) else {
                return;
            };
            if preferences::set(INDEX, &raw).is_err() {
                return;
            }
        }
        let mut count = models.len();
        loop {
            let inventory = json!({"status":"completed","models":&models[..count],"omitted":omitted+models.len()-count});
            if load(self.id).is_some_and(|record| {
                record.context.matches(connection) == Ok(true) && record.inventory == inventory
            }) {
                return;
            }
            let Ok(raw) = serde_json::to_vec(&json!({"context":self,"inventory":inventory})) else {
                return;
            };
            let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
            if encoder.write_all(&raw).is_err() {
                return;
            }
            let Ok(bytes) = encoder.finish() else { return };
            let encoded = STANDARD.encode(bytes);
            if encoded.len() <= ENTRY_BYTES {
                if preferences::set(&entry(self.id), &encoded).is_err() {
                    host::log(
                        host::LogLevel::Warn,
                        "AI model inventory could not be cached",
                    );
                }
                return;
            }
            // Keep selectable IDs and report omitted choices accurately.
            count = count * 3 / 4;
        }
    }
}
#[derive(Deserialize)]
struct Record {
    context: Context,
    inventory: Value,
}

fn load(id: Uuid) -> Option<Record> {
    let encoded = preferences::get(&entry(id)).ok().flatten()?;
    let bytes = STANDARD.decode(encoded).ok()?;
    let mut raw = Vec::new();
    DeflateDecoder::new(bytes.as_slice())
        .take(DECODE_BYTES + 1)
        .read_to_end(&mut raw)
        .ok()?;
    if raw.len() > DECODE_BYTES as usize {
        return None;
    }
    serde_json::from_slice(&raw).ok()
}

pub(super) fn reconcile(connections: &[Connection]) -> Vec<Uuid> {
    let mut ids: Vec<Uuid> = preferences::get(INDEX)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    let before = ids.len();
    ids.retain(|id| {
        connections.iter().any(|c| c.id == *id) || preferences::delete(&entry(*id)).is_err()
    });
    if before != ids.len()
        && let Ok(raw) = serde_json::to_string(&ids)
    {
        let _ = preferences::set(INDEX, &raw);
    }
    ids
}
pub(super) fn forget(id: Uuid) {
    let _ = preferences::delete(&entry(id));
}
pub(super) fn read(config: &Config, expected: &Connection) -> Result<Value, &'static str> {
    let visible = catalog()?;
    reconcile(&visible.connections);
    if !visible.connections.contains(expected) {
        return Err("configuration-changed");
    }
    if expected.config.canonical_url()? != config.canonical_url()?
        || expected.config.requires_api_key != config.requires_api_key
    {
        return Ok(Value::Null);
    }
    let record = load(expected.id);
    let Some(record) = record else {
        return Ok(Value::Null);
    };
    match record.context.matches(expected) {
        Ok(true) => Ok(record.inventory),
        Ok(false) | Err("credentials-required") => {
            forget(expected.id);
            Ok(Value::Null)
        }
        Err(_) => Ok(Value::Null),
    }
}

pub(super) enum Target {
    Saved(Context),
    Draft(Context),
}
pub(super) struct Draft {
    owner: rintawa_domain_operations::Caller,
    context: Context,
    models: Vec<rintawa_ai_provider::model_catalog::ModelChoice>,
    omitted: usize,
}
#[derive(Default)]
pub(super) struct Drafts(Vec<Draft>);
impl Drafts {
    pub(super) fn forget(&mut self, owner: &rintawa_domain_operations::Caller) {
        self.0.retain(|draft| &draft.owner != owner);
    }
    pub(super) fn remember(
        &mut self,
        owner: &rintawa_domain_operations::Caller,
        context: &Context,
        models: &[rintawa_ai_provider::model_catalog::ModelChoice],
        omitted: usize,
    ) {
        self.forget(owner);
        if self.0.len() >= 16 {
            self.0.remove(0);
        }
        self.0.push(Draft {
            owner: owner.clone(),
            context: context.clone(),
            models: models.to_vec(),
            omitted,
        });
    }
    pub(super) fn commit(
        &mut self,
        owner: &rintawa_domain_operations::Caller,
        expected: &Connection,
    ) {
        if let Some(index) = self.0.iter().position(|entry| &entry.owner == owner) {
            let draft = self.0.remove(index);
            if draft.context.matches(expected) == Ok(true) {
                draft.context.persist(&draft.models, draft.omitted);
            }
        }
    }
}
