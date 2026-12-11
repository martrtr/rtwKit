//! Captured connection choice and bounded stream observation. No network or keys.
use crate::model::{Catalog, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Per-active-provider admission cooldown. This never schedules a retry and
/// cannot retain provider response headers or credentials.
#[cfg(any(target_arch = "wasm32", test))]
#[derive(Default)]
pub(crate) struct RateLimits(std::collections::BTreeMap<Uuid, u64>);
#[cfg(any(target_arch = "wasm32", test))]
impl RateLimits {
    pub(crate) fn expire(&mut self, now: u64) {
        self.0.retain(|_, until| *until > now);
    }
    pub(crate) fn blocked(&self, connection: Uuid, now: u64) -> bool {
        self.0.get(&connection).is_some_and(|until| *until > now)
    }
    pub(crate) fn note(&mut self, connection: Uuid, now: u64, delay: u64) {
        self.expire(now);
        // A catalog has at most sixteen connections; also bound retired
        // connection IDs if the user changes destinations during cooldown.
        if self.0.len() >= 32
            && !self.0.contains_key(&connection)
            && let Some(id) = self
                .0
                .iter()
                .min_by_key(|(_, until)| **until)
                .map(|(id, _)| *id)
        {
            self.0.remove(&id);
        }
        let until = now.saturating_add(delay);
        self.0
            .entry(connection)
            .and_modify(|old| *old = (*old).max(until))
            .or_insert(until);
    }
}

/// A bounded, connection-local admission preference for background work.
/// It never delays an interactive request or preempts an admitted request.
#[cfg(any(target_arch = "wasm32", test))]
#[derive(Default)]
struct Activity {
    last_foreground: Option<(u64, u64)>,
    deferred_since: Option<u64>,
}
#[cfg(any(target_arch = "wasm32", test))]
#[derive(Default)]
pub(crate) struct Schedule(std::collections::BTreeMap<Uuid, Activity>);
#[cfg(any(target_arch = "wasm32", test))]
impl Schedule {
    fn activity(&mut self, connection: Uuid) -> &mut Activity {
        if self.0.len() >= 32
            && !self.0.contains_key(&connection)
            && let Some(id) = self
                .0
                .iter()
                .min_by_key(|(_, row)| {
                    row.last_foreground
                        .map_or(0, |(end, _)| end)
                        .max(row.deferred_since.unwrap_or(0))
                })
                .map(|(id, _)| *id)
        {
            self.0.remove(&id);
        }
        self.0.entry(connection).or_default()
    }
    pub(crate) fn foreground_finished(&mut self, connection: Uuid, now: u64, elapsed: u64) {
        self.activity(connection).last_foreground = Some((now, elapsed));
    }
    pub(crate) fn background_ready(&mut self, connection: Uuid, now: u64, active: bool) -> bool {
        let a = self.activity(connection);
        let (quiet, wait) = a.last_foreground.map_or((true, 8_000), |(end, duration)| {
            (
                now.saturating_sub(end) >= (duration / 8).clamp(250, 2_000),
                duration.saturating_mul(6).clamp(8_000, 120_000),
            )
        });
        let since = *a.deferred_since.get_or_insert(now);
        !active && (quiet || now.saturating_sub(since) >= wait)
    }
    pub(crate) fn background_admitted(&mut self, connection: Uuid) {
        self.activity(connection).deferred_since = None;
    }
}

/// Retry-After delta seconds are applied on a monotonic clock. The guest
/// has no wall clock; missing/unsupported dates get a conservative
/// five-second pause, and a remote service cannot impose an unbounded hold.
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn retry_after_millis<'a>(headers: impl Iterator<Item = (&'a str, &'a str)>) -> u64 {
    headers
        .filter(|(name, _)| name.eq_ignore_ascii_case("retry-after"))
        .filter_map(|(_, value)| value.trim().parse::<u64>().ok())
        .max()
        .unwrap_or(5)
        .clamp(1, 300)
        * 1000
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    #[serde(default, deserialize_with = "canonical_optional_uuid")]
    pub connection_id: Option<Uuid>,
    pub model: Option<String>,
}
/// Current strict generic inference input (nullable fields must be present).
#[cfg(any(target_arch = "wasm32", test))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GenerationInput {
    #[serde(default)]
    pub(crate) messages: Option<Vec<rintawa_inference_contracts::InferenceMessage>>,
    #[serde(default)]
    pub(crate) messages_resource: Option<PromptResource>,
    #[serde(default, deserialize_with = "present_optional_revision")]
    pub(crate) preset_revision: Option<Option<String>>,
    #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
    pub(crate) model_choice: Option<Choice>,
    #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
    pub(crate) max_output_tokens: Option<u32>,
    #[serde(deserialize_with = "rintawa_execution_contracts::required_option")]
    pub(crate) response_schema: Option<serde_json::Value>,
}
#[cfg(any(target_arch = "wasm32", test))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PromptResource {
    pub(crate) id: String,
    pub(crate) size: String,
    pub(crate) media_type: String,
    pub(crate) name: Option<String>,
}
#[cfg(any(target_arch = "wasm32", test))]
fn present_optional_revision<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Ok(Some(Option::<String>::deserialize(d)?))
}
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn effective_output_limit(
    configured: u32,
    requested: Option<u32>,
) -> Result<u32, &'static str> {
    if requested.is_some_and(|tokens| !(1..=crate::preset::MAX_TOKENS).contains(&tokens)) {
        return Err("invalid-output-token-limit");
    }
    Ok(configured.min(requested.unwrap_or(configured)))
}
impl Choice {
    pub fn valid(&self) -> bool {
        self.model.as_ref().is_none_or(|model| {
            !model.trim().is_empty() && model.len() <= 160 && !model.chars().any(char::is_control)
        })
    }
}
fn canonical_optional_uuid<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Uuid>, D::Error> {
    let s = Option::<String>::deserialize(d)?;
    s.map(|s| {
        s.parse::<Uuid>()
            .ok()
            .filter(|u| u.to_string() == s)
            .ok_or_else(|| serde::de::Error::custom("canonical UUID required"))
    })
    .transpose()
}
pub fn resolve(
    catalog: &Catalog,
    request: Option<&Choice>,
    instance: Option<&Choice>,
) -> Result<Connection, &'static str> {
    catalog.validate_visible()?;
    let chosen = request
        .and_then(|c| c.connection_id)
        .or_else(|| instance.and_then(|c| c.connection_id));
    let mut connection = if let Some(id) = chosen {
        catalog
            .connections
            .iter()
            .find(|c| c.id == id)
            .cloned()
            .ok_or("unknown-connection")?
    } else {
        catalog.primary()?
    };
    // A request choosing a different connection uses its saved model. It must
    // not inherit the instance's model override for another connection.
    let model = request.and_then(|c| c.model.as_deref()).or_else(|| {
        if request.and_then(|c| c.connection_id).is_some() {
            None
        } else {
            instance.and_then(|c| c.model.as_deref())
        }
    });
    if let Some(model) = model {
        if !(Choice {
            connection_id: None,
            model: Some(model.into()),
        })
        .valid()
        {
            return Err("invalid-model");
        }
        connection.config.model = model.into();
    }
    connection
        .validate()
        .map_err(|_| "connection-unavailable")?;
    Ok(connection)
}
#[derive(Serialize, Debug, PartialEq)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum ResultValue {
    #[serde(rename = "committed")]
    Saved { item_ids: Vec<String> },
    #[serde(rename = "unknown")]
    Unknown { item_ids: Vec<String> },
    Completed {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        usage: Option<rintawa_inference_contracts::InferenceUsage>,
    },
    #[serde(rename = "completed")]
    Models {
        models: Vec<rintawa_ai_provider::model_catalog::ModelChoice>,
        omitted: usize,
    },
    Failed {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        usage: Option<rintawa_inference_contracts::InferenceUsage>,
    },
}
pub struct Terminal {
    pub result: ResultValue,
    pub expires: u64,
    pub context: Option<serde_json::Value>,
}
impl Terminal {
    pub fn new(result: ResultValue, now: u64) -> Self {
        Self {
            result,
            expires: now.saturating_add(120000),
            context: None,
        }
    }
}
impl ResultValue {
    pub fn text(&self) -> Option<&str> {
        match self {
            Self::Completed { text, .. }
            | Self::Failed {
                text: Some(text), ..
            } => Some(text),
            _ => None,
        }
    }
    pub fn usage(&self) -> Option<rintawa_inference_contracts::InferenceUsage> {
        match self {
            Self::Completed { usage, .. } | Self::Failed { usage, .. } => *usage,
            _ => None,
        }
    }
    /// Reproject even a completed HTTP result when Stop raced status. Validation
    /// precedes mutation/close. Null means no observed text, not latest buffer.
    pub fn cancelled(
        text: &str,
        after: Option<&str>,
        usage: Option<rintawa_inference_contracts::InferenceUsage>,
    ) -> Result<Self, &'static str> {
        let n = cursor(after, text)?;
        Ok(Self::Failed {
            reason: "cancelled".into(),
            text: Some(text[..n].into()),
            usage,
        })
    }
}
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn execution_reply(
    operation: Option<&str>,
    result: Option<&ResultValue>,
    text: &str,
    after: Option<&str>,
    context: Option<&serde_json::Value>,
) -> Result<serde_json::Value, &'static str> {
    use rintawa_execution_contracts as x;
    use rintawa_inference_contracts::execution::INFERENCE;
    let start = cursor(after, text)?;
    let value = serde_json::json!({"text":text});
    let mut r = match result {
        None => x::ProviderReply {
            status: x::Status::Pending,
            operation: operation.map(str::to_owned),
            output_schema: INFERENCE.into(),
            value: value.clone(),
            error: None,
            receipt: serde_json::Value::Null,
            progress: vec![],
            next: Some(text.len().to_string()),
        },
        Some(ResultValue::Completed { usage, .. }) => x::ProviderReply::completed(
            INFERENCE,
            value.clone(),
            serde_json::json!({"submitted":true,"response":"completed","usage":usage}),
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
            receipt: serde_json::json!({"submitted":true,"response":"interrupted","usage":usage}),
            progress: vec![],
            next: None,
        },
        Some(
            ResultValue::Models { .. } | ResultValue::Saved { .. } | ResultValue::Unknown { .. },
        ) => return Err("invalid-operation"),
    };
    if result.is_some()
        && let Some(context) = context
    {
        r.receipt["context"] = context.clone();
    }
    // Cumulative snapshots are cursor-bound. Empty text is still a valid Stop
    // observation; no fabricated final text or inference retry.
    if after != Some(text.len().to_string().as_str()) && !text.is_empty() {
        r.progress.push(x::ProviderProgress {
            kind: "text".into(),
            schema: INFERENCE.into(),
            value,
        });
        // Generic provider replies are bounded; value.text remains available to
        // all existing consumers, even when duplicating the same cumulative
        // snapshot in progress would overflow the transport.
        if serde_json::to_vec(&r).map_or(true, |bytes| bytes.len() > 60 * 1024) {
            r.progress.clear();
            if start > 0 && start < text.len() {
                r.progress.push(x::ProviderProgress {
                    kind: "text-delta".into(),
                    schema: INFERENCE.into(),
                    value: serde_json::json!({"offset":start,"text":&text[start..]}),
                });
                if serde_json::to_vec(&r).map_or(true, |bytes| bytes.len() > 60 * 1024) {
                    r.progress.clear();
                }
            }
        }
    }
    r.next = Some(text.len().to_string());
    serde_json::to_value(r).map_err(|_| "unavailable")
}
/// Safe inline completion budget, including JSON escaping. A bounded
/// provider result must also fit the execution-policy and chat owner envelopes.
pub const MAX_ANSWER_BYTES: usize = 44 * 1024;

