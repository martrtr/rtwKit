//! Preset-specific prompt layout and conservative approximate token budgeting.
//! Mandatory identity/authority and latest conversational message remain native.
use rintawa_inference_contracts::{MAX_INFERENCE_MESSAGES, MAX_PROMPT_RESOURCE_BYTES};
use serde_json::{Value, json};

pub(super) const MAX_HISTORY_BYTES: usize = 6 * 1024 * 1024;
pub(super) const MAX_ALL_HISTORY_BYTES: usize = 8 * 1024 * 1024;

pub(super) fn validate(value: &Value) -> Result<(Value, Value, u64, u64), &'static str> {
    let object = value.as_object().ok_or("invalid-preset")?;
    if object.len() != 4 || !object.contains_key("preset") || !object.contains_key("revision") {
        return Err("invalid-preset");
    }
    let preset = &value["preset"];
    let revision = &value["revision"];
    let context = value["contextTokens"]
        .as_u64()
        .filter(|&n| n <= 2_147_483_647)
        .ok_or("invalid-preset")?;
    let response = value["responseTokens"]
        .as_u64()
        .filter(|&n| n <= 2_147_483_647)
        .ok_or("invalid-preset")?;
    if preset.is_null() && revision.is_null() {
        return Ok((Value::Null, Value::Null, context, response));
    }
    if !revision
        .as_str()
        .is_some_and(|s| !s.is_empty() && s.len() <= 256)
        || !preset.is_object()
    {
        return Err("invalid-preset");
    }
    for name in ["contextTokens", "responseTokens"] {
        if !preset[name].is_null()
            && !preset[name]
                .as_u64()
                .is_some_and(|n| (1..=2_147_483_647).contains(&n))
        {
            return Err("invalid-preset");
        }
    }
    for name in ["prompts", "order"] {
        if !preset[name].as_array().is_some_and(|a| a.len() <= 512) {
            return Err("invalid-preset");
        }
    }
    Ok((preset.clone(), revision.clone(), context, response))
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Excess {
    pub tokens: usize,
    pub bytes: usize,
    pub messages: usize,
}
impl Excess {
    pub(super) fn fits(self) -> bool {
        self.tokens == 0 && self.bytes == 0 && self.messages == 0
    }
}
impl Excess {
    pub(super) fn add(&mut self, other: Self) {
        self.tokens = self.tokens.saturating_add(other.tokens);
        self.bytes = self.bytes.saturating_add(other.bytes);
        self.messages = self.messages.saturating_add(other.messages);
    }
    pub(super) fn over(self, context: u64, response: u64) -> Self {
        let available = if context == 0 {
            u64::MAX
        } else {
            context.saturating_sub(response)
        };
        Self {
            tokens: self
                .tokens
                .saturating_sub(usize::try_from(available).unwrap_or(usize::MAX)),
            bytes: self
                .bytes
                .saturating_sub(MAX_PROMPT_RESOURCE_BYTES - 64 * 1024),
            messages: self.messages.saturating_sub(MAX_INFERENCE_MESSAGES),
        }
    }
}
/// Exact escaped string length plus quotes, without allocating encoded text.
pub(super) fn json_string_bytes(s: &str) -> usize {
    s.as_bytes()
        .iter()
        .map(|&b| match b {
            b'"' | b'\\' | b'\n' | b'\r' | b'\t' | 8 | 12 => 2,
            0..=31 => 6,
            _ => 1,
        })
        .sum::<usize>()
        + 2
}
#[derive(Debug)]
struct Measured {
    value: Value,
    cost: Excess,
}
impl Measured {
    fn new(value: Value) -> Self {
        let content = value["content"].as_str().unwrap();
        let role = value["role"].as_str().unwrap();
        let cost = measure_message(role, content);
        Self { value, cost }
    }
}
pub(super) fn measured_text(role: &str, tokens: usize, escaped_content_bytes: usize) -> Excess {
    // Exact canonical {"content":"...","role":"..."} object + comma.
    Excess {
        tokens: tokens + 4,
        bytes: escaped_content_bytes + json_string_bytes(role) + 21,
        messages: 1,
    }
}
pub(super) fn measure_message(role: &str, content: &str) -> Excess {
    measured_text(
        role,
        rintawa_inference_contracts::estimated_tokens(content),
        json_string_bytes(content),
    )
}
fn finish(messages: Vec<Measured>, diagnostics: Vec<String>) -> (Vec<Value>, Vec<String>, Excess) {
    let mut total = Excess {
        tokens: 3,
        bytes: 1,
        messages: 0,
    };
    let values = messages
        .into_iter()
        .map(|m| {
            total.add(m.cost);
            m.value
        })
        .collect();
    (values, diagnostics, total)
}
#[cfg(test)]
pub(super) fn excess(messages: &Value, context: u64, response: u64) -> Excess {
    let rows = messages.as_array().expect("assembled prompt array");
    let available = if context == 0 {
        u64::MAX
    } else {
        context.saturating_sub(response)
    };
    let estimate = rows
        .iter()
        .map(|m| {
            rintawa_inference_contracts::estimated_tokens(m["content"].as_str().unwrap_or("")) + 4
        })
        .sum::<usize>()
        + 3;
    let length = serde_json::to_vec(messages)
        .map(|v| v.len())
        .unwrap_or(usize::MAX);
    Excess {
        tokens: estimate.saturating_sub(usize::try_from(available).unwrap_or(usize::MAX)),
        bytes: length.saturating_sub(MAX_PROMPT_RESOURCE_BYTES - 64 * 1024),
        messages: rows.len().saturating_sub(MAX_INFERENCE_MESSAGES),
    }
}
#[cfg(test)]
pub(super) fn fits(messages: &Value, context: u64, response: u64) -> bool {
    excess(messages, context, response).fits()
}

