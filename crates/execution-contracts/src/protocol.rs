use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ExecutionRequest {
    Describe,
    Begin {
        operation: String,
        #[serde(deserialize_with = "crate::codec::canonical_uuid")]
        profile_id: Uuid,
        input_schema: String,
        input: Value,
    },
    Recover {
        operation: String,
    },
    Status {
        operation: String,
        #[serde(deserialize_with = "crate::required_option")]
        after: Option<String>,
    },
    Cancel {
        operation: String,
    },
    Release {
        operation: String,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyRequest {
    pub method: String,
    #[serde(deserialize_with = "crate::codec::canonical_uuid")]
    pub run_id: Uuid,
    pub sequence: String,
    pub input_schema: String,
    pub input: Value,
    pub continuation: Value,
    pub results: Vec<CallResult>,
    pub budget: Budget,
    pub stop_requested: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Budget {
    pub steps_left: u32,
    pub batch_limit: u32,
    pub retained_bytes_left: u32,
    pub millis_left: u32,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyReply {
    pub continuation: Value,
    pub next: Next,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Next {
    Finish {
        schema: String,
        value: Value,
    },
    Fail {
        code: String,
    },
    /// Validate one pinned descriptor without invoking the owner. Input must be null.
    Check {
        call: PlannedCall,
    },
    Calls {
        calls: Vec<PlannedCall>,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlannedCall {
    pub id: String,
    pub binding: String,
    pub operation: String,
    pub input_schema: String,
    pub input: Value,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Pending,
    Completed,
    Failed,
    Cancelled,
    Partial,
    Unknown,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Outcome {
    NotStarted,
    Partial,
    Unknown,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub code: String,
    pub outcome: Outcome,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallResult {
    pub id: String,
    pub status: Status,
    pub output_schema: String,
    pub value: Value,
    #[serde(deserialize_with = "crate::required_option")]
    pub error: Option<Failure>,
    pub receipt: Value,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub sequence: String,
    pub call_id: String,
    pub kind: String,
    pub schema: String,
    pub value: Value,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub status: Status,
    pub progress: Vec<Progress>,
    #[serde(deserialize_with = "crate::required_option")]
    pub next: Option<String>,
    pub result: Value,
    #[serde(deserialize_with = "crate::required_option")]
    pub error: Option<Failure>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ProviderRequest {
    Describe,
    Invoke {
        #[serde(deserialize_with = "crate::codec::canonical_uuid")]
        run_id: Uuid,
        call_id: String,
        operation: String,
        input_schema: String,
        input: Value,
    },
    Status {
        operation: String,
        #[serde(deserialize_with = "crate::required_option")]
        after: Option<String>,
    },
    Cancel {
        operation: String,
        #[serde(deserialize_with = "crate::required_option")]
        after: Option<String>,
    },
    Release {
        operation: String,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderReply {
    pub status: Status,
    #[serde(deserialize_with = "crate::required_option")]
    pub operation: Option<String>,
    pub output_schema: String,
    pub value: Value,
    #[serde(deserialize_with = "crate::required_option")]
    pub error: Option<Failure>,
    pub receipt: Value,
    pub progress: Vec<ProviderProgress>,
    #[serde(deserialize_with = "crate::required_option")]
    pub next: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProgress {
    pub kind: String,
    pub schema: String,
    pub value: Value,
}
impl ProviderReply {
    pub fn completed(schema: &str, value: Value, receipt: Value) -> Self {
        Self {
            status: Status::Completed,
            operation: None,
            output_schema: schema.into(),
            value,
            error: None,
            receipt,
            progress: vec![],
            next: None,
        }
    }
    pub fn validate(&self) -> Result<(), &'static str> {
        if !crate::schema(&self.output_schema)
            || self.progress.len() > 32
            || self
                .next
                .as_ref()
                .is_some_and(|s| crate::decimal(s).is_none())
        {
            return Err("invalid-provider-response");
        }
        if self.status == Status::Pending {
            if self
                .operation
                .as_ref()
                .is_none_or(|t| t.is_empty() || t.len() > 256)
                || self.error.is_some()
                || !self.receipt.is_null()
            {
                return Err("invalid-provider-response");
            }
        } else if self.operation.is_some()
            || self.status == Status::Completed && self.error.is_some()
            || matches!(
                self.status,
                Status::Failed | Status::Partial | Status::Unknown | Status::Cancelled
            ) && self.error.is_none()
        {
            return Err("invalid-provider-response");
        }
        if self.status == Status::Unknown
            && self
                .error
                .as_ref()
                .is_none_or(|e| e.outcome != Outcome::Unknown)
            || self.status == Status::Partial
                && self
                    .error
                    .as_ref()
                    .is_none_or(|e| e.outcome == Outcome::NotStarted)
            || self
                .error
                .as_ref()
                .is_some_and(|e| e.code.is_empty() || e.code.len() > 256)
            || self
                .progress
                .iter()
                .any(|p| !crate::identifier(&p.kind) || !crate::schema(&p.schema))
        {
            return Err("invalid-provider-response");
        }
        crate::encode(self)?;
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationDescriptor {
    pub operation: String,
    pub input_schema: String,
    pub output_schema: String,
    pub effect: crate::Effect,
    pub examples: Vec<Value>,
    pub preconditions: Vec<String>,
    pub limits: Value,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Descriptor {
    pub contract: String,
    pub operations: Vec<OperationDescriptor>,
}

/// Exact semantics of one operation. Descriptions are public metadata, not grants.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Signature<'a> {
    pub operation: &'a str,
    pub input_schema: &'a str,
    pub output_schema: &'a str,
    pub effect: crate::Effect,
}
impl OperationDescriptor {
    pub fn signature(&self) -> Signature<'_> {
        Signature {
            operation: &self.operation,
            input_schema: &self.input_schema,
            output_schema: &self.output_schema,
            effect: self.effect,
        }
    }
}
impl Descriptor {
    /// Validate once per received descriptor before looking up any signatures.
    /// Lookup never substitutes a different operation, schema major or effect.
    pub fn index(&self) -> Result<OperationIndex<'_>, &'static str> {
        let mut seen = std::collections::BTreeMap::new();
        if self.contract != "rintawa.execution-call@1"
            || self.operations.is_empty()
            || self.operations.len() > 32
        {
            return Err("invalid-descriptor");
        }
        for op in &self.operations {
            if !crate::identifier(&op.operation)
                || seen.insert(op.operation.as_str(), op).is_some()
                || !crate::schema(&op.input_schema)
                || !crate::schema(&op.output_schema)
                || op.examples.len() > 8
                || op.preconditions.len() > 16
                || op.preconditions.iter().any(|s| s.len() > 512)
                || !op.limits.is_object()
            {
                return Err("invalid-descriptor");
            }
        }
        crate::encode(self)?;
        Ok(OperationIndex(seen))
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        self.index().map(drop)
    }
}

/// Borrowed from one validated description, never shared across activations.
pub struct OperationIndex<'a>(std::collections::BTreeMap<&'a str, &'a OperationDescriptor>);
impl<'a> OperationIndex<'a> {
    pub fn resolve(&self, expected: Signature<'_>) -> Option<&'a OperationDescriptor> {
        self.0
            .get(expected.operation)
            .copied()
            .filter(|op| op.signature() == expected)
    }

    pub fn supports(&self, binding: &crate::CallBinding, operation: &str) -> bool {
        binding.operations.iter().any(|name| name == operation)
            && self
                .resolve(Signature {
                    operation,
                    input_schema: &binding.input_schema,
                    output_schema: &binding.output_schema,
                    effect: binding.effect,
                })
                .is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independently_named_mechanic_accepts_hints_but_not_different_semantics() {
        let bytes = br#"{"contract":"rintawa.execution-call@1","help":"Field guide","operations":[
          {"operation":"sample","inputSchema":"garden.soil@2","outputSchema":"garden.summary@1",
          "effect":"read","examples":[],"limits":{},"preconditions":[],"icon":"sprout"}]}"#;
        let mut descriptor = crate::decode::<Descriptor>(bytes).unwrap();
        let index = descriptor.index().unwrap();
        let expected = Signature {
            operation: "sample",
            input_schema: "garden.soil@2",
            output_schema: "garden.summary@1",
            effect: crate::Effect::Read,
        };
        assert!(index.resolve(expected).is_some());
        assert!(
            index
                .resolve(Signature {
                    input_schema: "garden.soil@1",
                    ..expected
                })
                .is_none()
        );
        assert!(
            index
                .resolve(Signature {
                    output_schema: "garden.summary@2",
                    ..expected
                })
                .is_none()
        );
        assert!(
            index
                .resolve(Signature {
                    effect: crate::Effect::Effect,
                    ..expected
                })
                .is_none()
        );
        descriptor.operations.push(descriptor.operations[0].clone());
        assert!(descriptor.index().is_err());
        assert!(
            crate::decode::<ExecutionRequest>(
                br#"{"method":"cancel","operation":"abc","force":true}"#
            )
            .is_err()
        );
        assert!(
            crate::decode::<Descriptor>(
                br#"{"contract":"rintawa.execution-call@1","operations":[],"hint":1,"hint":2}"#
            )
            .is_err()
        );
    }
    #[test]
    fn execution_begin_requires_exact_operation_and_recover_has_no_mutation_input() {
        assert!(crate::decode::<ExecutionRequest>(br#"{"method":"begin","profileId":"00000000-0000-0000-0000-000000000001","inputSchema":"example@1","input":null}"#).is_err());
        let request = crate::decode::<ExecutionRequest>(br#"{"method":"begin","operation":"x","profileId":"00000000-0000-0000-0000-000000000001","inputSchema":"example@1","input":null}"#).unwrap();
        assert!(matches!(request, ExecutionRequest::Begin { operation, .. } if operation=="x"));
        assert!(
            matches!(crate::decode::<ExecutionRequest>(br#"{"method":"recover","operation":"x"}"#).unwrap(), ExecutionRequest::Recover { operation } if operation=="x")
        );
        assert!(
            crate::decode::<ExecutionRequest>(
                br#"{"method":"recover","operation":"x","input":null}"#
            )
            .is_err()
        );
    }
    #[test]
    fn missing_cursor_and_nullable_fields_are_not_silently_defaulted() {
        assert!(
            crate::decode::<ExecutionRequest>(br#"{"method":"status","operation":"x"}"#).is_err()
        );
        assert!(
            crate::decode::<ExecutionRequest>(
                br#"{"method":"status","operation":"x","after":null}"#
            )
            .is_ok()
        );
        let mut reply = ProviderReply::completed("example.result@1", Value::Null, Value::Null);
        reply.status = Status::Failed;
        assert!(reply.validate().is_err());
        reply.error = Some(Failure {
            code: "failed".into(),
            outcome: Outcome::Unknown,
        });
        reply.validate().unwrap();
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    #[test]
    fn cancelled_or_unknown_does_not_assert_zero_effects_without_evidence() {
        let mut reply = ProviderReply::completed("example.result@1", Value::Null, Value::Null);
        reply.status = Status::Cancelled;
        assert!(reply.validate().is_err());
        reply.error = Some(Failure {
            code: "cancelled".into(),
            outcome: Outcome::Unknown,
        });
        reply.validate().unwrap();
        reply.status = Status::Unknown;
        reply.error.as_mut().unwrap().outcome = Outcome::NotStarted;
        assert!(reply.validate().is_err());
    }
}

#[cfg(test)]
mod cancellation_cursor_tests {
    #[test]
    fn cancel_requires_an_explicit_nullable_observation_boundary() {
        assert!(
            crate::decode::<super::ProviderRequest>(br#"{"method":"cancel","operation":"owned"}"#)
                .is_err()
        );
        assert!(
            crate::decode::<super::ProviderRequest>(
                br#"{"method":"cancel","operation":"owned","after":null}"#
            )
            .is_ok()
        );
        assert!(
            crate::decode::<super::ProviderRequest>(
                br#"{"method":"cancel","operation":"owned","after":"7"}"#
            )
            .is_ok()
        );
    }
}

#[cfg(test)]
mod budget_tests {
    #[test]
    fn policy_budget_requires_the_explicit_batch_limit() {
        assert!(
            crate::decode::<super::Budget>(
                br#"{"stepsLeft":64,"retainedBytesLeft":1048576,"millisLeft":1000}"#
            )
            .is_err()
        );
        assert_eq!(
            crate::decode::<super::Budget>(
                br#"{"stepsLeft":64,"batchLimit":1,"retainedBytesLeft":1048576,"millisLeft":1000}"#
            )
            .unwrap()
            .batch_limit,
            1
        );
    }
}
