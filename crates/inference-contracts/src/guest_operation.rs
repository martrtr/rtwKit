//! Cooperative, owner-pinned inference over the generic execution-call contract.
use crate::wasm::rintawa::engine::{host, runtime_context, transport};
type Result<T> = std::result::Result<T, &'static str>;
use serde_json::{Value, json};
pub struct Inference {
    owner: runtime_context::Principal,
    run_id: uuid::Uuid,
    query: Option<u64>,
    token: Option<String>,
    step: u8,
    messages: Value,
    max_output_bytes: usize,
    result: Option<Result<String>>,
    deadline: u64,
    cleanup_deadline: u64,
    observed: String,
    cursor: Option<String>,
}
impl Drop for Inference {
    fn drop(&mut self) {
        if let Some(q) = self.query.take() {
            crate::wasm::queries::close(q);
        }
    }
}
impl Inference {
    pub fn with_limit(messages: Value, max_output_bytes: usize) -> Result<Self> {
        if max_output_bytes == 0 || max_output_bytes > 16 * 1024 {
            return Err("invalid-request");
        }
        let ps = runtime_context::selected_providers("rintawa.inference.text", 1)
            .map_err(|_| "inference-unavailable")?;
        if ps.len() != 1 {
            return Err("inference-unavailable");
        }
        let now = host::monotonic_millis().map_err(|_| "unavailable")?;
        let random: [u8; 16] = host::random_bytes(16)
            .map_err(|_| "unavailable")?
            .try_into()
            .map_err(|_| "unavailable")?;
        Ok(Self {
            owner: ps.into_iter().next().unwrap(),
            run_id: uuid::Uuid::from_bytes(random),
            query: None,
            token: None,
            step: 0,
            messages,
            max_output_bytes,
            result: None,
            deadline: now.saturating_add(120_000),
            cleanup_deadline: now.saturating_add(130_000),
            observed: String::new(),
            cursor: None,
        })
    }
    fn query(&mut self, call: Value) -> Result<Option<Value>> {
        if self.query.is_none() {
            if !crate::wasm::queries::flush() {
                return Ok(None);
            }
            match transport::begin_query_peer(
                rintawa_execution_contracts::CALL,
                &serde_json::to_vec(&call).map_err(|_| "invalid-request")?,
                &self.owner,
            ) {
                Ok(handle) => self.query = Some(handle),
                Err(transport::Error::Unavailable | transport::Error::LimitExceeded) => {
                    return Ok(None);
                }
                Err(_) => return Err("inference-unavailable"),
            }
            return Ok(None);
        }
        let q = self.query.unwrap();
        let rows = match transport::poll_query(q) {
            Ok(None) => return Ok(None),
            Ok(Some(r)) => r,
            Err(_) => {
                crate::wasm::queries::close(q);
                self.query = None;
                return Err("inference-unavailable");
            }
        };
        crate::wasm::queries::close(q);
        self.query = None;
        if rows.is_empty() {
            return Err("inference-unavailable");
        }
        if rows.len() != 1 || rows[0].len() > 64 * 1024 {
            return Err("invalid-inference-response");
        }
        let v: Value = rintawa_execution_contracts::decode(&rows[0])
            .map_err(|_| "invalid-inference-response")?;
        if v["ok"] != true {
            if v["error"]["code"] == "invalid-operation" && self.step >= 2 {
                return Ok(Value::Null.into());
            }
            return Err(
                if matches!(
                    v["error"]["code"].as_str(),
                    Some("unavailable" | "limit-exceeded" | "queue-full")
                ) {
                    "inference-unavailable"
                } else {
                    "inference-operation-rejected"
                },
            );
        }
        let value = v["value"].clone();
        if self.step < 2 {
            let reply: rintawa_execution_contracts::ProviderReply =
                serde_json::from_value(value.clone()).map_err(|_| "invalid-inference-response")?;
            reply.validate().map_err(|_| "invalid-inference-response")?;
            if reply.output_schema != rintawa_execution_contracts::context::INFERENCE {
                return Err("invalid-inference-response");
            }
            if self.step == 0 && reply.status != rintawa_execution_contracts::Status::Pending {
                return Err("inference-operation-rejected");
            }
        }
        Ok(Some(value))
    }
    pub fn poll(&mut self, cancelled: bool) -> Option<Result<String>> {
        let Ok(now) = host::monotonic_millis() else {
            return None;
        };
        if now >= self.cleanup_deadline {
            return Some(Err("inference-cleanup-timeout"));
        }
        let cancel = cancelled || now >= self.deadline;
        if cancel && self.result.is_none() {
            self.result = Some(Err(if cancelled {
                "cancelled"
            } else {
                "inference-timeout"
            }));
        }
        if self.step == 0 && self.query.is_none() && cancel {
            return self.result.take();
        }
        if self.step == 1 && cancel && self.query.is_none() {
            self.step = 2;
        }
        let call = match self.step {
            0 => {
                json!({"method":"invoke","runId":self.run_id,"callId":"inference","operation":"generate",
                    "inputSchema":rintawa_execution_contracts::context::INFERENCE_INPUT,
                    "input":{"messages":self.messages,"modelChoice":null}})
            }
            1 => json!({"method":"status","operation":self.token,"after":null}),
            2 => json!({"method":"cancel","operation":self.token,"after":self.cursor}),
            _ => json!({"method":"release","operation":self.token}),
        };
        let value = match self.query(call) {
            Ok(None) => return None,
            Ok(Some(v)) => v,
            Err(e) => {
                // Retrying status or cleanup never starts another paid inference.
                // Never retry begin: an absent acknowledgement is ambiguous.
                if e == "inference-unavailable" && self.token.is_some() {
                    return None;
                }
                self.result = Some(Err(e));
                if self.token.is_none() {
                    return self.result.take();
                }
                self.step = if self.step >= 2 { 3 } else { 2 };
                return None;
            }
        };
        match self.step {
            0 => {
                let Some(t) = value["operation"].as_str().filter(|t| t.len() == 43) else {
                    return Some(Err("inference-outcome-unknown"));
                };
                if value["status"] != "pending" {
                    return Some(Err("invalid-inference-response"));
                }
                self.token = Some(t.into());
                self.messages = Value::Null;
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
                        self.result = Some(Err("invalid-inference-response"));
                        self.step = 2;
                        return None;
                    }
                    let (text, next) = (text.unwrap(), next.unwrap());
                    self.observed = text.into();
                    self.cursor = Some(next.into());
                }
                Some("completed") if cancel => {
                    self.step = 3;
                }
                Some("completed") => {
                    self.result = Some(
                        value["value"]["text"]
                            .as_str()
                            .filter(|s| s.len() <= self.max_output_bytes)
                            .map(str::to_owned)
                            .ok_or("invalid-appraisal"),
                    );
                    self.step = 3;
                }
                Some("failed" | "cancelled" | "partial" | "unknown") => {
                    self.result = Some(Err("analysis-failed"));
                    self.step = 3;
                }
                _ => {
                    self.result = Some(Err("invalid-inference-response"));
                    self.step = 2;
                }
            },
            2 => {
                self.step = 3;
            }
            _ => {
                self.token = None;
                return Some(self.result.take().unwrap_or(Err("analysis-failed")));
            }
        }
        None
    }
}
