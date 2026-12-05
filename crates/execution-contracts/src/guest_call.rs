//! One bounded, directed exchange on execution-call/v1.
use crate::{CALL, ProviderRequest, decode, encode};
use rintawa_guest_sdk::{queries, runtime_context::Principal, transport};
use serde_json::Value;

/// Errors from one exchange. Unavailable after admission is an ambiguous outcome;
/// callers must not replay effectful invokes automatically.
#[derive(Debug, PartialEq, Eq)]
pub enum CallError {
    InvalidRequest,
    Unavailable,
    InvalidReply,
    Rejected(String),
}

/// A single admitted query. Dropping it closes observation, not provider work.
pub struct Exchange {
    handle: Option<u64>,
    owner: Principal,
}

impl Exchange {
    /// `Ok(None)` means nothing was dispatched; the caller may retry admission.
    pub fn begin(owner: &Principal, request: &ProviderRequest) -> Result<Option<Self>, CallError> {
        let bytes = encode(request).map_err(|_| CallError::InvalidRequest)?;
        if !queries::flush() {
            return Ok(None);
        }
        match transport::begin_query_peer(CALL, &bytes, owner) {
            Ok(handle) => Ok(Some(Self {
                handle: Some(handle),
                owner: owner.clone(),
            })),
            Err(transport::Error::Unavailable | transport::Error::LimitExceeded) => Ok(None),
            Err(_) => Err(CallError::Unavailable),
        }
    }

    /// Poll until a single validated envelope arrives. This does not replay requests.
    pub fn poll(&mut self) -> Result<Option<Value>, CallError> {
        let handle = self.handle.ok_or(CallError::InvalidRequest)?;
        let rows = match transport::poll_query_sourced(handle) {
            Ok(None) => return Ok(None),
            Ok(Some(rows)) => Ok(rows),
            Err(_) => Err(CallError::Unavailable),
        };
        queries::close(handle);
        self.handle = None;
        let rows = rows?;
        if rows.is_empty() {
            return Err(CallError::Unavailable);
        }
        if rows.len() != 1 {
            return Err(CallError::InvalidReply);
        }
        let row = &rows[0];
        if row.provider.instance_id != self.owner.instance_id
            || row.provider.component_id != self.owner.component_id
            || row.provider.activation != self.owner.activation
        {
            return Err(CallError::InvalidReply);
        }
        let envelope: Value = decode(&row.payload).map_err(|_| CallError::InvalidReply)?;
        if !envelope.as_object().is_some_and(|fields| fields.len() == 2) {
            return Err(CallError::InvalidReply);
        }
        match envelope.get("ok").and_then(Value::as_bool) {
            Some(true) => envelope
                .get("value")
                .cloned()
                .map(Some)
                .ok_or(CallError::InvalidReply),
            Some(false) => Err(CallError::Rejected(
                envelope["error"]["code"]
                    .as_str()
                    .filter(|code| !code.is_empty() && code.len() <= 256)
                    .ok_or(CallError::InvalidReply)?
                    .into(),
            )),
            None => Err(CallError::InvalidReply),
        }
    }
}

impl Drop for Exchange {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take() {
            queries::close(handle);
        }
    }
}
