//! Owner adapter over the SAME HTTP operation pool, keys and native permits.
use super::*;
use rintawa_execution_contracts as x;
use rintawa_inference_contracts::execution::{INFERENCE, INFERENCE_INPUT};
fn descriptor() -> Value {
    let operations = [GenerationClass::Interactive,GenerationClass::Background].into_iter().map(|class|json!({"operation":class.operation(),"inputSchema":INFERENCE_INPUT,"outputSchema":INFERENCE,"effect":"effect","examples":[],"preconditions":["exact owner ACL; available connection; live Host secret and HTTP grants"],"limits":{"sharedOperations":16,"answerBytes":16384,"terminalTtlMillis":120000}})).collect::<Vec<_>>();
    json!({"contract":"rintawa.execution-call@1","operations":operations})
}
fn reply(
    operation: Option<&str>,
    result: Option<&ResultValue>,
    text: &str,
    after: Option<&str>,
) -> Result<Value, &'static str> {
    if let Some(after) = after {
        crate::generation::cursor(Some(after), text)?;
    }
    let value = json!({"text":text});
    let mut r = match result {
        None => x::ProviderReply {
            status: x::Status::Pending,
            operation: operation.map(str::to_owned),
            output_schema: INFERENCE.into(),
            value: value.clone(),
            error: None,
            receipt: Value::Null,
            progress: vec![],
            next: Some(text.len().to_string()),
        },
        Some(ResultValue::Completed { usage, .. }) => x::ProviderReply::completed(
            INFERENCE,
            value.clone(),
            json!({"submitted":true,"response":"completed","usage":usage}),
        ),
        Some(ResultValue::Failed { reason, usage, .. }) => x::ProviderReply {
            status: if reason == "cancelled" {
                x::Status::Cancelled
            } else {
                x::Status::Failed
            },
            operation: None,
            output_schema: INFERENCE.into(),
            value: value.clone(),
            error: Some(x::Failure {
                code: reason.clone(),
                outcome: x::Outcome::Partial,
            }),
            receipt: json!({"submitted":true,"response":"interrupted","usage":usage}),
            progress: vec![],
            next: None,
        },
        Some(
            ResultValue::Models { .. } | ResultValue::Saved { .. } | ResultValue::Unknown { .. },
        ) => return Err("invalid-operation"),
    };
    // Cumulative snapshots are cursor-bound. Empty text is still a valid Stop
    // observation; no fabricated final text or inference retry.
    if after != Some(text.len().to_string().as_str()) && !text.is_empty() {
        r.progress.push(x::ProviderProgress {
            kind: "text".into(),
            schema: INFERENCE.into(),
            value,
        });
    }
    r.next = Some(text.len().to_string());
    serde_json::to_value(r).map_err(|_| "unavailable")
}
impl State {
    fn release_operation(&mut self, operation: &str, who: &Caller) -> Result<(), &'static str> {
        self.operations
            .status(operation, who)
            .map_err(|_| "invalid-operation")?;
        self.operations
            .release(operation, who)
            .map_err(|_| "invalid-operation")?;
        Ok(())
    }
    pub(super) fn execution_tick(&mut self, context: &runtime_context::Context) {
        if context.world_id.is_none() {
            return;
        }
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
            let response = answer(self.execution_dispatch(context, &q.caller, &q.payload));
            if !self.replies.send(q.handle, Some(&response)) {
                break;
            }
        }
    }
    fn execution_dispatch(
        &mut self,
        context: &runtime_context::Context,
        p: &runtime_context::Principal,
        bytes: &[u8],
    ) -> Result<Value, &'static str> {
        let who = caller(p);
        match x::decode::<x::ProviderRequest>(bytes)? {
            x::ProviderRequest::Describe => Ok(descriptor()),
            x::ProviderRequest::Invoke {
                operation,
                input_schema,
                input,
                ..
            } => {
                let result = (|| {
                    let class = match operation.as_str() {
                        "generate" => GenerationClass::Interactive,
                        "generate-background" => GenerationClass::Background,
                        _ => return Err("unsupported-operation"),
                    };
                    if input_schema != INFERENCE_INPUT {
                        return Err("unsupported-operation");
                    }
                    let input: crate::generation::GenerationInput = x::decode(&x::encode(&input)?)?;
                    self.begin_generation(context, p, class, input)
                })();
                match result {
                    Ok(v) => self.execution_status(
                        v["operation"].as_str().ok_or("invalid-operation")?,
                        &who,
                        None,
                    ),
                    Err(code) => Ok(serde_json::to_value(x::ProviderReply {
                        status: x::Status::Failed,
                        operation: None,
                        output_schema: INFERENCE.into(),
                        value: Value::Null,
                        error: Some(x::Failure {
                            code: code.into(),
                            outcome: x::Outcome::NotStarted,
                        }),
                        receipt: Value::Null,
                        progress: vec![],
                        next: None,
                    })
                    .unwrap()),
                }
            }
            x::ProviderRequest::Status { operation, after } => {
                self.execution_status(&operation, &who, after.as_deref())
            }
            x::ProviderRequest::Release { operation } => {
                self.release_operation(&operation, &who)?;
                Ok(Value::Null)
            }
            x::ProviderRequest::Cancel { operation, after } => {
                self.operations
                    .status(&operation, &who)
                    .map_err(|_| "invalid-operation")?;
                if let Some(t) = self
                    .operations
                    .terminal_mut(&operation, &who)
                    .map_err(|_| "invalid-operation")?
                {
                    let text = t.result.text().ok_or("invalid-operation")?;
                    t.result = ResultValue::cancelled(text, after.as_deref(), t.result.usage())?;
                } else {
                    let Some(Work::Http(h)) = self.operations.work_mut(&operation) else {
                        return Err("invalid-operation");
                    };
                    let result = ResultValue::cancelled(
                        &h.text,
                        after.as_deref(),
                        h.decoder.reported_usage(),
                    )?;
                    h.log_terminal(&result);
                    let _ = http_request::close(h.handle);
                    if h.class == GenerationClass::Interactive {
                        self.schedule.foreground_finished(
                            h.connection_id,
                            self.now,
                            self.now.saturating_sub(h.started_at.unwrap_or(self.now)),
                        );
                    }
                    self.operations
                        .finish(&operation, Terminal::new(result, self.now))
                        .map_err(|_| "invalid-operation")?;
                }
                Ok(json!({"status":"requested"}))
            }
        }
    }
    fn execution_status(
        &mut self,
        operation: &str,
        who: &Caller,
        after: Option<&str>,
    ) -> Result<Value, &'static str> {
        if let Some(t) = self
            .operations
            .status(operation, who)
            .map_err(|_| "invalid-operation")?
        {
            return reply(None, Some(&t.result), t.result.text().unwrap_or(""), after);
        }
        let Some(Work::Http(h)) = self.operations.work_mut(operation) else {
            return Err("invalid-operation");
        };
        reply(Some(operation), None, &h.text, after)
    }
}
impl exports::rintawa::engine::world_system::Guest for Provider {
    fn evaluate(command: String) -> Result<String, exports::rintawa::engine::world_system::Error> {
        let result = (|| {
            let envelope: Value = x::decode(command.as_bytes())?;
            instance_policy::evaluate(&envelope)?
                .ok_or("unsupported-command")
                .map(|v| v.to_string())
        })();
        result.map_err(|reason| {
            exports::rintawa::engine::world_system::Error::Rejected(reason.into())
        })
    }
}
