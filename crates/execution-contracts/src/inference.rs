//! Preserve the provider's known outcome when consuming a bounded text analysis.
use crate::{Failure, Outcome, ProviderReply, Status, context::INFERENCE};
use serde_json::Value;

/// Explicit inference admission capability, selected by the caller's owner grant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GenerationClass {
    /// User-facing response or explicitly requested analysis.
    Interactive,
    /// Noncritical automatic observation, allowed to defer before admission.
    Background,
}
impl GenerationClass {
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

#[derive(Debug)]
pub struct AnalysisFailure {
    pub code: String,
    pub outcome: Outcome,
    pub receipt: Value,
}
impl AnalysisFailure {
    pub fn unknown(code: &str) -> Self {
        Self {
            code: code.into(),
            outcome: Outcome::Unknown,
            receipt: Value::Null,
        }
    }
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
pub fn terminal_analysis(reply: ProviderReply, maximum: usize) -> Result<String, AnalysisFailure> {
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
            let failure = terminal_analysis(reply, 2048).unwrap_err();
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
    fn oversized_completed_analysis_is_a_known_failure() {
        let failure = terminal_analysis(
            ProviderReply::completed(INFERENCE, json!({"text":"long"}), json!({"completed":true})),
            1,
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