#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn append_answer(
    buffer: &mut String,
    encoded: &mut usize,
    chunk: &str,
) -> Result<(), &'static str> {
    // serde_json escapes these characters with 2 or 6 bytes. Count exactly
    // once for each scalar, keeping a valid UTF-8 prefix on a limit failure.
    fn encoded_char(c: char) -> usize {
        match c {
            '\\' | '"' | '\n' | '\r' | '\t' | '\u{0008}' | '\u{000c}' => 2,
            c if c <= '\u{001f}' => 6,
            c => c.len_utf8(),
        }
    }
    for c in chunk.chars() {
        if buffer.len() + c.len_utf8() > MAX_ANSWER_BYTES
            || *encoded + encoded_char(c) > MAX_ANSWER_BYTES
        {
            return Err("answer-too-large");
        }
        buffer.push(c);
        *encoded += encoded_char(c);
    }
    Ok(())
}
pub fn cursor(after: Option<&str>, text: &str) -> Result<usize, &'static str> {
    let n = match after {
        None => 0,
        Some(s) => {
            let n = s.parse::<usize>().map_err(|_| "invalid-cursor")?;
            if n.to_string() != s {
                return Err("invalid-cursor");
            }
            n
        }
    };
    if n > text.len() || !text.is_char_boundary(n) {
        return Err("invalid-cursor");
    }
    Ok(n)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rate_limit_cooldown_uses_bounded_monotonic_connection_admission() {
        assert_eq!(
            retry_after_millis([("Retry-After", " 7 ")].into_iter()),
            7000
        );
        assert_eq!(
            retry_after_millis([("retry-after", "9999")].into_iter()),
            300000
        );
        assert_eq!(retry_after_millis([("retry-after", "0")].into_iter()), 1000);
        assert_eq!(
            retry_after_millis([("retry-after", "Wed, 04 Dec 2026 12:00:00 GMT")].into_iter()),
            5000
        );
        assert_eq!(retry_after_millis([("other", "90")].into_iter()), 5000);
        assert_eq!(
            retry_after_millis([("retry-after", "2"), ("Retry-After", "8")].into_iter()),
            8000
        );
        let (a, b) = (Uuid::from_u128(1), Uuid::from_u128(2));
        let mut limits = RateLimits::default();
        limits.note(a, 1000, 7000);
        assert!(limits.blocked(a, 7999));
        assert!(!limits.blocked(b, 1001));
        // A later shorter header cannot lift the already observed cooldown.
        limits.note(a, 2000, 1000);
        assert!(limits.blocked(a, 7999));
        assert!(!limits.blocked(a, 8000));
        limits.expire(8000);
        assert!(limits.0.is_empty());
        for id in 1..40 {
            limits.note(Uuid::from_u128(id), 9000, 1000);
        }
        assert_eq!(limits.0.len(), 32);
    }
    #[test]
    fn generation_requires_explicit_response_schema_field() {
        use serde_json::json;
        let input = json!({"messages":[{"role":"user","content":"Test"}],"modelChoice":null,"maxOutputTokens":null,"responseSchema":null});
        let decoded: GenerationInput = serde_json::from_value(input.clone()).unwrap();
        assert_eq!(decoded.messages.unwrap().len(), 1);
        assert!(decoded.messages_resource.is_none() && decoded.preset_revision.is_none());
        let mut resource = input.clone();
        resource.as_object_mut().unwrap().remove("messages");
        resource["messagesResource"] =
            json!({"id":"resource","size":"100","mediaType":"application/json","name":null});
        resource["presetRevision"] = serde_json::Value::Null;
        let decoded: GenerationInput = serde_json::from_value(resource).unwrap();
        assert!(decoded.messages.is_none());
        assert_eq!(decoded.preset_revision, Some(None));
        let resource = decoded.messages_resource.unwrap();
        assert_eq!(
            (
                resource.id.as_str(),
                resource.size.as_str(),
                resource.media_type.as_str(),
                resource.name
            ),
            ("resource", "100", "application/json", None)
        );
        assert!(
            decoded.model_choice.is_none()
                && decoded.response_schema.is_none()
                && decoded.max_output_tokens.is_none()
        );
        let mut omitted_limit = input.clone();
        omitted_limit
            .as_object_mut()
            .unwrap()
            .remove("maxOutputTokens");
        assert!(serde_json::from_value::<GenerationInput>(omitted_limit).is_err());
        let mut omitted = input.clone();
        omitted.as_object_mut().unwrap().remove("responseSchema");
        assert!(serde_json::from_value::<GenerationInput>(omitted).is_err());
        let mut structured = input;
        structured["responseSchema"] = json!({"type":"object","properties":{}});
        assert_eq!(
            serde_json::from_value::<GenerationInput>(structured)
                .unwrap()
                .response_schema,
            Some(json!({"type":"object","properties":{}}))
        );
    }

    #[test]
    fn requested_output_budget_never_exceeds_saved_connection_ceiling() {
        assert_eq!(effective_output_limit(1024, None), Ok(1024));
        assert_eq!(effective_output_limit(1024, Some(256)), Ok(256));
        assert_eq!(effective_output_limit(128, Some(256)), Ok(128));
        assert_eq!(effective_output_limit(1024, Some(8192)), Ok(1024));
        assert_eq!(
            effective_output_limit(1024, Some(0)),
            Err("invalid-output-token-limit")
        );
        assert_eq!(
            effective_output_limit(1024, Some(crate::preset::MAX_TOKENS + 1)),
            Err("invalid-output-token-limit")
        );
    }

    use crate::model::{Config, Template};
    fn saved(id: u128, model: &str) -> Connection {
        Connection {
            id: Uuid::from_u128(id),
            local_only: false,
            label: format!("connection-{id}"),
            template: Template::OpenaiCompatible,
            config: Config {
                base_url: "https://models.example/v1".into(),
                model: model.into(),
                requires_api_key: false,
                max_output_tokens: 512,
                temperature: 0.7,
                thinking: false,
                request_timeout_seconds: 90,
            },
        }
    }
    #[test]
    fn request_and_instance_choices_do_not_leak_a_model_to_another_connection() {
        let a = saved(1, "saved-a");
        let b = saved(2, "saved-b");
        let catalog = Catalog {
            connections: vec![a.clone(), b.clone()],
            default_connection_id: Some(a.id),
            ..Default::default()
        };
        let instance = Choice {
            connection_id: Some(a.id),
            model: Some("instance-a".into()),
        };
        assert_eq!(
            resolve(&catalog, None, Some(&instance))
                .unwrap()
                .config
                .model,
            "instance-a"
        );
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: Some(b.id),
                    model: None
                }),
                Some(&instance)
            )
            .unwrap()
            .config
            .model,
            "saved-b"
        );
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: None,
                    model: Some("request-a".into())
                }),
                Some(&instance)
            )
            .unwrap()
            .config
            .model,
            "request-a"
        );
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: Some(Uuid::nil()),
                    model: None
                }),
                Some(&instance)
            )
            .unwrap_err(),
            "unknown-connection"
        );
    }
    #[test]
    fn long_provider_replies_keep_cumulative_value_and_bounded_delta_progress() {
        use rintawa_execution_contracts::{MAX_MESSAGE, ProviderReply};
        let mut text = "x".repeat(38 * 1024);
        text.push_str("界tail");
        let after = (38 * 1024).to_string();
        let response = execution_reply(Some("operation"), None, &text, Some(&after), None).unwrap();
        let reply: ProviderReply = serde_json::from_value(response).unwrap();
        reply.validate().unwrap();
        assert_eq!(reply.value["text"], text);
        assert_eq!(reply.progress[0].kind, "text-delta");
        assert_eq!(
            reply.progress[0].value,
            serde_json::json!({"offset":38*1024,"text":"界tail"})
        );
        assert!(serde_json::to_vec(&reply).unwrap().len() < MAX_MESSAGE);
        let terminal = ResultValue::Completed {
            text: text.clone(),
            usage: None,
        };
        let response = execution_reply(None, Some(&terminal), &text, None, None).unwrap();
        let reply: ProviderReply = serde_json::from_value(response).unwrap();
        reply.validate().unwrap();
        assert_eq!(reply.value["text"], text);
        assert!(reply.progress.is_empty());
        let small = execution_reply(Some("operation"), None, "hello", Some("0"), None).unwrap();
        assert_eq!(small["progress"][0]["kind"], "text");
        assert_eq!(small["progress"][0]["value"]["text"], "hello");
    }
    #[test]
    fn output_budget_preserves_long_utf8_and_escaped_prefix() {
        let mut text = String::new();
        let mut encoded = 2;
        append_answer(&mut text, &mut encoded, &"x".repeat(32 * 1024)).unwrap();
        append_answer(&mut text, &mut encoded, &"界".repeat(1024)).unwrap();
        assert!(text.len() > 16 * 1024);
        assert_eq!(
            append_answer(&mut text, &mut encoded, &"y".repeat(MAX_ANSWER_BYTES)),
            Err("answer-too-large")
        );
        assert_eq!(serde_json::to_vec(&text).unwrap().len(), MAX_ANSWER_BYTES);
        let mut escaped = String::new();
        let mut encoded = 2;
        append_answer(&mut escaped, &mut encoded, &"\n".repeat(16 * 1024)).unwrap();
        assert_eq!(
            append_answer(&mut escaped, &mut encoded, &"\u{0000}".repeat(16 * 1024)),
            Err("answer-too-large")
        );
        assert!(serde_json::to_vec(&escaped).unwrap().len() <= MAX_ANSWER_BYTES);
        assert!(escaped.starts_with(&"\n".repeat(16 * 1024)));
    }
    #[test]
    fn stop_projects_observed_utf8_prefix_even_after_completion() {
        let usage = Some(rintawa_inference_contracts::InferenceUsage {
            input_tokens: 12,
            output_tokens: 4,
            cached_input_tokens: None,
        });
        let complete = ResultValue::Completed {
            text: "a界later".into(),
            usage,
        };
        assert_eq!(
            ResultValue::cancelled(complete.text().unwrap(), Some("4"), complete.usage())
                .unwrap()
                .usage(),
            usage
        );
        assert_eq!(
            ResultValue::cancelled(complete.text().unwrap(), Some("4"), complete.usage())
                .unwrap()
                .text(),
            Some("a界")
        );
        assert_eq!(
            ResultValue::cancelled(complete.text().unwrap(), None, complete.usage())
                .unwrap()
                .text(),
            Some("")
        );
        for bad in ["2", "99", "04", "-1"] {
            assert!(
                ResultValue::cancelled(complete.text().unwrap(), Some(bad), complete.usage())
                    .is_err()
            );
        }
    }
    #[test]
    fn unknown_choice_never_uses_primary() {
        let catalog = Catalog::default();
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: Some(Uuid::nil()),
                    model: None
                }),
                None,
            )
            .unwrap_err(),
            "unknown-connection"
        );
    }
}

