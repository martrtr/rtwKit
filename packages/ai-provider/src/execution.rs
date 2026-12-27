//! Owner adapter over the SAME HTTP operation pool, keys and native permits.
use super::*;
use rintawa_execution_contracts as x;
use rintawa_inference_contracts::execution::{INFERENCE, INFERENCE_INPUT};
fn descriptor() -> Value {
    let mut operations = [GenerationClass::Interactive, GenerationClass::Background]
        .into_iter().map(|class| {
            let sig = class.signature();
            json!({
                "operation":sig.operation, "inputSchema":sig.input_schema,
                "outputSchema":sig.output_schema, "effect":sig.effect,
                "examples":[], "preconditions":["exact owner ACL; available connection; live Host secret and HTTP grants"],
                "limits":{"sharedOperations":16,"answerBytes":crate::generation::MAX_ANSWER_BYTES,"terminalTtlMillis":120000}
            })
        }).collect::<Vec<_>>();
    operations.push(json!({"operation":"active-preset","inputSchema":INFERENCE_INPUT,"outputSchema":"rintawa.inference.preset@1","effect":"read","examples":[],"preconditions":["exact owner ACL"],"limits":{}}));
    json!({"contract":"rintawa.execution-call@1","operations":operations})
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
                if operation == "active-preset" {
                    #[derive(Deserialize)]
                    #[serde(rename_all = "camelCase", deny_unknown_fields)]
                    struct ReadInput {
                        model_choice: Option<Choice>,
                    }
                    if input_schema != INFERENCE_INPUT {
                        return Err("invalid-request");
                    }
                    let input: ReadInput =
                        serde_json::from_value(input).map_err(|_| "invalid-request")?;
                    if !instance_policy::permits(&context.principal, p, "generate") {
                        return Err("access-denied");
                    }
                    let catalog = catalog()?;
                    let preset = catalog.active_preset();
                    let meter = context_meter_for(context, &catalog, input.model_choice.as_ref())?;
                    return serde_json::to_value(x::ProviderReply::completed(
                        "rintawa.inference.preset@1",
                        json!({"preset":preset,"revision":preset_revision(preset),"contextTokens":meter["contextTokens"],"responseTokens":meter["responseTokens"]}),
                        Value::Null,
                    ))
                    .map_err(|_| "unavailable");
                }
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
                    let mut terminal = Terminal::new(result, self.now);
                    terminal.context = Some(h.context.clone());
                    self.operations
                        .finish(&operation, terminal)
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
            return crate::generation::execution_reply(
                None,
                Some(&t.result),
                t.result.text().unwrap_or(""),
                after,
                t.context.as_ref(),
            );
        }
        let Some(Work::Http(h)) = self.operations.work_mut(operation) else {
            return Err("invalid-operation");
        };
        crate::generation::execution_reply(Some(operation), None, &h.text, after, Some(&h.context))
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
