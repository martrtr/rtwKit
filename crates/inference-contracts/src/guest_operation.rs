//! Cooperative, owner-pinned inference over the generic execution-call contract.
use rintawa_execution_contracts::{
    ProviderRequest,
    guest_call::{CallError, Exchange},
};
use rintawa_guest_sdk::{host, runtime_context};
type Result<T> = std::result::Result<T, &'static str>;
use crate::execution::{AnalysisFailure, terminal_analysis};
use crate::execution::{GenerationClass, GenerationInput};
use serde_json::Value;
/// One cooperative inference operation, pinned to the original provider activation.
pub struct Inference {
    owner: runtime_context::Principal,
    finished: bool,
    class: GenerationClass,
    retry_at: u64,
    run_id: uuid::Uuid,
    query: Option<Exchange>,
    token: Option<String>,
    step: u8,
    input: GenerationInput,
    max_output_bytes: usize,
    result: Option<std::result::Result<String, AnalysisFailure>>,
    deadline: u64,
    cleanup_deadline: u64,
    observed: String,
    cursor: Option<String>,
}
impl Inference {
    /// Select the provider and prepare a bounded request without starting it.
    pub fn with_limit(
        messages: Value,
        max_output_bytes: usize,
        max_output_tokens: Option<u32>,
        response_schema: Option<Value>,
        class: GenerationClass,
    ) -> Result<Self> {
        let mut providers = runtime_context::selected_providers(
            crate::INFERENCE_CONTRACT_ID,
            crate::INFERENCE_CONTRACT_VERSION,
        )
        .map_err(|_| "inference-unavailable")?;
        if providers.len() != 1 {
            return Err("inference-unavailable");
        }
        Self::prepare(
            providers.remove(0),
            messages,
            max_output_bytes,
            max_output_tokens,
            response_schema,
            class,
        )
    }

    /// Use an explicit live implementation instead of the selected role. Its own
    /// operation ACL is still authoritative; lookup alone grants no access.
    pub fn with_provider(
        owner: runtime_context::Principal,
        messages: Value,
        max_output_bytes: usize,
        max_output_tokens: Option<u32>,
        response_schema: Option<Value>,
        class: GenerationClass,
    ) -> Result<Self> {
        let live = runtime_context::resolve_provider(
            crate::INFERENCE_CONTRACT_ID,
            crate::INFERENCE_CONTRACT_VERSION,
            &owner.instance_id,
            &owner.component_id,
        )
        .map_err(|_| "inference-unavailable")?
        .filter(|p| p.activation == owner.activation)
        .ok_or("inference-unavailable")?;
        Self::prepare(
            live,
            messages,
            max_output_bytes,
            max_output_tokens,
            response_schema,
            class,
        )
    }

    fn prepare(
        owner: runtime_context::Principal,
        messages: Value,
        max_output_bytes: usize,
        max_output_tokens: Option<u32>,
        response_schema: Option<Value>,
        class: GenerationClass,
    ) -> Result<Self> {
        if max_output_bytes == 0 || max_output_bytes > rintawa_execution_contracts::MAX_MESSAGE {
            return Err("invalid-request");
        }
        let input = GenerationInput {
            messages: Some(serde_json::from_value(messages).map_err(|_| "invalid-request")?),
            messages_resource: None,
            preset_revision: None,
            model_choice: None,
            max_output_tokens,
            response_schema,
        };
        input.validate()?;
        let now = host::monotonic_millis().map_err(|_| "unavailable")?;
        let random: [u8; 16] = host::random_bytes(16)
            .map_err(|_| "unavailable")?
            .try_into()
            .map_err(|_| "unavailable")?;
        Ok(Self {
            owner,
            input,
            finished: false,
            class,
            retry_at: 0,
            run_id: uuid::Uuid::from_bytes(random),
            query: None,
            token: None,
            step: 0,
            max_output_bytes,
            result: None,
            deadline: now
                .saturating_add(u64::from(crate::execution::MAX_REQUEST_TIMEOUT_MILLIS) + 10_000),
            cleanup_deadline: now
                .saturating_add(u64::from(crate::execution::MAX_REQUEST_TIMEOUT_MILLIS) + 20_000),
            observed: String::new(),
            cursor: None,
        })
    }
    /// Override the connection or model for this operation without changing defaults.
    pub fn with_model_choice(mut self, choice: Option<crate::ModelChoice>) -> Self {
        self.input.model_choice = choice;
        self
    }
    fn request(&self) -> Result<ProviderRequest> {
        let signature = self.class.signature();
        Ok(match self.step {
            0 => ProviderRequest::Invoke {
                run_id: self.run_id,
                call_id: "inference".into(),
                operation: signature.operation.into(),
                input_schema: signature.input_schema.into(),
                input: serde_json::to_value(&self.input).map_err(|_| "invalid-request")?,
            },
            1 | 3 => ProviderRequest::Status {
                operation: self.token.clone().expect("pending operation"),
                after: None,
            },
            2 => ProviderRequest::Cancel {
                operation: self.token.clone().expect("pending operation"),
                after: self.cursor.clone(),
            },
            _ => ProviderRequest::Release {
                operation: self.token.clone().expect("pending operation"),
            },
        })
    }