/// Expand ordinary identity macros once. Unknown/nested expressions remain
/// literal; replacements are never recursively interpreted as macro code.
fn expand_identity(text: &str, character: Option<&str>, player: Option<&str>) -> (String, bool) {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let mut unsupported = false;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let tail = &rest[start + 2..];
        let Some(end) = tail.find("}}") else {
            unsupported = true;
            out.push_str(&rest[start..]);
            return (out, unsupported);
        };
        let name = tail[..end].trim();
        let replacement = if name.eq_ignore_ascii_case("char") {
            character
        } else if name.eq_ignore_ascii_case("user") {
            player
        } else {
            None
        };
        if let Some(value) = replacement.filter(|s| !s.trim().is_empty()) {
            out.push_str(value);
        } else {
            unsupported = true;
            out.push_str(&rest[start..start + 2 + end + 2]);
        }
        rest = &tail[end + 2..];
    }
    out.push_str(rest);
    (out, unsupported)
}

struct Absolute<'a> {
    id: &'a str,
    depth: usize,
    role: u8,
    order: u64,
    content: String,
}
/// Insert at native conversational boundaries; guards and identity context
/// remain outside the configurable sequence. Group transcripts are compact
/// data blocks, so only depth zero can safely be represented there.
fn inject_absolute(
    prefix: &mut Vec<Measured>,
    sequence: Vec<(&str, Measured)>,
    absolute: Vec<Absolute<'_>>,
    grouped: bool,
    diagnostics: &mut Vec<String>,
) {
    let total = sequence
        .iter()
        .filter(|(id, _)| matches!(*id, "chatHistory" | "latest"))
        .count();
    let mut slots = std::collections::BTreeMap::<usize, Vec<Absolute<'_>>>::new();
    for injection in absolute {
        if grouped && injection.depth > 0 {
            diagnostics.push(format!("preset:unsupported-group-depth:{}", injection.id));
            continue;
        }
        if injection.depth > total {
            diagnostics.push(format!("preset:depth-clamped:{}", injection.id));
        }
        slots
            .entry(total.saturating_sub(injection.depth))
            .or_default()
            .push(injection);
    }
    let append = |out: &mut Vec<Measured>, slot: Option<Vec<Absolute<'_>>>| {
        if let Some(mut values) = slot {
            values.sort_by_key(|v| (std::cmp::Reverse(v.depth), v.order, v.role));
            // Same depth, order and role form one adjacent newline-separated
            // content block. The native selector/guard still follows them.
            let mut groups: Vec<Absolute<'_>> = Vec::new();
            for value in values {
                if let Some(last) = groups.last_mut().filter(|last| {
                    last.depth == value.depth
                        && last.order == value.order
                        && last.role == value.role
                }) {
                    last.content.push('\n');
                    last.content.push_str(&value.content);
                } else {
                    groups.push(value);
                }
            }
            out.extend(groups.into_iter().map(|v| Measured::new(json!({"role":(["user","assistant","system"][usize::from(v.role)]),"content":v.content}))));
        }
    };
    let mut seen = 0;
    for (id, message) in sequence {
        if matches!(id, "chatHistory" | "latest") {
            append(prefix, slots.remove(&seen));
            prefix.push(message);
            seen += 1;
            if seen == total {
                append(prefix, slots.remove(&seen));
            }
        } else {
            // No visible conversation: depth zero belongs before the
            // mandatory final selector and guard.
            if total == 0 && id == "nativeSuffix" {
                append(prefix, slots.remove(&0));
            }
            prefix.push(message);
        }
    }
    append(prefix, slots.remove(&0));
}

