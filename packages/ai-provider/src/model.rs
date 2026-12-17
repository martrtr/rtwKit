use base64::{Engine as _, engine::general_purpose::STANDARD};
use flate2::{Compression, read::DeflateDecoder, write::DeflateEncoder};
use rintawa_ai_provider::OpenAiConnection;
use rintawa_inference_contracts::InferenceRequest;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::io::{Read, Write};
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub base_url: String,
    pub model: String,
    pub requires_api_key: bool,
    pub max_output_tokens: u32,
    pub temperature: f32,
    #[serde(default)]
    pub thinking: bool,
    #[serde(default = "default_request_timeout_seconds")]
    pub request_timeout_seconds: u32,
}
fn default_request_timeout_seconds() -> u32 {
    90
}
impl Config {
    pub fn connection(&self) -> OpenAiConnection {
        OpenAiConnection {
            base_url: self
                .canonical_url()
                .unwrap_or_else(|_| self.base_url.clone()),
            model: self.model.clone(),
            requires_api_key: self.requires_api_key,
        }
    }
    pub fn validate(&self) -> Result<(), &'static str> {
        self.connection()
            .validate()
            .map_err(|_| "invalid-configuration")?;
        let url = url::Url::parse(&self.base_url).map_err(|_| "invalid-configuration")?;
        if self.base_url.len() > 2048
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.host_str().is_none()
            || !matches!(url.scheme(), "https" | "http")
            || self.base_url.chars().any(|c| c.is_control() || c == '\\')
            || !(1..=rintawa_inference_contracts::execution::MAX_REQUEST_TIMEOUT_MILLIS / 1000)
                .contains(&self.request_timeout_seconds)
            || !(1..=crate::preset::MAX_TOKENS).contains(&self.max_output_tokens)
            || !self.temperature.is_finite()
            || !(0.0..=2.0).contains(&self.temperature)
        {
            return Err("invalid-configuration");
        }
        Ok(())
    }
}
pub fn valid_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 8192
        && value.trim() == value
        && !value.bytes().any(|b| b.is_ascii_control())
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum Template {
    Ollama,
    OpenaiCompatible,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connection {
    pub id: uuid::Uuid,
    pub local_only: bool,
    pub label: String,
    pub template: Template,
    pub config: Config,
}
impl Connection {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.label.trim().is_empty() || self.label.len() > 128 {
            return Err("invalid-label");
        }
        self.config.validate()
    }
    pub fn generation_body(&self, request: &InferenceRequest) -> Result<Vec<u8>, &'static str> {
        self.generation_body_with_preset(request, None)
    }
    pub fn generation_body_with_preset(
        &self,
        request: &InferenceRequest,
        preset: Option<&crate::preset::Preset>,
    ) -> Result<Vec<u8>, &'static str> {
        let connection = self.config.connection();
        rintawa_ai_provider::build_chat_request_with_options(request, &connection, |options| {
            // Ollama's /v1 Chat Completions accepts max_tokens, not the newer
            // OpenAI max_completion_tokens name.
            if self.template == Template::Ollama {
                if let Some(value) = options.remove("max_completion_tokens") {
                    options.insert("max_tokens".into(), value);
                }
                if !self.config.thinking {
                    options.insert("reasoning_effort".into(), json!("none"));
                }
            }
            // On BotHub, Flash may spend the entire short output allowance
            // on hidden reasoning, leaving no text for prose or JSON.
            if self.template == Template::OpenaiCompatible
                && !self.config.thinking
                && connection.base_url == "https://bothub.chat/api/v2/openai/v1"
                && let InferenceRequest::Generate {
                    model,
                    max_output_tokens: Some(1..=1024),
                    ..
                } = request
                && model.as_deref().unwrap_or(&connection.model) == "deepseek-v4.1-flash"
            {
                options.insert("reasoning_effort".into(), json!("none"));
            }
            if let Some(preset) = preset {
                let openrouter = self.template == Template::OpenaiCompatible
                    && connection.base_url == "https://openrouter.ai/api/v1";
                preset.apply_body(options, openrouter);
            }
        })
        .map_err(|_| "invalid-request")
    }
    pub fn secret_path(&self) -> String {
        credential_slot(self.id, self.local_only)
    }
}
pub fn credential_slot(id: uuid::Uuid, local_only: bool) -> String {
    format!(
        "shared.{}.ai.connection_{}.api_key",
        if local_only { "local" } else { "global" },
        id.simple()
    )
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    pub connections: Vec<Connection>,
    #[serde(default)]
    pub default_connection_id: Option<uuid::Uuid>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub presets: Vec<crate::preset::SavedPreset>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeSet::is_empty")]
    pub deleted_builtins: std::collections::BTreeSet<uuid::Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_preset_id: Option<uuid::Uuid>,
}
impl Catalog {
    pub fn validate(&self) -> Result<(), &'static str> {
        self.validate_limit(16, 28 * 1024)?;
        if self.encode_partition()?.len() > 28 * 1024 {
            return Err("limit-exceeded");
        }
        Ok(())
    }
    pub fn validate_visible(&self) -> Result<(), &'static str> {
        self.validate_limit(32, 60 * 1024)
    }
    fn validate_limit(&self, count: usize, bytes: usize) -> Result<(), &'static str> {
        if self.connections.len() > count
            || serde_json::to_vec(&json!({"connections":self.connections,"defaultConnectionId":self.default_connection_id,"presets":self.preset_summaries(),"activePresetId":self.active_preset_id}))
                .map_err(|_| "invalid-configuration")?.len()>bytes
        {
            return Err("limit-exceeded");
        }
        let mut preset_ids = std::collections::HashSet::new();
        if self
            .deleted_builtins
            .iter()
            .any(|id| !crate::preset::is_builtin(*id))
        {
            return Err("invalid-preset");
        }
        if self
            .presets
            .iter()
            .filter(|p| !crate::preset::is_builtin(p.id))
            .count()
            > 32
        {
            return Err("limit-exceeded");
        }
        for saved in &self.presets {
            saved.preset.validate()?;
            if serde_json::to_vec(saved)
                .map_err(|_| "invalid-preset")?
                .len()
                > 28 * 1024
            {
                return Err("limit-exceeded");
            }
            if self.deleted_builtins.contains(&saved.id)
                || saved.id.is_nil()
                || !preset_ids.insert(saved.id)
            {
                return Err("invalid-preset");
            }
        }
        if self
            .active_preset_id
            .is_some_and(|id| self.preset(id).is_none())
        {
            return Err("invalid-preset");
        }
        let mut ids = std::collections::HashSet::new();
        for c in &self.connections {
            c.validate()?;
            if !ids.insert(c.id) {
                return Err("invalid-configuration");
            }
        }
        Ok(())
    }
    // The shared publisher is a singleton bounded string. Compress only the
    // preset archive, so connection settings remain ordinary JSON and CAS
    // compares the exact prior publication. Inflate is strictly bounded.
    pub fn encode_partition(&self) -> Result<String, &'static str> {
        let mut value = json!({"connections":self.connections,"defaultConnectionId":self.default_connection_id});
        if !self.deleted_builtins.is_empty() {
            value["deletedBuiltins"] = json!(self.deleted_builtins);
        }
        if !self.presets.is_empty() {
            let raw = serde_json::to_vec(&self.presets).map_err(|_| "invalid-preset")?;
            let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(&raw).map_err(|_| "invalid-preset")?;
            let packed = encoder.finish().map_err(|_| "invalid-preset")?;
            value["presetArchive"] = json!(STANDARD.encode(packed));
        }
        if self.active_preset_id.is_some() {
            value["activePresetId"] = json!(self.active_preset_id);
        }
        serde_json::to_string(&value).map_err(|_| "invalid-configuration")
    }
    pub fn decode_partition(raw: &str) -> Result<Self, &'static str> {
        if raw.len() > 28 * 1024 {
            return Err("limit-exceeded");
        }
        let mut value: serde_json::Value =
            serde_json::from_str(raw).map_err(|_| "invalid-configuration")?;
        let fields = value.as_object_mut().ok_or("invalid-configuration")?;
        if let Some(archive) = fields.remove("presetArchive") {
            if fields.contains_key("presets") {
                return Err("invalid-preset");
            }
            let archive = archive.as_str().ok_or("invalid-preset")?;
            let packed = STANDARD.decode(archive).map_err(|_| "invalid-preset")?;
            const MAX_DECODE: u64 = 38 * 28 * 1024 + 128;
            let mut bytes = Vec::new();
            DeflateDecoder::new(packed.as_slice())
                .take(MAX_DECODE + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| "invalid-preset")?;
            if bytes.len() as u64 > MAX_DECODE {
                return Err("limit-exceeded");
            }
            fields.insert(
                "presets".into(),
                serde_json::from_slice(&bytes).map_err(|_| "invalid-preset")?,
            );
        }
        serde_json::from_value(value).map_err(|_| "invalid-configuration")
    }
    pub fn preset_summaries(&self) -> Vec<serde_json::Value> {
        crate::preset::builtins().iter().filter_map(|p| self.preset(p.id))
            .chain(self.presets.iter().filter(|p| !crate::preset::is_builtin(p.id)))
            .map(|saved| {
                let mut value = json!({"id": saved.id, "name": saved.preset.name, "promptCount": saved.preset.prompts.len()});
                if crate::preset::is_builtin(saved.id) {
                    value["builtIn"] = json!(true);
                    if self.presets.iter().any(|p| p.id == saved.id) {
                        value["customized"] = json!(true);
                    }
                }
                if let Some(n) = saved.preset.context_tokens { value["contextTokens"] = json!(n); }
                if let Some(n) = saved.preset.response_tokens { value["responseTokens"] = json!(n); }
                value
            }).collect()
    }
    pub fn visible(mut global: Self, local: Self, world: bool) -> Self {
        if (!world || global.default_connection_id.is_none())
            && local.default_connection_id.is_some_and(|id| {
                local
                    .connections
                    .iter()
                    .chain(&global.connections)
                    .any(|c| c.id == id && (!world || c.local_only))
            })
        {
            global.default_connection_id = local.default_connection_id;
        }
        global.connections.extend(local.connections);
        global
    }
    pub fn active_preset(&self) -> Option<&crate::preset::SavedPreset> {
        self.active_preset_id.and_then(|id| self.preset(id))
    }
    pub fn preset(&self, id: uuid::Uuid) -> Option<&crate::preset::SavedPreset> {
        if self.deleted_builtins.contains(&id) {
            return None;
        }
        self.presets
            .iter()
            .chain(crate::preset::builtins())
            .find(|p| p.id == id)
    }
    pub fn change_preset(
        &mut self,
        expected: &crate::preset::SavedPreset,
        replacement: Option<crate::preset::Preset>,
    ) -> Result<(), &'static str> {
        if self.preset(expected.id) != Some(expected) {
            return Err("configuration-changed");
        }
        if let Some(preset) = replacement {
            if let Some(saved) = self.presets.iter_mut().find(|p| p.id == expected.id) {
                saved.preset = preset;
            } else {
                self.presets.push(crate::preset::SavedPreset {
                    id: expected.id,
                    preset,
                });
            }
        } else {
            self.presets.retain(|p| p.id != expected.id);
            if crate::preset::is_builtin(expected.id) {
                self.deleted_builtins.insert(expected.id);
            }
            if self.active_preset_id == Some(expected.id) {
                self.active_preset_id = None;
            }
        }
        Ok(())
    }
    pub fn primary(&self) -> Result<Connection, &'static str> {
        let id = self
            .default_connection_id
            .ok_or("primary-provider-required")?;
        self.connections
            .iter()
            .find(|c| c.id == id)
            .cloned()
            .ok_or("connection-unavailable")
    }
}
impl Config {
    pub fn canonical_url(&self) -> Result<String, &'static str> {
        Ok(url::Url::parse(&self.base_url)
            .map_err(|_| "invalid-configuration")?
            .to_string()
            .trim_end_matches('/')
            .into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> Config {
        Config {
            base_url: "http://127.0.0.1:11434/v1".into(),
            model: "local".into(),
            requires_api_key: false,
            max_output_tokens: 512,
            temperature: 0.7,
            thinking: false,
            request_timeout_seconds: 90,
        }
    }
    #[test]
    fn request_duration_is_configurable_within_the_host_ceiling() {
        let mut c = config();
        assert_eq!(c.request_timeout_seconds, 90);
        for seconds in [1, 90, 300] {
            c.request_timeout_seconds = seconds;
            assert!(c.validate().is_ok());
        }
        for seconds in [0, 301] {
            c.request_timeout_seconds = seconds;
            assert!(c.validate().is_err());
        }
    }
    #[test]
    fn readiness_and_authentication_reject_invalid_key_values() {
        assert!(valid_key("local-test-value"));
        for value in ["", " ", "key\n", "key\0", " key", "key "] {
            assert!(!valid_key(value));
        }
        assert!(!valid_key(&"x".repeat(8193)));
    }
    #[test]
    fn settings_reject_embedded_credentials_and_unsafe_urls() {
        let mut c = config();
        assert!(c.validate().is_ok());
        for url in [
            "https://user:secret@example.com/v1",
            "https://example.com/v1?key=secret",
            "https://example.com/v1#secret",
            "http://example.com/v1",
            "https://example.com/\nsecret",
            "https://user%40key@example.com/",
        ] {
            c.base_url = url.into();
            assert!(c.validate().is_err(), "{url}");
        }
        c = config();
        c.max_output_tokens = 0;
        assert!(c.validate().is_err());
        for limit in [4097, 8192, crate::preset::MAX_TOKENS] {
            c.max_output_tokens = limit;
            assert!(c.validate().is_ok());
        }
        c.max_output_tokens = crate::preset::MAX_TOKENS + 1;
        assert!(c.validate().is_err());
    }
}

#[cfg(test)]
mod catalog_tests {
    use super::*;
    fn entry() -> Connection {
        Connection {
            id: uuid::Uuid::from_u128(1),
            local_only: false,
            label: "Local".into(),
            template: Template::Ollama,
            config: Config {
                base_url: "http://127.0.0.1:11434/v1".into(),
                model: "local".into(),
                requires_api_key: false,
                max_output_tokens: 1024,
                temperature: 0.7,
                thinking: false,
                request_timeout_seconds: 90,
            },
        }
    }
    #[test]
    fn world_follows_shared_primary_across_changes_despite_local_fallback() {
        let first = entry();
        let mut second = first.clone();
        second.id = uuid::Uuid::from_u128(2);
        let mut local = first.clone();
        local.id = uuid::Uuid::from_u128(3);
        local.local_only = true;
        let scoped = Catalog {
            default_connection_id: Some(local.id),
            connections: vec![local.clone()],
            ..Default::default()
        };
        let mut shared = Catalog {
            connections: vec![first.clone(), second.clone()],
            ..Default::default()
        };
        for id in [first.id, second.id] {
            shared.default_connection_id = Some(id);
            let catalog = Catalog::visible(shared.clone(), scoped.clone(), true);
            assert_eq!(catalog.primary().unwrap().id, id);
            let pinned = crate::generation::Choice {
                connection_id: Some(local.id),
                model: None,
            };
            assert_eq!(
                crate::generation::resolve(&catalog, None, Some(&pinned))
                    .unwrap()
                    .id,
                local.id
            );
        }
    }
    #[test]
    fn primary_tracks_model_edits_and_never_falls_back_after_deletion() {
        let entry = entry();
        let mut catalog = Catalog {
            connections: vec![entry.clone()],
            default_connection_id: Some(entry.id),
            ..Default::default()
        };
        assert_eq!(catalog.primary().unwrap(), entry);
        catalog.connections[0].config.model = "updated".into();
        assert_eq!(catalog.primary().unwrap().config.model, "updated");
        catalog.connections.clear();
        assert_eq!(catalog.primary(), Err("connection-unavailable"));
        catalog.default_connection_id = None;
        catalog.connections.push(entry);
        assert_eq!(catalog.primary(), Err("primary-provider-required"));
    }
    #[test]
    fn a_missing_default_is_readable_without_picking_an_arbitrary_connection() {
        let catalog: Catalog = serde_json::from_value(json!({"connections":[entry()]})).unwrap();
        assert_eq!(catalog.primary(), Err("primary-provider-required"));
    }
    #[test]
    fn catalog_rejects_duplicate_ids_overquota_and_bad_label_or_configuration() {
        let entry = entry();
        assert!(
            Catalog {
                connections: vec![entry.clone()],
                default_connection_id: None,
                ..Default::default()
            }
            .validate()
            .is_ok()
        );
        assert!(
            Catalog {
                connections: vec![entry.clone(), entry.clone()],
                default_connection_id: None,
                ..Default::default()
            }
            .validate()
            .is_err()
        );
        assert!(
            Catalog {
                connections: vec![entry.clone(); 17],
                default_connection_id: None,
                ..Default::default()
            }
            .validate()
            .is_err()
        );
        let mut bad = entry;
        bad.label = " ".into();
        assert!(bad.validate().is_err());
        bad.label = "valid".into();
        bad.config.base_url = "https://user:secret@example.com".into();
        assert!(bad.validate().is_err());
    }
}

#[cfg(test)]
mod canonical_request_tests {
    use super::*;
    #[test]
    fn request_uses_the_canonical_base() {
        let c = Config {
            base_url: "http://127.0.0.1:11434/v1 ".into(),
            model: "local".into(),
            requires_api_key: false,
            max_output_tokens: 1024,
            temperature: 0.7,
            thinking: false,
            request_timeout_seconds: 90,
        };
        c.validate().unwrap();
        assert_eq!(
            c.connection().chat_completions_url().unwrap(),
            format!("{}/chat/completions", c.canonical_url().unwrap())
        );
        let mut default_port = c.clone();
        default_port.base_url = "http://127.0.0.1:80/v1 ".into();
        default_port.validate().unwrap();
        assert_eq!(
            default_port.connection().chat_completions_url().unwrap(),
            "http://127.0.0.1/v1/chat/completions"
        );
        let mut padded = c;
        padded.base_url = format!("http://127.0.0.1:11434/v1{}", " ".repeat(2048));
        assert!(padded.validate().is_err());
    }
}

#[cfg(test)]
mod catalog_wire_budget_tests {
    use super::*;
    #[test]
    fn shared_catalog_reserves_transport_space_for_settings_metadata() {
        let catalog = Catalog {
            connections: (1..=16)
                .map(|i| Connection {
                    id: uuid::Uuid::from_u128(i),
                    local_only: false,
                    label: "\u{0000}".repeat(128),
                    template: Template::OpenaiCompatible,
                    config: Config {
                        base_url: format!("https://example.com/{}", "a".repeat(1950)),
                        model: "\u{0000}".repeat(160),
                        requires_api_key: false,
                        max_output_tokens: 1024,
                        temperature: 0.7,
                        thinking: false,
                        request_timeout_seconds: 90,
                    },
                })
                .collect(),
            default_connection_id: None,
            ..Default::default()
        };
        for entry in &catalog.connections {
            entry.validate().unwrap();
        }
        assert!(serde_json::to_vec(&catalog).unwrap().len() > 60 * 1024);
        assert_eq!(catalog.validate(), Err("limit-exceeded"));
    }
}

#[cfg(test)]
mod thinking_tests {
    use super::*;
    #[test]
    fn ollama_off_is_explicit_and_other_templates_keep_their_protocol_defaults() {
        let mut connection:Connection=serde_json::from_value(json!({"id":"00000000-0000-4000-8000-000000000001","localOnly":false,"label":"Local","template":"ollama","config":{"baseUrl":"http://127.0.0.1:11434/v1","model":"local","requiresApiKey":false,"maxOutputTokens":1024,"temperature":0.7}})).unwrap();
        let request = rintawa_inference_contracts::InferenceRequest::Generate {
            model: None,
            messages: vec![rintawa_inference_contracts::InferenceMessage {
                role: rintawa_inference_contracts::InferenceRole::User,
                content: "Hello".into(),
            }],
            max_output_tokens: Some(1024),
            temperature: Some(0.7),
            response_schema: None,
        };
        let read = |c: &Connection| {
            serde_json::from_slice::<serde_json::Value>(&c.generation_body(&request).unwrap())
                .unwrap()
        };
        assert_eq!(read(&connection)["reasoning_effort"], "none");
        connection.config.thinking = true;
        assert!(read(&connection).get("reasoning_effort").is_none());
        connection.template = Template::OpenaiCompatible;
        connection.config.thinking = false;
        assert!(read(&connection).get("reasoning_effort").is_none());
    }