    fn query(&mut self) -> Result<Option<Value>> {
        let exchange = match self.query.as_mut() {
            Some(exchange) => exchange,
            None => {
                self.query =
                    Exchange::begin(&self.owner, &self.request()?).map_err(
                        |error| match error {
                            CallError::InvalidRequest => "invalid-request",
                            _ => "inference-unavailable",
                        },
                    )?;
                return Ok(None);
            }
        };
        let result = exchange.poll();
        if matches!(&result, Ok(None)) {
            return Ok(None);
        }
        self.query = None;
        let value = match result {
            Ok(Some(value)) => value,
            Ok(None) => unreachable!(),
            Err(CallError::Rejected(code)) if code == "invalid-operation" && self.step >= 4 => {
                return Ok(Some(Value::Null));
            }
            Err(CallError::Rejected(code))
                if matches!(
                    code.as_str(),
                    "unavailable" | "limit-exceeded" | "queue-full"
                ) =>
            {
                return Err("inference-unavailable");
            }
            Err(CallError::Rejected(_)) => return Err("inference-operation-rejected"),
            Err(CallError::Unavailable) => return Err("inference-unavailable"),
            Err(_) => return Err("invalid-inference-response"),
        };
        if self.step < 2 || self.step == 3 {
            let reply: rintawa_execution_contracts::ProviderReply =
                serde_json::from_value(value.clone()).map_err(|_| "invalid-inference-response")?;
            reply.validate().map_err(|_| "invalid-inference-response")?;
            if reply.output_schema != crate::execution::INFERENCE
                || (reply.status == rintawa_execution_contracts::Status::Pending
                    && self.token.is_some()
                    && reply.operation != self.token)
            {
                return Err("invalid-inference-response");
            }
        }
        Ok(Some(value))
    }
    /// Size of the last verified streaming prefix, without exposing partial output.
    pub fn received_bytes(&self) -> usize {
        self.observed.len()
    }

    /// Advance from a task callback until terminal. Continue polling after cancellation
    /// to reconcile and release the provider operation. A terminal result is
    /// emitted once; further polling is inert and never starts another request.
    pub fn poll(
        &mut self,
        cancelled: bool,
    ) -> Option<std::result::Result<String, AnalysisFailure>> {
        if self.finished {
            return None;
        }
        let result = self.advance(cancelled);
        if result.is_some() {
            self.finished = true;
            self.query = None;
        }
        result
    }

