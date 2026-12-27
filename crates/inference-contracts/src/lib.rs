//! Provider-neutral, versioned request and streamed-result envelopes for text inference.
//!
//! This contract is an ordinary rtwKit service; Core only routes opaque bytes and
//! observer leases. Partial text is provisional and never a canonical WorldEvent.

#![forbid(unsafe_code)]
#![warn(missing_docs, rustdoc::broken_intra_doc_links)]

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

/// Service contract ID consumed by Narrator-like ordinary packages.
pub const INFERENCE_CONTRACT_ID: &str = "rintawa.inference.text";
/// Major version of the text inference service.
pub const INFERENCE_CONTRACT_VERSION: u32 = 2;
/// Maximum encoded prompt messages carried by an ephemeral resource reference.
/// This is separate from the small execution wire envelope and host broker quotas.
pub const MAX_PROMPT_RESOURCE_BYTES: usize = 8 * 1024 * 1024;
/// Maximum number of user-visible model input messages.
pub const MAX_INFERENCE_MESSAGES: usize = 32768;
/// Maximum UTF-8 bytes in one message.
pub const MAX_INFERENCE_CONTENT_BYTES: usize = MAX_PROMPT_RESOURCE_BYTES;
/// Maximum encoded consumer-owned structured response schema.
pub const MAX_RESPONSE_SCHEMA_BYTES: usize = 8 * 1024;
/// Maximum streamed text bytes per request.
pub const MAX_INFERENCE_OUTPUT_BYTES: usize = 256 * 1024;

/// Heuristic prompt token estimate (not a provider tokenizer). ASCII
/// alphanumeric/space runs average four bytes per token; punctuation and
/// non-ASCII Unicode scalars each cost one estimated token.
pub fn estimated_tokens(text: &str) -> usize {
    let mut total = 0usize;
    let mut ascii = 0usize;
    // UTF-8 is valid; continuation bytes don't introduce another scalar.
    // Keep the common ASCII path independent of Unicode decoding.
    for &b in text.as_bytes() {
        if b.is_ascii_alphanumeric() || b == b' ' || b == b'\t' {
            ascii += 1;
        } else if b & 0xc0 != 0x80 {
            total += ascii.div_ceil(4) + 1;
            ascii = 0;
        }
    }
    total + ascii.div_ceil(4)
}

/// A role understood by the neutral text generation contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InferenceRole {
    /// Instructions for the target model.
    System,
    /// Developer-level instructions when supported.
    Developer,
    /// User-authored text.
    User,
    /// Prior generated assistant text.
    Assistant,
}

/// One ordered prompt message, independent of any particular provider's API.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InferenceMessage {
    /// Message author role.
    pub role: InferenceRole,
    /// Plain-text content.
    pub content: String,
}

/// Requests addressed to the inference provider service.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
pub enum InferenceRequest {
    /// Returns model/provider capabilities, without starting work.
    Describe,
    /// Starts one nonblocking provider-owned generation and returns a read-only lease.
    Generate {
        /// Optional exact provider-native model identity (default is provider-configured).
        model: Option<String>,
        /// Ordered prompt messages.
        messages: Vec<InferenceMessage>,
        /// Maximum requested output tokens (provider may impose a smaller cap).
        max_output_tokens: Option<u32>,
        /// Optional sampling temperature (0.0 to 2.0).
        temperature: Option<f32>,
        /// Consumer-owned JSON Schema object requiring structured output; null means text.
        #[serde(deserialize_with = "required_response_schema")]
        response_schema: Option<Value>,
    },
}

fn required_response_schema<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Option::deserialize(deserializer)
}

/// Typed provisional data chunks inside ordered async-operation events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum InferenceChunk {
    /// One UTF-8 text segment, not yet committed as a World message.
    TextDelta {
        /// The new segment.
        text: String,
    },
}

/// Optional usage reported by an inference provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct InferenceUsage {
    /// Input tokens counted by the provider.
    pub input_tokens: u64,
    /// Generated tokens counted by the provider.
    pub output_tokens: u64,
    /// Prompt tokens covered by provider-reported cache; absent means unknown.
    pub cached_input_tokens: Option<u64>,
}

/// Small final summary used as async-operation terminal bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InferenceCompleted {
    /// Exact model identity observed by the provider.
    pub model: String,
    /// Provider-native finish reason, bounded by the decoder.
    pub finish_reason: String,
    /// Provider-reported usage if available.
    pub usage: Option<InferenceUsage>,
}

/// Bounded protocol validation error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum InferenceCodecError {
    /// Payload exceeded a documented limit.
    #[error("inference payload exceeded its size limit")]
    TooLarge,
    /// Malformed or unsupported payload.
    #[error("invalid inference payload")]
    Invalid,
}

/// Validate transport bounds and the root schema kind, not JSON Schema semantics.
/// Unsupported schema dialects are rejected by the provider, never retried as prose.
pub fn validate_response_schema(schema: &Value) -> Result<(), InferenceCodecError> {
    if !schema.is_object() || schema["type"] != "object" {
        return Err(InferenceCodecError::Invalid);
    }
    if serde_json::to_vec(schema)
        .map_err(|_| InferenceCodecError::Invalid)?
        .len()
        > MAX_RESPONSE_SCHEMA_BYTES
    {
        return Err(InferenceCodecError::TooLarge);
    }
    Ok(())
}