/// A completed SSE stream can still stop before the requested answer completes.
pub fn validate_finish(reason: &str) -> Result<(), &'static str> {
    match reason {
        "stop" => Ok(()),
        "length" => Err("output-token-limit"),
        "content_filter" => Err("provider-content-filter"),
        _ => Err("unsupported-finish-reason"),
    }
}
#[cfg(test)]
mod finish_tests {
    use super::*;
    #[test]
    fn preserves_token_limit_and_filter_as_distinct_causes() {
        assert_eq!(validate_finish("length"), Err("output-token-limit"));
        assert_eq!(
            validate_finish("content_filter"),
            Err("provider-content-filter")
        );
        assert!(validate_finish("stop").is_ok());
    }
}

#[cfg(test)]
mod scheduling_tests {
    use super::*;
    #[test]
    fn background_admission_reserves_interactive_work_without_starvation() {
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        let mut schedule = Schedule::default();
        assert!(!schedule.background_ready(a, 1000, true));
        schedule.foreground_finished(a, 1000, 16_000);
        assert!(!schedule.background_ready(a, 2999, false));
        assert!(schedule.background_ready(a, 3000, false));
        schedule.background_admitted(a);
        assert!(!schedule.background_ready(a, 3000, true));
        assert!(schedule.background_ready(b, 3000, false));
        // Continuous fast foreground traffic still leaves a bounded idle gap
        // opportunity after eight seconds of waiting, never while active.
        schedule.foreground_finished(a, 10_999, 500);
        assert!(!schedule.background_ready(a, 10_999, false));
        assert!(!schedule.background_ready(a, 11_000, true));
        assert!(schedule.background_ready(a, 11_000, false));
        schedule.background_admitted(a);
        // A slow provider gets a longer interactive preference, capped.
        schedule.foreground_finished(a, 20_000, 30_000);
        assert!(!schedule.background_ready(a, 20_001, false));
        schedule.foreground_finished(a, 120_000, 30_000);
        assert!(!schedule.background_ready(a, 120_001, false));
        schedule.foreground_finished(a, 140_000, 30_000);
        assert!(schedule.background_ready(a, 140_001, false));
        for n in 3..100 {
            schedule.foreground_finished(Uuid::from_u128(n), 150_000, 500);
        }
        assert!(schedule.0.len() <= 32);
    }
}