    fn advance(&mut self, cancelled: bool) -> Option<std::result::Result<String, AnalysisFailure>> {
        let Ok(now) = host::monotonic_millis() else {
            return None;
        };
        if now >= self.cleanup_deadline {
            return Some(
                self.result
                    .take()
                    .unwrap_or_else(|| Err(AnalysisFailure::unknown("inference-cleanup-timeout"))),
            );
        }
        let cancel = cancelled || now >= self.deadline;
        if cancel && self.result.is_none() {
            self.result = Some(Err(AnalysisFailure {
                code: if cancelled {
                    "cancelled"
                } else {
                    "inference-timeout"
                }
                .into(),
                outcome: if self.step == 0 && self.query.is_none() {
                    rintawa_execution_contracts::Outcome::NotStarted
                } else {
                    rintawa_execution_contracts::Outcome::Unknown
                },
                receipt: Value::Null,
            }));
        }
        if self.step == 0 && self.query.is_none() && cancel {
            return self.result.take();
        }
        if self.step == 0 && self.query.is_none() && now < self.retry_at {
            return None;
        }
        if self.step == 1 && cancel && self.query.is_none() {
            self.step = 2;
        }
        let value = match self.query() {
            Ok(None) => return None,
            Ok(Some(v)) => v,
            Err(e) => {
                // Retrying status or cleanup never starts another paid inference.
                // Never retry begin: an absent acknowledgement is ambiguous.
                if e == "inference-unavailable" && self.token.is_some() {
                    return None;
                }
                if self.step >= 4 && self.result.is_some() {
                    return self.result.take();
                }
                self.result = Some(Err(AnalysisFailure::unknown(e)));
                if self.token.is_none() {
                    return self.result.take();
                }
                self.step = if self.step >= 2 { 4 } else { 2 };
                return None;
            }
        };
        match self.step {
            0 => {
                if value["status"] != "pending" {
                    let reply: rintawa_execution_contracts::ProviderReply =
                        match serde_json::from_value(value) {
                            Ok(reply) => reply,
                            Err(_) => {
                                return Some(Err(AnalysisFailure::unknown(
                                    "invalid-inference-response",
                                )));
                            }
                        };
                    if !cancel
                        && self.class == GenerationClass::Background
                        && let Some(delay) = crate::execution::background_deferral(&reply)
                    {
                        self.retry_at = now.saturating_add(delay);
                        return None;
                    }
                    return Some(terminal_analysis(reply, self.max_output_bytes, cancel));
                }
                let Some(t) = value["operation"].as_str() else {
                    return Some(Err(AnalysisFailure::unknown("inference-outcome-unknown")));
                };
                self.token = Some(t.into());
                self.input.messages = None;
                self.input.response_schema = None;
                self.step = if cancel { 2 } else { 1 };
            }
            1 => match value["status"].as_str() {
                Some("pending") => {
                    let text = value["value"]["text"].as_str();
                    let next = value["next"].as_str();
                    if !matches!((text,next), (Some(text),Some(next))
                        if text.len()<=self.max_output_bytes
                        && text.starts_with(&self.observed)
                        && next==text.len().to_string())
                    {
                        self.result =
                            Some(Err(AnalysisFailure::unknown("invalid-inference-response")));
                        self.step = 2;
                        return None;
                    }
                    let (text, next) = (text.unwrap(), next.unwrap());
                    self.observed = text.into();
                    self.cursor = Some(next.into());
                }
                Some("completed" | "failed" | "cancelled" | "partial" | "unknown") => {
                    self.result = Some(
                        serde_json::from_value(value)
                            .map_err(|_| AnalysisFailure::unknown("invalid-inference-response"))
                            .and_then(|reply| {
                                terminal_analysis(reply, self.max_output_bytes, cancel)
                            }),
                    );
                    self.step = 4;
                }
                _ => {
                    self.result = Some(Err(AnalysisFailure::unknown("invalid-inference-response")));
                    self.step = 2;
                }
            },
            2 => {
                self.step = 3;
            }
            3 => {
                let reply: rintawa_execution_contracts::ProviderReply =
                    match serde_json::from_value(value) {
                        Ok(reply) => reply,
                        Err(_) => {
                            self.result =
                                Some(Err(AnalysisFailure::unknown("invalid-inference-response")));
                            self.step = 4;
                            return None;
                        }
                    };
                if reply.status == rintawa_execution_contracts::Status::Pending {
                    return None;
                }
                self.result = Some(terminal_analysis(reply, self.max_output_bytes, true));
                self.step = 4;
            }
            _ => {
                self.token = None;
                return Some(
                    self.result.take().unwrap_or_else(|| {
                        Err(AnalysisFailure::unknown("missing-analysis-result"))
                    }),
                );
            }
        }
        None
    }
}