impl InferenceRequest {
    /// Validates independent prompt and model bounds before HTTP is started.
    pub fn validate(&self) -> Result<(), InferenceCodecError> {
        let Self::Generate {
            model,
            messages,
            max_output_tokens,
            temperature,
            response_schema,
        } = self
        else {
            return Ok(());
        };
        if model
            .as_ref()
            .is_some_and(|name| name.trim().is_empty() || name.len() > 160)
            || max_output_tokens.is_some_and(|limit| limit == 0 || limit > 2_147_483_647)
            || temperature.is_some_and(|value| !value.is_finite() || !(0.0..=2.0).contains(&value))
        {
            return Err(InferenceCodecError::Invalid);
        }
        if let Some(schema) = response_schema {
            validate_response_schema(schema)?;
        }
        validate_messages(messages)
    }
}

fn validate_messages(messages: &[InferenceMessage]) -> Result<(), InferenceCodecError> {
    if messages.is_empty() || messages.len() > MAX_INFERENCE_MESSAGES {
        return Err(InferenceCodecError::Invalid);
    }
    let mut total = 0usize;
    for message in messages {
        if message.content.is_empty() || message.content.len() > MAX_INFERENCE_CONTENT_BYTES {
            return Err(InferenceCodecError::Invalid);
        }
        total = total.saturating_add(message.content.len());
        if total > MAX_PROMPT_RESOURCE_BYTES {
            return Err(InferenceCodecError::TooLarge);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_estimator_matches_scalar_reference() {
        let source = "ASCII 123\t words. punctuation!!! 中文 русский 🦀 é e\u{301}\n\u{0}";
        fn reference(text: &str) -> usize {
            let (mut count, mut ascii) = (0usize, 0usize);
            for c in text.chars() {
                if c.is_ascii_alphanumeric() || matches!(c, ' ' | '\t') {
                    ascii += 1;
                } else {
                    count += ascii.div_ceil(4) + 1;
                    ascii = 0;
                }
            }
            count + ascii.div_ceil(4)
        }
        for end in source.char_indices().map(|(i, _)| i).chain([source.len()]) {
            assert_eq!(estimated_tokens(&source[..end]), reference(&source[..end]));
        }
    }

    fn valid() -> InferenceRequest {
        InferenceRequest::Generate {
            model: Some(String::from("test-model")),
            messages: vec![InferenceMessage {
                role: InferenceRole::User,
                content: String::from("Hi"),
            }],
            max_output_tokens: Some(64),
            temperature: Some(0.7),
            response_schema: None,
        }
    }

    #[test]
    fn response_schema_requires_bounded_object_root() {
        use serde_json::json;
        assert!(validate_response_schema(&json!({"type":"object","properties":{}})).is_ok());
        for schema in [
            json!(null),
            json!([]),
            json!({"type":"array"}),
            json!({"type":"object","description":"x".repeat(MAX_RESPONSE_SCHEMA_BYTES)}),
        ] {
            assert!(validate_response_schema(&schema).is_err());
        }
        let mut wire = serde_json::to_value(valid()).unwrap();
        wire.as_object_mut().unwrap().remove("response_schema");
        assert!(serde_json::from_value::<InferenceRequest>(wire).is_err());
        let mut request = valid();
        if let InferenceRequest::Generate {
            response_schema, ..
        } = &mut request
        {
            *response_schema = Some(json!({"type":"array"}));
        }
        assert_eq!(request.validate(), Err(InferenceCodecError::Invalid));
    }

    #[test]
    fn should_reject_unbounded_input() {
        let mut wrong = valid();
        if let InferenceRequest::Generate { messages, .. } = &mut wrong {
            messages[0].content = "z".repeat(MAX_INFERENCE_CONTENT_BYTES + 1);
        }
        assert!(wrong.validate().is_err());
    }

    #[test]
    fn should_reject_nonfinite_temperature() {
        let mut request = valid();
        if let InferenceRequest::Generate { temperature, .. } = &mut request {
            *temperature = Some(f32::NAN);
        }
        assert_eq!(request.validate(), Err(InferenceCodecError::Invalid));
    }
}

/// Cooperative client for a selected text inference provider.
#[cfg(target_arch = "wasm32")]
pub mod guest_operation;

/// Text inference operations over the generic execution-call protocol.
pub mod execution;

use uuid::Uuid;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
/// Per-request overrides. Omitted fields follow the selected provider.
pub struct ModelChoice {
    #[serde(default, deserialize_with = "canonical_optional_uuid")]
    /// Stable connection identifier.
    pub connection_id: Option<Uuid>,
    /// Optional explicit model identifier.
    pub model: Option<String>,
}
impl ModelChoice {
    /// Whether the model identifier fits the inference wire contract.
    pub fn valid(&self) -> bool {
        self.model.as_ref().is_none_or(|model| {
            !model.trim().is_empty() && model.len() <= 160 && !model.chars().any(char::is_control)
        })
    }
}
fn canonical_optional_uuid<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Uuid>, D::Error> {
    let s = Option::<String>::deserialize(d)?;
    s.map(|s| {
        s.parse::<Uuid>()
            .ok()
            .filter(|u| u.to_string() == s)
            .ok_or_else(|| serde::de::Error::custom("canonical UUID required"))
    })
    .transpose()
}