#[derive(Default)]
pub(super) struct Sections(Vec<(&'static str, Measured)>);
impl Sections {
    pub(super) fn push(&mut self, id: &'static str, message: Value) {
        self.0.push((id, Measured::new(message)));
    }
    pub(super) fn push_measured(&mut self, id: &'static str, value: Value, cost: Excess) {
        self.0.push((id, Measured { value, cost }));
    }
    pub(super) fn arrange(
        self,
        preset: &Value,
        character: Option<&str>,
        player: Option<&str>,
        grouped: bool,
    ) -> (Vec<Value>, Vec<String>, Excess) {
        if preset.is_null() {
            return finish(self.0.into_iter().map(|(_, v)| v).collect(), vec![]);
        }
        let mut by_id = std::collections::BTreeMap::<&str, Vec<Measured>>::new();
        let mut prefix = vec![];
        let mut suffix = vec![];
        let mut default_order = vec![];
        for (id, value) in self.0 {
            if id == "nativePrefix" || id == "nativeContext" {
                prefix.push(value);
            } else if id == "nativeSuffix" || id == "latest" {
                suffix.push((id, value));
            } else {
                if !by_id.contains_key(id) {
                    default_order.push(id);
                }
                by_id.entry(id).or_default().push(value);
            }
        }
        let prompts = preset["prompts"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let order = preset["order"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut omitted = vec![];
        let mut ordered = vec![];
        let mut absolute = vec![];
        // Tavern global order commonly uses 100001. Prefer that explicit
        // global entry; if only one order exists it is unambiguous.
        let entries = order
            .iter()
            .find(|r| r["characterId"] == 100001)
            .or_else(|| {
                if order.len() == 1 {
                    order.first()
                } else {
                    None
                }
            })
            .and_then(|r| r["entries"].as_array());
        let fallback;
        let entries = match entries {
            Some(a) => a.as_slice(),
            None => {
                fallback = prompts
                    .iter()
                    .filter_map(|p| {
                        p["identifier"]
                            .as_str()
                            .map(|id| json!({"identifier":id,"enabled":true}))
                    })
                    .collect::<Vec<_>>();
                if order.len() > 1 {
                    omitted.push("preset:ambiguous-order".to_owned());
                    &[]
                } else {
                    fallback.as_slice()
                }
            }
        };
        let mut seen = std::collections::BTreeSet::new();
        for entry in entries {
            let Some(id) = entry["identifier"].as_str() else {
                continue;
            };
            if !seen.insert(id) {
                continue;
            }
            let prompt = prompts.iter().find(|p| p["identifier"] == id);
            if entry["enabled"] != true {
                // Native identity, latest event and guard aren't configurable.
                by_id.remove(id);
                continue;
            }
            if let Some(p) = prompt {
                let position = p["injection_position"].as_u64().unwrap_or(0);
                if position > 1
                    || p["injection_trigger"]
                        .as_array()
                        .is_some_and(|v| !v.is_empty())
                {
                    omitted.push(format!("preset:unsupported-injection:{id}"));
                    continue;
                }
                if position == 1 && p["marker"] == true {
                    omitted.push(format!("preset:unsupported-injection:{id}"));
                    continue;
                }
                if p["marker"] != true
                    && let Some(content) = p["content"].as_str().filter(|s| !s.trim().is_empty())
                {
                    let role = p["role"].as_str().unwrap_or("system");
                    let (content, unsupported) = expand_identity(content, character, player);
                    if unsupported {
                        omitted.push(format!("preset:unsupported-macro:{id}"));
                    }
                    if position == 1 {
                        let priority = match role {
                            "user" => 0,
                            "assistant" => 1,
                            "system" => 2,
                            _ => {
                                omitted.push(format!("preset:unsupported-injection-role:{id}"));
                                continue;
                            }
                        };
                        absolute.push(Absolute {
                            id,
                            depth: usize::try_from(p["injection_depth"].as_u64().unwrap_or(4))
                                .unwrap_or(usize::MAX),
                            role: priority,
                            order: p["injection_order"].as_u64().unwrap_or(100),
                            content,
                        });
                        // Depth injections are not relative prompt sections.
                        continue;
                    }
                    if matches!(role, "system" | "developer" | "user" | "assistant") {
                        ordered.push((
                            "preset",
                            Measured::new(json!({"role":role,"content":content})),
                        ));
                    } else {
                        omitted.push(format!("preset:unsupported-role:{id}"));
                    }
                }
            }
            if let Some(rows) = by_id.remove(id) {
                ordered.extend(rows.into_iter().map(|value| (id, value)));
            } else if prompt.is_some_and(|p| p["marker"] == true) {
                omitted.push(format!("preset:unsupported-marker:{id}"));
            }
        }
        // Native sections not represented by a preset still participate.
        // Required identity/context is a protected native section.
        for id in default_order {
            if let Some(rows) = by_id.remove(id) {
                ordered.extend(rows.into_iter().map(|value| (id, value)));
            }
        }
        ordered.extend(suffix);
        inject_absolute(&mut prefix, ordered, absolute, grouped, &mut omitted);
        finish(prefix, omitted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn message(s: &str) -> Value {
        json!({"role":"system","content":s})
    }
    #[test]
    fn cached_wire_cost_matches_serialized_message_array() {
        let mut sections = Sections::default();
        for content in ["English words", "\u{0}\u{1}\n\t\r\\\"", "Привет 🦀"] {
            sections.push("nativePrefix", message(content));
        }
        let (messages, _, cost) = sections.arrange(&Value::Null, None, None, false);
        assert_eq!(cost.bytes, serde_json::to_vec(&messages).unwrap().len());
        let estimate = messages
            .iter()
            .map(|m| {
                rintawa_inference_contracts::estimated_tokens(m["content"].as_str().unwrap()) + 4
            })
            .sum::<usize>()
            + 3;
        assert_eq!(cost.tokens, estimate);
    }

    #[test]
    fn enabled_order_uses_known_markers_and_keeps_protected_latest_guard() {
        let mut sections = Sections::default();
        sections.push("nativePrefix", message("rules"));
        sections.push("nativeContext", message("identity"));
        sections.push("worldInfoBefore", message("lore"));
        sections.push("scenario", message("premise"));
        sections.push("chatHistory", message("old conversation"));
        sections.push("latest", message("latest event"));
        sections.push("nativeSuffix", message("guard"));
        let preset = json!({
            "prompts":[{"identifier":"custom","role":"developer","content":"custom instruction","injection_position":0,"injection_depth":4},{"identifier":"unknown","marker":true},{"identifier":"disabled","content":"unused"}],
            "order":[{"characterId":100001,"entries":[{"identifier":"scenario","enabled":true},{"identifier":"custom","enabled":true},{"identifier":"worldInfoBefore","enabled":true},{"identifier":"chatHistory","enabled":false},{"identifier":"unknown","enabled":true},{"identifier":"disabled","enabled":false}]}]
        });
        let (messages, diagnostics, _) =
            sections.arrange(&preset, Some("Ada"), Some("Player"), false);
        let texts = messages
            .iter()
            .map(|m| m["content"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            texts,
            [
                "rules",
                "identity",
                "premise",
                "custom instruction",
                "lore",
                "latest event",
                "guard"
            ]
        );
        assert_eq!(diagnostics, ["preset:unsupported-marker:unknown"]);
        assert_eq!(messages[3]["role"], "developer");
    }

    #[test]
    fn identity_macros_resolve_once_and_leave_unsupported_literal() {
        let (s, unknown) = expand_identity(
            "{{char}} / {{ user }} / {{random::{{char}}}} / {{other}}",
            Some("Ada {{user}}"),
            Some("Ира"),
        );
        assert_eq!(s, "Ada {{user}} / Ира / {{random::{{char}}}} / {{other}}");
        assert!(unknown);
        assert_eq!(
            expand_identity("{{user}}", None, None),
            ("{{user}}".into(), true)
        );
        assert_eq!(
            expand_identity("{{char}} greets {{user}}", Some("Ada"), Some("Ira")),
            ("Ada greets Ira".into(), false)
        );
    }
    #[test]
    fn absolute_injections_follow_depth_order_and_preserve_native_guard() {
        let layout = || {
            let mut sections = Sections::default();
            sections.push("nativePrefix", message("rules"));
            sections.push("nativeContext", message("identity"));
            sections.push("chatHistory", message("first"));
            sections.push("chatHistory", message("second"));
            sections.push("latest", message("latest"));
            sections.push("nativeSuffix", message("selector"));
            sections.push("nativeSuffix", message("guard"));
            sections
        };
        let preset = json!({"prompts":[
            {"identifier":"relative","role":"system","content":"{{char}} sees {{user}} and {{unknown}}"},
            {"identifier":"d1later","role":"system","content":"later","injection_position":1,"injection_depth":1,"injection_order":20},
            {"identifier":"d1early","role":"user","content":"earlier","injection_position":1,"injection_depth":1,"injection_order":10},
            {"identifier":"d1same","role":"user","content":"same","injection_position":1,"injection_depth":1,"injection_order":10},
            {"identifier":"d1tie","role":"assistant","content":"tie","injection_position":1,"injection_depth":1,"injection_order":10},
            {"identifier":"d2","content":"before second","injection_position":1,"injection_depth":2},
            {"identifier":"d0","content":"after latest","injection_position":1,"injection_depth":0}
        ],"order":[]});
        let (messages, diagnostics, _) = layout().arrange(&preset, Some("Ada"), Some("Ira"), false);
        let texts = messages
            .iter()
            .map(|m| m["content"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            texts,
            [
                "rules",
                "identity",
                "Ada sees Ira and {{unknown}}",
                "first",
                "before second",
                "second",
                "earlier\nsame",
                "tie",
                "later",
                "latest",
                "after latest",
                "selector",
                "guard"
            ]
        );
        assert_eq!(diagnostics, ["preset:unsupported-macro:relative"]);
        assert_eq!(messages[6]["role"], "user");
        assert_eq!(messages[7]["role"], "assistant");
        let (group, diagnostics, _) = layout().arrange(&preset, Some("Ada"), Some("Ira"), true);
        let texts = group
            .iter()
            .map(|m| m["content"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            texts,
            [
                "rules",
                "identity",
                "Ada sees Ira and {{unknown}}",
                "first",
                "second",
                "latest",
                "after latest",
                "selector",
                "guard"
            ]
        );
        assert!(diagnostics.contains(&"preset:unsupported-group-depth:d2".into()));
    }
}
