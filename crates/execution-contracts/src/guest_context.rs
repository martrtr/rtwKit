//! Stateless owner service. Reuses transport, codec and owner ACL;
//! no operation token or background job exists for an immediate bounded read.
use crate::guest_admission as admission;
use crate::{self as x, context::*};
use rintawa_domain_operations::guest_reply as replies;
use rintawa_guest_sdk::{runtime_context, transport};
use serde_json::{Value, json};
#[derive(Default)]
pub struct Service {
    replies: replies::Replies,
    declaration: Option<u64>,
}
impl Service {
    pub fn tick(
        &mut self,
        namespace: &str,
        operations: &[&str],
        limits: Value,
        mut invoke: impl FnMut(&str, Value) -> Result<Value, &'static str>,
    ) {
        let Some(d) = self.declaration else {
            self.declaration = transport::declare_polled(x::CALL).ok();
            return;
        };
        for _ in 0..4 {
            if !self.replies.flush() {
                break;
            }
            let Ok(Some(q)) = transport::next_query(d) else {
                break;
            };
            let result = self.dispatch(
                namespace,
                operations,
                &limits,
                &q.caller,
                &q.payload,
                &mut invoke,
            );
            let envelope = match result {
                Ok(value) => json!({"ok":true,"value":value}),
                Err(code) => json!({"ok":false,"error":{"code":code}}),
            };
            let bytes = x::encode(&envelope).unwrap_or_else(|_| {
                br#"{"ok":false,"error":{"code":"message-too-large"}}"#.to_vec()
            });
            if !self.replies.send(q.handle, Some(&bytes)) {
                break;
            }
        }
    }
    fn dispatch(
        &self,
        namespace: &str,
        operations: &[&str],
        limits: &Value,
        p: &runtime_context::Principal,
        bytes: &[u8],
        invoke: &mut impl FnMut(&str, Value) -> Result<Value, &'static str>,
    ) -> Result<Value, &'static str> {
        match x::decode::<x::ProviderRequest>(bytes)? {
            x::ProviderRequest::Describe => Ok(
                json!({"contract":"rintawa.execution-call@1","operations":(operations.iter().map(|operation|json!({"operation":operation,"inputSchema":CONTEXT_INPUT,"outputSchema":CONTEXT,"effect":"read","examples":[],"preconditions":["explicit owner ACL; bounded read; owner captures"],"limits":limits})).collect::<Vec<_>>())}),
            ),
            x::ProviderRequest::Invoke {
                operation,
                input_schema,
                input,
                ..
            } => {
                let result = if input_schema != CONTEXT_INPUT {
                    Err("unsupported-schema")
                } else if !admission::permits(namespace, p, &operation) {
                    Err("access-denied")
                } else {
                    invoke(&operation, input)
                };
                let reply = match result {
                    Ok(value) => x::ProviderReply::completed(CONTEXT, value, Value::Null),
                    Err(code) => x::ProviderReply {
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
                    },
                };
                serde_json::to_value(reply).map_err(|_| "unavailable")
            }
            _ => Err("invalid-operation"),
        }
    }
}
