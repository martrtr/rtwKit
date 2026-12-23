use rintawa_inference_contracts::InferenceRole;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preset {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream: Option<bool>,
    pub stops: Vec<String>,
    pub samplers: BTreeMap<String, f64>,
    pub prompts: Vec<Prompt>,
    pub order: Vec<Order>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Prompt {
    pub identifier: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<InferenceRole>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub injection_position: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub injection_depth: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub injection_order: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forbid_overrides: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub injection_trigger: Option<Vec<String>>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    pub character_id: u64,
    pub entries: Vec<OrderEntry>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrderEntry {
    pub identifier: String,
    pub enabled: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SavedPreset {
    pub id: Uuid,
    #[serde(flatten)]
    pub preset: Preset,
}
impl<'de> Deserialize<'de> for SavedPreset {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let mut fields = BTreeMap::<String, serde_json::Value>::deserialize(d)?;
        let raw = fields
            .remove("id")
            .ok_or_else(|| serde::de::Error::missing_field("id"))?;
        let id = serde_json::from_value::<Uuid>(raw).map_err(serde::de::Error::custom)?;
        let preset =
            serde_json::from_value(serde_json::Value::Object(fields.into_iter().collect()))
                .map_err(serde::de::Error::custom)?;
        Ok(Self { id, preset })
    }
}
pub fn builtins() -> &'static [SavedPreset] {
    static PRESETS: std::sync::OnceLock<Vec<SavedPreset>> = std::sync::OnceLock::new();
    PRESETS.get_or_init(|| {
        serde_json::from_str(include_str!("native-tavern-presets.json"))
            .expect("valid bundled presets")
    })
}

pub fn is_builtin(id: Uuid) -> bool {
    builtins().iter().any(|p| p.id == id)
}
pub const MAX_TOKENS: u32 = 2_147_483_647;
fn valid_id(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 256
}
impl Preset {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.name.trim().is_empty()
            || self.name.len() > 256
            || [self.context_tokens, self.response_tokens]
                .into_iter()
                .flatten()
                .any(|n| !(1..=MAX_TOKENS).contains(&n))
            || self.stops.len() > 64
            || self.stops.iter().any(|s| s.len() > 1024)
            || self.prompts.len() > 512
            || self.order.len() > 512
        {
            return Err("invalid-preset");
        }
        if matches!((self.context_tokens,self.response_tokens),(Some(context),Some(response)) if response>=context)
        {
            return Err("invalid-preset-token-budget");
        }
        for (key, n) in &self.samplers {
            let (low, high, integer) = match key.as_str() {
                "temperature" => (0., 2., false),
                "top_p" | "min_p" | "typical_p" | "tfs" | "top_a" | "mirostat_eta" => {
                    (0., 1., false)
                }
                "top_k" | "seed" => (-1., MAX_TOKENS as f64, true),
                "repetition_penalty" => (0., 10., false),
                "repetition_penalty_range" => (0., MAX_TOKENS as f64, true),
                "frequency_penalty" | "presence_penalty" => (-2., 2., false),
                "mirostat_mode" => (0., 2., true),
                "mirostat_tau" => (0., 100., false),
                _ => return Err("invalid-preset"),
            };
            if !n.is_finite() || !(low..=high).contains(n) || (integer && n.fract() != 0.) {
                return Err("invalid-preset");
            }
        }
        let mut ids = HashSet::new();
        for p in &self.prompts {
            if !valid_id(&p.identifier)
                || !ids.insert(&p.identifier)
                || p.name.as_ref().is_some_and(|s| s.len() > 256)
                || p.content.as_ref().is_some_and(|s| s.len() > 131072)
                || p.injection_trigger
                    .as_ref()
                    .is_some_and(|v| v.len() > 32 || v.iter().any(|s| s.len() > 128))
                || [p.injection_depth, p.injection_order, p.injection_position]
                    .into_iter()
                    .flatten()
                    .any(|n| n > MAX_TOKENS)
            {
                return Err("invalid-preset");
            }
        }
        for order in &self.order {
            if order.character_id > 9007199254740991
                || order.entries.len() > 512
                || order.entries.iter().any(|e| !valid_id(&e.identifier))
            {
                return Err("invalid-preset");
            }
        }
        Ok(())
    }
    pub fn apply_body(
        &self,
        body: &mut serde_json::Map<String, serde_json::Value>,
        openrouter: bool,
    ) {
        for key in [
            "temperature",
            "top_p",
            "frequency_penalty",
            "presence_penalty",
            "seed",
        ] {
            if let Some(&n) = self.samplers.get(key) {
                if key == "seed" {
                    if n >= 0. {
                        body.insert(key.into(), serde_json::json!(n as u32));
                    }
                } else {
                    body.insert(key.into(), serde_json::json!(n));
                }
            }
        }
        // OpenRouter documents these additional Chat Completions parameters.
        // Other compatible endpoints (including Ollama /v1) don't promise
        // support. Keep their imported values for editing/export only.
        if openrouter {
            for key in ["top_k", "min_p", "top_a", "repetition_penalty"] {
                if let Some(&n) = self.samplers.get(key) {
                    match key {
                        "top_k" if n >= 0. => {
                            body.insert(key.into(), serde_json::json!(n as u32));
                        }
                        "top_k" => {}
                        "repetition_penalty" if n > 2. => {}
                        _ => {
                            body.insert(key.into(), serde_json::json!(n));
                        }
                    }
                }
            }
        }
        if self.stream == Some(false) {
            body.insert("stream".into(), serde_json::json!(false));
            body.remove("stream_options");
        }
        if !self.stops.is_empty() {
            body.insert("stop".into(), serde_json::json!(self.stops));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn builtin_selection_roundtrips_without_personal_presets() {
        use crate::model::Catalog;
        let mut catalog = Catalog::default();
        assert!(catalog.active_preset().is_none());
        assert_eq!(builtins().len(), 6);
        for builtin in builtins() {
            builtin.preset.validate().unwrap();
            catalog.active_preset_id = Some(builtin.id);
            catalog.validate().unwrap();
            let raw = catalog.encode_partition().unwrap();
            assert!(!raw.contains("presetArchive"));
            let reopened = Catalog::decode_partition(&raw).unwrap();
            assert_eq!(reopened.active_preset(), Some(builtin));
        }
        catalog
            .presets
            .extend([builtins()[0].clone(), builtins()[0].clone()]);
        assert_eq!(catalog.validate(), Err("invalid-preset"));
    }
    fn sample() -> Preset {
        serde_json::from_value(json!({
            "name":"Narrative","contextTokens":1000000,"responseTokens":12000,"stream":false,
            "stops":["END"],"samplers":{"temperature":0.8,"top_p":0.92,"frequency_penalty":0.2,"presence_penalty":0.3,"seed":24,"top_k":20},
            "prompts":[{"identifier":"main","role":"system","content":"A prompt"}],
            "order":[{"characterId":100000,"entries":[{"identifier":"main","enabled":true}]}]
        })).unwrap()
    }
    #[test]
    fn saved_dto_roundtrips_and_rejects_unknown_fields() {
        let saved = SavedPreset {
            id: Uuid::from_u128(1),
            preset: sample(),
        };
        let encoded = serde_json::to_value(&saved).unwrap();
        assert_eq!(encoded["contextTokens"], 1000000);
        assert_eq!(encoded["responseTokens"], 12000);
        assert_eq!(
            serde_json::from_value::<SavedPreset>(encoded.clone()).unwrap(),
            saved
        );
        let mut bad = encoded;
        bad["secret"] = json!("must-not-be-stored");
        assert!(serde_json::from_value::<SavedPreset>(bad).is_err());
    }
    #[test]
    fn completion_reserve_must_leave_room_for_context() {
        let mut preset = sample();
        preset.context_tokens = Some(100);
        preset.response_tokens = Some(100);
        assert_eq!(preset.validate(), Err("invalid-preset-token-budget"));
        preset.response_tokens = Some(101);
        assert_eq!(preset.validate(), Err("invalid-preset-token-budget"));
        preset.response_tokens = Some(99);
        preset.validate().unwrap();
    }
    #[test]
    fn standard_sampler_fields_become_wire_values_only() {
        let preset = sample();
        preset.validate().unwrap();
        let mut body =
            json!({"temperature":0.1,"stream":true,"stream_options":{"include_usage":true}});
        preset.apply_body(body.as_object_mut().unwrap(), false);
        assert_eq!(body["temperature"], 0.8);
        assert_eq!(body["top_p"], 0.92);
        assert_eq!(body["frequency_penalty"], 0.2);
        assert_eq!(body["presence_penalty"], 0.3);
        assert_eq!(body["seed"], 24);
        assert_eq!(body["stop"], json!(["END"]));
        assert_eq!(body["stream"], false);
        assert!(body.get("stream_options").is_none());
        assert!(body.get("top_k").is_none());
        let mut bad = preset;
        bad.samplers.insert("unknown".into(), 1.);
        assert!(bad.validate().is_err());
    }
    #[test]
    fn extra_sampler_fields_only_sent_to_documented_endpoint() {
        use crate::model::{Config, Connection, Template};
        use rintawa_inference_contracts::{InferenceMessage, InferenceRequest, InferenceRole};
        let mut connection = Connection {
            id: Uuid::from_u128(1),
            local_only: false,
            label: "Test".into(),
            template: Template::OpenaiCompatible,
            config: Config {
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "test".into(),
                requires_api_key: false,
                max_output_tokens: 1024,
                temperature: 0.1,
                thinking: true,
                request_timeout_seconds: 90,
            },
        };
        let mut preset = sample();
        preset.samplers.insert("min_p".into(), 0.1);
        preset.samplers.insert("top_a".into(), 0.2);
        preset.samplers.insert("repetition_penalty".into(), 1.2);
        preset.samplers.insert("typical_p".into(), 0.3);
        let request = InferenceRequest::Generate {
            model: None,
            messages: vec![InferenceMessage {
                role: InferenceRole::User,
                content: "test".into(),
            }],
            max_output_tokens: Some(8192),
            temperature: None,
            response_schema: None,
        };
        let read = |connection: &Connection, preset: &Preset| {
            serde_json::from_slice::<serde_json::Value>(
                &connection
                    .generation_body_with_preset(&request, Some(preset))
                    .unwrap(),
            )
            .unwrap()
        };
        let supported = read(&connection, &preset);
        assert_eq!(supported["top_k"], 20);
        assert_eq!(supported["min_p"], 0.1);
        assert_eq!(supported["top_a"], 0.2);
        assert_eq!(supported["repetition_penalty"], 1.2);
        assert!(supported.get("typical_p").is_none());
        preset.samplers.insert("top_k".into(), -1.);
        preset.samplers.insert("repetition_penalty".into(), 3.);
        let unsupported = read(&connection, &preset);
        assert!(unsupported.get("top_k").is_none());
        assert!(unsupported.get("repetition_penalty").is_none());
        connection.config.base_url = "https://openrouter.ai.example.invalid/api/v1".into();
        let unrelated = read(&connection, &preset);
        assert!(unrelated.get("min_p").is_none());
        connection.template = Template::Ollama;
        connection.config.base_url = "http://127.0.0.1:11434/v1".into();
        let ollama = read(&connection, &preset);
        assert!(ollama.get("min_p").is_none());
        assert_eq!(ollama["max_tokens"], 8192);
        assert!(ollama.get("max_completion_tokens").is_none());
        assert_eq!(ollama["top_p"], 0.92);
    }
    #[test]
    fn compressed_library_can_exceed_uncompressed_transport_limit() {
        let presets = (1..=5)
            .map(|i| {
                let mut preset = sample();
                preset.prompts[0].content = Some("Example prompt. ".repeat(1250));
                SavedPreset {
                    id: Uuid::from_u128(i),
                    preset,
                }
            })
            .collect::<Vec<_>>();
        let catalog = crate::model::Catalog {
            presets,
            active_preset_id: Some(Uuid::from_u128(1)),
            ..Default::default()
        };
        assert!(serde_json::to_vec(&catalog).unwrap().len() > 64 * 1024);
        catalog.validate().unwrap();
        let encoded = catalog.encode_partition().unwrap();
        assert!(encoded.len() < 28 * 1024);
        let roundtrip = crate::model::Catalog::decode_partition(&encoded).unwrap();
        assert_eq!(roundtrip, catalog);
        assert_eq!(
            roundtrip.preset_summaries().last().unwrap()["promptCount"],
            1
        );
        assert!(
            roundtrip
                .preset_summaries()
                .last()
                .unwrap()
                .get("prompts")
                .is_none()
        );
        assert!(
            crate::model::Catalog::decode_partition(
                r#"{"connections":[],"presetArchive":"invalid!","activePresetId":null}"#
            )
            .is_err()
        );
    }
    #[test]
    fn preset_applies_to_actual_openai_request_above_old_token_limit() {
        use crate::model::{Config, Connection, Template};
        use rintawa_inference_contracts::{InferenceMessage, InferenceRequest, InferenceRole};
        let connection = Connection {
            id: Uuid::from_u128(1),
            local_only: false,
            label: "Test".into(),
            template: Template::OpenaiCompatible,
            config: Config {
                base_url: "https://example.com/v1".into(),
                model: "test".into(),
                requires_api_key: false,
                max_output_tokens: 1024,
                temperature: 0.1,
                thinking: false,
                request_timeout_seconds: 90,
            },
        };
        let preset = sample();
        let requested = preset.response_tokens.unwrap();
        let request = InferenceRequest::Generate {
            model: None,
            messages: vec![InferenceMessage {
                role: InferenceRole::User,
                content: "test".into(),
            }],
            max_output_tokens: Some(requested),
            temperature: Some(connection.config.temperature),
            response_schema: None,
        };
        let body = serde_json::from_slice::<serde_json::Value>(
            &connection
                .generation_body_with_preset(&request, Some(&preset))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["max_completion_tokens"], 12000);
        assert_eq!(body["temperature"], 0.8);
        assert_eq!(body["stop"], json!(["END"]));
        assert_eq!(body["stream"], false);
    }
    #[test]
    fn actual_provider_builder_accepts_large_valid_prompt() {
        use crate::model::{Config, Connection, Template};
        use rintawa_inference_contracts::{
            InferenceMessage, InferenceRequest, InferenceRole, MAX_PROMPT_RESOURCE_BYTES,
        };
        let content = "story ".repeat(650_000);
        let request = InferenceRequest::Generate {
            model: None,
            messages: vec![
                InferenceMessage {
                    role: InferenceRole::System,
                    content: "A \"quoted\" system instruction. 你好".into(),
                },
                InferenceMessage {
                    role: InferenceRole::User,
                    content: content.clone(),
                },
            ],
            max_output_tokens: Some(16_384),
            temperature: None,
            response_schema: None,
        };
        let connection = Connection {
            id: Uuid::from_u128(1),
            local_only: false,
            label: "Test".into(),
            template: Template::Ollama,
            config: Config {
                base_url: "http://127.0.0.1:11434/v1".into(),
                model: "test".into(),
                requires_api_key: false,
                max_output_tokens: 1024,
                temperature: 0.1,
                thinking: false,
                request_timeout_seconds: 90,
            },
        };
        let body = connection
            .generation_body_with_preset(&request, Some(&sample()))
            .unwrap();
        assert!(body.len() > 3_900_000 && body.len() < MAX_PROMPT_RESOURCE_BYTES);
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["max_tokens"], 16_384);
        assert_eq!(
            body["messages"][0]["content"],
            "A \"quoted\" system instruction. 你好"
        );
        assert_eq!(body["messages"][1]["content"], content);
        assert_eq!(body["temperature"], 0.8);
        assert_eq!(body["stream"], false);
    }
    #[test]
    fn saved_catalog_rejects_dangling_and_duplicate_preset_identities() {
        let saved = SavedPreset {
            id: Uuid::from_u128(1),
            preset: sample(),
        };
        let mut catalog = crate::model::Catalog {
            presets: vec![saved.clone()],
            active_preset_id: Some(saved.id),
            ..Default::default()
        };
        catalog.validate().unwrap();
        assert_eq!(catalog.active_preset(), Some(&saved));
        catalog.active_preset_id = Some(Uuid::from_u128(2));
        assert!(catalog.validate().is_err());
        catalog.active_preset_id = None;
        catalog.presets.push(saved);
        assert!(catalog.validate().is_err());
    }
}
