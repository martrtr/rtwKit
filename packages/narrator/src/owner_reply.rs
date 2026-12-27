use crate::model::Result;
use serde_json::Value;

/// Only an admission may introduce a handle. Read-only payloads can contain
/// arbitrary fields named "operation" or "status" without starting a poll.
pub(crate) fn decode(
    bytes: &[u8],
    method: &str,
    operation: &mut Option<String>,
) -> Result<Option<Value>> {
    let mut v: Value =
        rintawa_execution_contracts::decode(bytes).map_err(|_| "invalid-owner-response")?;
    if v["ok"] != true {
        return Err(match v["error"]["code"].as_str() {
            Some("stale-context") => "stale-context",
            Some("conflicting-initialization") => "conflicting-initialization",
            Some("setup-closed") => "setup-closed",
            Some("invalid-opening") => "invalid-opening",
            Some("opening-closed") => "opening-closed",
            Some("access-denied") => "access-denied",
            _ => "owner-request-failed",
        });
    }

    let v = v.get_mut("value").ok_or("invalid-owner-response")?.take();
    if let Some(token) = operation.as_deref() {
        if v.get("operation")
            .is_some_and(|echo| !echo.is_null() && echo != token)
        {
            return Err("invalid-owner-response");
        }
    } else if !method.starts_with("begin-") {
        return Ok(Some(v));
    }
    match v["status"].as_str() {
        Some("pending") => {
            if operation.is_none() {
                let token = v["operation"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or("invalid-owner-response")?;
                *operation = Some(token.to_owned());
            }
            Ok(None)
        }
        Some("committed") => Ok(Some(v)),
        Some("unknown") => Err("outcome-unknown"),
        Some("failed") => Err(match v["reason"].as_str() {
            Some("conflicting-initialization") => "conflicting-initialization",
            Some("stale-context") => "stale-context",
            Some("invalid-opening") => "invalid-opening",
            Some("opening-closed") => "opening-closed",
            Some("invalid-source") => "invalid-source",
            Some("invalid-card") => "invalid-card",
            Some("unsupported-card-version") => "unsupported-card-version",
            Some("missing-card-metadata") => "missing-card-metadata",
            Some("invalid-card-image") => "invalid-card-image",
            Some("invalid-lore") => "invalid-lore",
            Some("access-denied") => "access-denied",
            Some("message-too-large") => "message-too-large",
            Some("source-too-large") => "source-too-large",
            Some("draft-too-large") => "draft-too-large",
            Some("unavailable") => "unavailable",
            _ => "owner-write-failed",
        }),
        _ => Err("invalid-owner-response"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_metadata_is_not_an_operation() {
        let mut handle = None;
        let read = decode(
            br#"{"ok":true,"value":{"operation":"hint","status":"pending"}}"#,
            "describe",
            &mut handle,
        )
        .unwrap()
        .unwrap();
        assert_eq!(read["operation"], "hint");
        assert_eq!(handle, None);
    }

    #[test]
    fn malformed_admission_cannot_trigger_a_second_begin() {
        for body in [
            r#"{"ok":true,"value":{"status":"pending"}}"#,
            r#"{"ok":true,"value":{"status":"pending","operation":"a","operation":"b"}}"#,
            r#"{"ok":true,"value":{}}"#,
        ] {
            let mut handle = None;
            assert_eq!(
                decode(body.as_bytes(), "begin-build", &mut handle),
                Err("invalid-owner-response")
            );
            assert_eq!(handle, None);
        }
    }

    #[test]
    fn a_terminal_echo_neither_restarts_polling_nor_replaces_the_handle() {
        let mut handle = None;
        let mut step = |body: &str| decode(body.as_bytes(), "begin-build", &mut handle);
        assert_eq!(
            step(r#"{"ok":true,"value":{"status":"pending","operation":"one"}}"#),
            Ok(None)
        );
        assert_eq!(
            step(r#"{"ok":true,"value":{"status":"pending","operation":"two"}}"#),
            Err("invalid-owner-response")
        );
        assert_eq!(
            step(r#"{"ok":true,"value":{"status":"committed","operation":"two"}}"#),
            Err("invalid-owner-response")
        );
        assert!(
            step(r#"{"ok":true,"value":{"status":"committed","operation":"one"}}"#)
                .unwrap()
                .is_some()
        );
        assert_eq!(handle.as_deref(), Some("one"));
    }
}