    #[test]
    fn short_bothub_flash_requests_reserve_the_budget_for_visible_output() {
        let mut connection:Connection=serde_json::from_value(json!({"id":"00000000-0000-4000-8000-000000000001","localOnly":false,"label":"Flash","template":"openai-compatible","config":{"baseUrl":"https://bothub.chat/api/v2/openai/v1/","model":"deepseek-v4.1-flash","requiresApiKey":true,"maxOutputTokens":1024,"temperature":0.7}})).unwrap();
        let read = |c: &Connection, cap, structured: bool, model: Option<&str>| {
            let request = InferenceRequest::Generate {
                model: model.map(str::to_owned),
                messages: vec![rintawa_inference_contracts::InferenceMessage {
                    role: rintawa_inference_contracts::InferenceRole::User,
                    content: "JSON".into(),
                }],
                max_output_tokens: Some(cap),
                temperature: None,
                response_schema: structured.then(|| json!({"type":"object","properties":{}})),
            };
            let body: serde_json::Value =
                serde_json::from_slice(&c.generation_body(&request).unwrap()).unwrap();
            assert_eq!(body["max_completion_tokens"], cap);
            body["reasoning_effort"].clone()
        };
        assert_eq!(read(&connection, 1024, true, None), "none");
        assert_eq!(read(&connection, 1024, false, None), "none");
        assert!(read(&connection, 4096, true, None).is_null());
        assert!(read(&connection, 1024, true, Some("deepseek-chat")).is_null());
        connection.config.thinking = true;
        assert!(read(&connection, 1024, true, None).is_null());
        connection.config.thinking = false;
        connection.config.base_url = "https://example.org/v1".into();
        assert!(read(&connection, 1024, true, None).is_null());
    }
}
