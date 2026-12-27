//! Preserve the provider's known outcome when consuming a bounded text analysis.
use rintawa_execution_contracts::{Failure, Outcome, ProviderReply, Status};

/// Input schema of the text inference operation.
pub const INFERENCE_INPUT: &str = "rintawa.inference.request@3";
/// Output schema of the text inference operation.
pub const INFERENCE: &str = "rintawa.inference.result@1";
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Wire input for generation, distinct from the downstream model adapter.
/// A missing preset revision leaves the choice open. Explicit null pins no preset.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GenerationInput {
    /// Inline prompt, exclusive with the resource below.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<Vec<crate::InferenceMessage>>,
    /// A temporary Host resource for a larger prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages_resource: Option<PromptResource>,
    /// Optional optimistic concurrency check.
    #[serde(
        default,
        deserialize_with = "present_optional_revision",
        skip_serializing_if = "Option::is_none"
    )]
    pub preset_revision: Option<Option<String>>,
    /// Null follows the provider's default.
    #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
    pub model_choice: Option<crate::ModelChoice>,
    /// Null follows the configured token ceiling.
    #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
    pub max_output_tokens: Option<u32>,
    /// Null requests text, otherwise a bounded object schema.
    #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
    pub response_schema: Option<Value>,
}

/// A reference only. The Host still enforces resource ownership and access.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PromptResource {
    /// Host-issued resource ID.
    pub id: String,
    /// Canonical decimal UTF-8 byte count.
    pub size: String,
    /// Must be application/json.
    pub media_type: String,
    /// Must be null or absent.
    pub name: Option<String>,
}
fn present_optional_revision<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Ok(Some(Option::<String>::deserialize(d)?))
}

impl GenerationInput {
    /// Validate before acquiring a resource, reading a credential or sending a request.
    /// The provider must also enforce its own limits on the resolved prompt.
    pub fn validate(&self) -> Result<(), &'static str> {
        match (&self.messages, &self.messages_resource) {
            (Some(messages), None) => {
                crate::validate_messages(messages).map_err(|_| "invalid-request")?
            }
            (None, Some(resource)) => {
                resource.byte_count()?;
            }
            _ => return Err("invalid-request"),
        }
        if self
            .model_choice
            .as_ref()
            .is_some_and(|choice| !choice.valid())
        {
            return Err("invalid-model");
        }
        if self
            .max_output_tokens
            .is_some_and(|n| n == 0 || n > i32::MAX as u32)
        {
            return Err("invalid-output-token-limit");
        }
        if let Some(schema) = &self.response_schema {
            crate::validate_response_schema(schema).map_err(|_| "invalid-response-schema")?;
        }
        Ok(())
    }
}

impl PromptResource {
    /// Check the wire metadata before a provider takes the temporary resource.
    pub fn byte_count(&self) -> Result<u64, &'static str> {
        rintawa_execution_contracts::decimal(&self.size)
            .filter(|size| {
                (1..=crate::MAX_PROMPT_RESOURCE_BYTES as u64).contains(size)
                    && !self.id.is_empty()
                    && self.media_type == "application/json"
                    && self.name.is_none()
            })
            .ok_or("invalid-resource")
    }
}

/// Explicit inference admission capability, selected by the caller's owner grant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GenerationClass {
    /// User-facing response or explicitly requested analysis.
    Interactive,
    /// Noncritical automatic observation, allowed to defer before admission.
    Background,
}
impl GenerationClass {
    /// The exact operation contract shared by clients and independent owners.
    pub const fn signature(self) -> rintawa_execution_contracts::Signature<'static> {
        rintawa_execution_contracts::Signature {
            operation: self.operation(),
            input_schema: INFERENCE_INPUT,
            output_schema: INFERENCE,
            effect: rintawa_execution_contracts::Effect::Effect,
        }
    }

    /// Operation within the existing execution-call inference descriptor.
    pub const fn operation(self) -> &'static str {
        match self {
            Self::Interactive => "generate",
            Self::Background => "generate-background",
        }
    }
}
/// Only this exact terminal zero-effect response authorizes a background
/// consumer to defer and try the same logical admission later.
pub fn background_deferral(reply: &ProviderReply) -> Option<u64> {
    if reply.validate().is_err()
        || reply.output_schema != INFERENCE
        || reply.status != Status::Failed
        || reply.operation.is_some()
        || !reply.receipt.is_null()
        || !reply.value.is_null()
        || !reply.progress.is_empty()
        || reply.next.is_some()
    {
        return None;
    }
    let failure = reply.error.as_ref()?;
    if failure.outcome != Outcome::NotStarted {
        return None;
    }
    match failure.code.as_str() {
        "background-deferred" => Some(500),
        "provider-cooldown" => Some(1000),
        _ => None,
    }
}

