//! Generic context uses the owner's existing paged, private, per-observer reader.
use super::*;
use rintawa_execution_contracts::{self as x, context::*};
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    capture: Value,
    subjects: Vec<Uuid>,
    context_refs: Vec<Uuid>,
    query: Value,
    budget_bytes: u32,
}
#[derive(Clone)]
pub(super) struct Mode {
    input: Input,
    expected: Option<String>,
}
impl Mode {
    pub(super) fn subjects(&self) -> &[Uuid] {
        &self.input.subjects
    }
    pub(super) fn recall_query(&self) -> Result<crate::recall::RecallQuery> {
        crate::recall::RecallQuery::from_projection(&self.input.query)
    }
    pub(super) fn finish(&self, result: Value) -> Value {
        let result = (|| -> Result<Value> {
            if result["status"] != "ready" {
                return Err("memory-context-unavailable");
            }
            let value = &result["value"];
            if let Some(expected) = &self.expected {
                if crate::context::fingerprint(value)? != *expected {
                    return Err("stale-context");
                }
                return Ok(json!({"valid":true}));
            }
            crate::context::contribution(value, &self.input.subjects, self.input.budget_bytes)
        })();
        let reply = match result {
            Ok(value) => x::ProviderReply::completed(CONTEXT, value, Value::Null),
            Err(code) => failed(code),
        };
        serde_json::to_value(reply).unwrap()
    }
}
fn failed(code: &str) -> x::ProviderReply {
    x::ProviderReply {
        status: x::Status::Failed,
        operation: None,
        output_schema: CONTEXT.into(),
        value: Value::Null,
        error: Some(x::Failure {
            code: code.into(),
            outcome: x::Outcome::NotStarted,
        }),
        receipt: Value::Null,
        progress: vec![],
        next: None,
    }
}
fn pending(operation: &str) -> Value {
    json!({"status":"pending","operation":operation,"outputSchema":CONTEXT,"value":null,"error":null,"receipt":null,"progress":[],"next":null})
}
fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    x::decode(&x::encode(v)?)
}
impl State {
    pub(super) fn execution_tick(&mut self) {
        let Some(d) = self.execution_declaration else {
            self.execution_declaration = transport::declare_polled(x::CALL).ok();
            return;
        };
        for _ in 0..4 {
            if !self.replies.flush() {
                break;
            }
            let Ok(Some(q)) = transport::next_query(d) else {
                break;
            };
            let result = self.execution_dispatch(&q.caller, &q.payload);
            if !self.replies.send(q.handle, Some(&response(result))) {
                break;
            }
        }
    }
    fn execution_dispatch(
        &mut self,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value> {
        let who = Caller {
            instance_id: p.instance_id.clone(),
            component_id: p.component_id.clone(),
            activation: p.activation,
        };
        match x::decode::<x::ProviderRequest>(bytes)? {
            x::ProviderRequest::Describe => Ok(
                json!({"contract":"rintawa.execution-call@1","operations":(["collect","revalidate"].map(|operation|json!({"operation":operation,"inputSchema":CONTEXT_INPUT,"outputSchema":CONTEXT,"effect":"read","examples":[],"preconditions":["explicit owner ACL; private observer projections within one scene"],"limits":{"sharedOperations":16,"contextBytes":crate::context::MAX_CONTEXT_BYTES}})))}),
            ),
            x::ProviderRequest::Status { operation, .. } => Ok(self
                .operations
                .status(&operation, &who)
                .map_err(|_| "invalid-operation")?
                .map(|t| t.result.clone())
                .unwrap_or_else(|| pending(&operation))),
            x::ProviderRequest::Cancel { operation, .. }
            | x::ProviderRequest::Release { operation } => {
                // Context reads are side-effect free; close their one outstanding
                // query before retiring. Shared mutation jobs cannot be cancelled
                // through a guessed token from this adapter.
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(work) = self.operations.work_mut(&operation) {
                    if work.execution.is_none() {
                        return Err("invalid-operation");
                    }
                    work.query.close(queries::close);
                    let _ = self.operations.finish(
                        &operation,
                        Terminal {
                            result: serde_json::to_value(failed("cancelled")).unwrap(),
                            expires: self.now.saturating_add(120000),
                        },
                    );
                }
                // release is distinguishable from cancellation on the actual wire.
                let release = matches!(
                    x::decode::<x::ProviderRequest>(bytes)?,
                    x::ProviderRequest::Release { .. }
                );
                if release {
                    self.operations
                        .release(&operation, &who)
                        .map_err(|_| "invalid-operation")?;
                    Ok(json!({}))
                } else {
                    Ok(json!({"status":"requested"}))
                }
            }
            x::ProviderRequest::Invoke {
                operation,
                input_schema,
                input,
                ..
            } => {
                let result = (|| {
                    if input_schema != CONTEXT_INPUT {
                        return Err("unsupported-schema");
                    }
                    if !admission::permits("rintawa.memory", p, &operation) {
                        return Err("access-denied");
                    }
                    let (input, expected) = match operation.as_str() {
                        "collect" => (parse::<Input>(&input)?, None),
                        "revalidate" => {
                            let captures =
                                input["captures"].as_array().ok_or("invalid-captures")?;
                            if captures.len() != 1
                                || captures[0]["id"] != "subjective-memory"
                                || captures[0]["revision"] != "0"
                            {
                                return Err("invalid-captures");
                            }
                            (
                                parse::<Input>(&input["projection"])?,
                                Some(
                                    captures[0]["provenance"]["contextStamp"]
                                        .as_str()
                                        .filter(|s| {
                                            s.len() == 64
                                                && s.bytes().all(|b| {
                                                    b.is_ascii_hexdigit() && !b.is_ascii_uppercase()
                                                })
                                        })
                                        .ok_or("invalid-captures")?
                                        .to_owned(),
                                ),
                            )
                        }
                        _ => return Err("unsupported-operation"),
                    };
                    let _ = &input.capture;
                    if input.subjects.is_empty() {
                        return Ok(serde_json::to_value(x::ProviderReply::completed(CONTEXT,json!({"contributions":[],"complete":true,"omittedReason":"no-selected-subject"}),Value::Null)).unwrap());
                    }
                    if input.subjects.len() > 512
                        || input.context_refs.is_empty()
                        || input.budget_bytes == 0
                        || input.budget_bytes > 57344
                    {
                        return Err("invalid-context-request");
                    }
                    let call = Call::NarrationContext {
                        observer_id: input.subjects[0],
                        conversation_id: input.context_refs[0],
                    };
                    let result = self.admit(call, who, Some(Mode { input, expected }))?;
                    Ok(pending(
                        result["operation"].as_str().ok_or("invalid-operation")?,
                    ))
                })();
                result.or_else(|code| Ok(serde_json::to_value(failed(code)).unwrap()))
            }
        }
    }
}