/// Host-supported upper bound on one inference HTTP request, including streaming.
pub const MAX_REQUEST_TIMEOUT_MILLIS: u32 = 300_000;

/// Terminal analysis failure with the provider's known effect outcome.
#[derive(Debug)]
pub struct AnalysisFailure {
    /// Stable error identifier.
    pub code: String,
    /// Known outcome of the admitted work.
    pub outcome: Outcome,
    /// Provider-supplied effect receipt.
    pub receipt: Value,
}
impl AnalysisFailure {
    /// An observation failure with no proof of the provider outcome.
    pub fn unknown(code: &str) -> Self {
        Self {
            code: code.into(),
            outcome: Outcome::Unknown,
            receipt: Value::Null,
        }
    }
    /// Forward this failure as another execution operation result.
    pub fn into_reply(self, schema: &str) -> ProviderReply {
        ProviderReply {
            status: if self.outcome == Outcome::Unknown {
                Status::Unknown
            } else {
                Status::Failed
            },
            operation: None,
            output_schema: schema.into(),
            value: Value::Null,
            error: Some(Failure {
                code: self.code,
                outcome: self.outcome,
            }),
            receipt: self.receipt,
            progress: vec![],
            next: None,
        }
    }
}
/// Validate a terminal inference reply, retaining its failure and receipt.
/// A completion observed after cancellation does not become a successful text result.
pub fn terminal_analysis(
    reply: ProviderReply,
    maximum: usize,
    cancelled: bool,
) -> Result<String, AnalysisFailure> {
    if reply.validate().is_err()
        || reply.output_schema != INFERENCE
        || reply.status == Status::Pending
    {
        return Err(AnalysisFailure::unknown("invalid-inference-response"));
    }
    if reply.status != Status::Completed {
        let error = reply.error.unwrap_or(Failure {
            code: "invalid-inference-response".into(),
            outcome: Outcome::Unknown,
        });
        return Err(AnalysisFailure {
            code: error.code,
            outcome: error.outcome,
            receipt: reply.receipt,
        });
    }
    if cancelled {
        return Err(AnalysisFailure {
            code: "cancelled".into(),
            outcome: Outcome::Partial,
            receipt: reply.receipt,
        });
    }
    reply.value["text"]
        .as_str()
        .filter(|text| text.len() <= maximum)
        .map(str::to_owned)
        .ok_or(AnalysisFailure {
            code: "analysis-response-too-large".into(),
            outcome: Outcome::Partial,
            receipt: reply.receipt,
        })
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn independent_provider_can_read_the_wire_request_without_stock_provider_types() {
        let mut request = serde_json::json!({"messages":[{"role":"user","content":"Hello"}],
            "modelChoice":null,"responseSchema":null,"maxOutputTokens":null});
        for revision in [None, Some(Value::Null), Some(Value::String("rev".into()))] {
            if let Some(revision) = revision {
                request["presetRevision"] = revision;
            }
            let input: GenerationInput = serde_json::from_value(request.clone()).unwrap();
            input.validate().unwrap();
            assert_eq!(serde_json::to_value(input).unwrap(), request);
        }
        request["messagesResource"] =
            serde_json::json!({"id":"sample","size":"10","mediaType":"application/json"});
        assert!(
            serde_json::from_value::<GenerationInput>(request.clone())
                .unwrap()
                .validate()
                .is_err()
        );
        request.as_object_mut().unwrap().remove("messages");
        serde_json::from_value::<GenerationInput>(request.clone())
            .unwrap()
            .validate()
            .unwrap();
        request["unrecognizedConstraint"] = Value::Bool(true);
        assert!(serde_json::from_value::<GenerationInput>(request).is_err());
    }

    #[test]
    fn extra_diagnostics_do_not_change_terminal_analysis() {
        let reply =
            ProviderReply::completed(INFERENCE, serde_json::json!({"text":"OK"}), Value::Null);
        let mut data = serde_json::to_value(reply).unwrap();
        data["diagnostic"] = serde_json::json!({"latency":13});
        assert_eq!(
            terminal_analysis(serde_json::from_value(data).unwrap(), 32, false).unwrap(),
            "OK"
        );
    }
    #[test]
    fn known_provider_rejection_keeps_cause_outcome_and_receipt() {
        for (code, outcome) in [
            ("http-status-429", Outcome::Partial),
            ("access-denied", Outcome::NotStarted),
            ("output-token-limit", Outcome::Partial),
            ("http-timeout", Outcome::Partial),
        ] {
            let reply = AnalysisFailure {
                code: code.into(),
                outcome,
                receipt: json!({"submitted":true}),
            }
            .into_reply(INFERENCE);
            let failure = terminal_analysis(reply, 2048, false).unwrap_err();
            assert_eq!(failure.code, code);
            assert_eq!(failure.outcome, outcome);
            assert_eq!(failure.receipt, json!({"submitted":true}));
        }
    }
    #[test]
    fn lost_acknowledgement_remains_unknown() {
        assert_eq!(
            AnalysisFailure::unknown("inference-unavailable")
                .into_reply(INFERENCE)
                .status,
            Status::Unknown
        );
    }
    #[test]
    fn immediate_completion_after_cancel_retains_receipt_without_returning_text() {
        let receipt = json!({"completed":true});
        let reply = ProviderReply::completed(
            INFERENCE,
            json!({"text":"already complete"}),
            receipt.clone(),
        );
        let failure = terminal_analysis(reply, 4096, true).unwrap_err();
        assert_eq!(failure.code, "cancelled");
        assert_eq!(failure.outcome, Outcome::Partial);
        assert_eq!(failure.receipt, receipt);
    }
    #[test]
    fn oversized_completed_analysis_is_a_known_failure() {
        let failure = terminal_analysis(
            ProviderReply::completed(INFERENCE, json!({"text":"long"}), json!({"completed":true})),
            1,
            false,
        )
        .unwrap_err();
        assert_eq!(failure.outcome, Outcome::Partial);
        assert_eq!(failure.code, "analysis-response-too-large");
    }
}

#[cfg(test)]
mod deferral_tests {
    use super::*;
    #[test]
    fn only_explicit_zero_effect_background_deferral_may_retry() {
        let make = |code: &str, outcome: Outcome| ProviderReply {
            status: Status::Failed,
            operation: None,
            output_schema: INFERENCE.into(),
            value: Value::Null,
            error: Some(Failure {
                code: code.into(),
                outcome,
            }),
            receipt: Value::Null,
            progress: vec![],
            next: None,
        };
        assert_eq!(
            background_deferral(&make("background-deferred", Outcome::NotStarted)),
            Some(500)
        );
        assert_eq!(
            background_deferral(&make("provider-cooldown", Outcome::NotStarted)),
            Some(1000)
        );
        for outcome in [Outcome::Unknown, Outcome::Partial] {
            assert_eq!(
                background_deferral(&make("background-deferred", outcome)),
                None
            );
        }
        assert_eq!(
            background_deferral(&make("http-status-429", Outcome::NotStarted)),
            None
        );
        let mut admitted = make("background-deferred", Outcome::NotStarted);
        admitted.receipt = serde_json::json!({"submitted":true});
        assert_eq!(background_deferral(&admitted), None);
    }
}
