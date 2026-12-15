//! Passive, renderer-independent cues for a single character utterance.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

const MAX_CUSTOM: usize = 16;
type Fields = &'static [(&'static str, Field)];

enum Field {
    Tag,
    Number(f64, f64),
    Group(Fields),
    Tags,
}

use Field::{Group, Number, Tag, Tags};

const CUES: Fields = &[
    ("emotion", Tag),
    ("intensity", Number(0.0, 1.0)),
    (
        "face",
        Group(&[
            ("expression", Tag),
            ("gaze", Tag),
            ("blush", Number(0.0, 1.0)),
        ]),
    ),
    (
        "body",
        Group(&[("gesture", Tag), ("posture", Tag), ("headMovement", Tag)]),
    ),
    ("attention", Group(&[("target", Tag)])),
    (
        "voice",
        Group(&[
            ("style", Tag),
            ("rate", Number(0.25, 4.0)),
            ("pitch", Number(0.25, 4.0)),
            ("volume", Number(0.0, 1.0)),
        ]),
    ),
    ("nonverbal", Tag),
    ("custom", Tags),
];

pub fn valid_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 64
        && tag
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
}

/// Chat stores sparse objects. Strict inference providers require every
/// declared key, so their schema represents an omitted cue with null.
fn object_schema(fields: Fields, strict: bool) -> Value {
    let tag = json!({"type":"string","pattern":"^[a-zA-Z0-9._-]{1,64}$"});
    let mut properties = Map::new();
    for (name, field) in fields {
        let mut schema = match field {
            Tag => tag.clone(),
            Number(min, max) => json!({"type":"number","minimum":min,"maximum":max}),
            Group(group) => object_schema(group, strict),
            Tags => json!({"type":"array","items":tag,"maxItems":MAX_CUSTOM}),
        };
        if strict {
            schema = json!({"anyOf":[schema,{"type":"null"}]});
        }
        properties.insert((*name).into(), schema);
    }
    let mut schema = json!({"type":"object","additionalProperties":false,"properties":properties});
    if strict {
        schema["required"] = json!(properties.keys().collect::<Vec<_>>());
    }
    schema
}

pub fn schema() -> Value {
    object_schema(CUES, false)
}
pub fn inference_schema() -> Value {
    object_schema(CUES, true)
}

/// Keep validation and both JSON schemas on the same field definitions.
fn normalize(data: &mut Map<String, Value>, fields: Fields) -> Result<(), &'static str> {
    for (name, value) in data.iter_mut() {
        let (_, field) = fields
            .iter()
            .find(|(key, _)| *key == name)
            .ok_or("invalid-expression")?;
        if value.is_null() {
            continue;
        }
        match field {
            Tag if value.as_str().is_some_and(valid_tag) => (),
            Number(min, max) if value.as_f64().is_some_and(|n| (*min..=*max).contains(&n)) => (),
            Group(group) => {
                let child = value.as_object_mut().ok_or("invalid-expression")?;
                normalize(child, group)?;
                if child.is_empty() {
                    *value = Value::Null;
                }
            }
            Tags => {
                let tags = value.as_array_mut().ok_or("invalid-expression")?;
                if tags.len() > MAX_CUSTOM
                    || !tags.iter().all(|v| v.as_str().is_some_and(valid_tag))
                {
                    return Err("invalid-expression");
                }
                let mut seen = std::collections::BTreeSet::new();
                tags.retain(|tag| seen.insert(tag.as_str().unwrap().to_owned()));
                if tags.is_empty() {
                    *value = Value::Null;
                }
            }
            _ => return Err("invalid-expression"),
        }
    }
    data.retain(|_, v| !v.is_null());
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(transparent)]
pub struct Expression(#[serde(deserialize_with = "parse")] Map<String, Value>);

fn parse<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Map<String, Value>, D::Error> {
    use serde::de::Error;
    let mut data = Map::<String, Value>::deserialize(d)?;
    // Accept the original flat draft on input. Persist a single canonical shape.
    for name in ["gesture", "posture"] {
        if let Some(tag) = data.remove(name).filter(|v| !v.is_null()) {
            let body = data.entry("body").or_insert_with(|| json!({}));
            if body.is_null() {
                *body = json!({});
            }
            let body = body
                .as_object_mut()
                .ok_or_else(|| D::Error::custom("invalid-expression"))?;
            if body.get(name).is_none_or(Value::is_null) {
                body.insert(name.into(), tag);
            }
        }
    }
    if let Some(target) = data.get_mut("attention").filter(|v| v.is_string()) {
        *target = json!({"target":target});
    }
    normalize(&mut data, CUES).map_err(D::Error::custom)?;
    Ok(data)
}

impl Expression {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn normalized(input: Value) -> Value {
        json!(serde_json::from_value::<Expression>(input).unwrap())
    }

    #[test]
    fn each_field_works_alone() {
        for cue in [
            json!({"emotion":"wonder"}),
            json!({"intensity":0}),
            json!({"face":{"expression":"soft_smile"}}),
            json!({"face":{"gaze":"away"}}),
            json!({"face":{"blush":0.2}}),
            json!({"body":{"gesture":"wave"}}),
            json!({"body":{"posture":"relaxed"}}),
            json!({"body":{"headMovement":"tilt_left"}}),
            json!({"attention":{"target":"speaker"}}),
            json!({"voice":{"style":"warm"}}),
            json!({"voice":{"rate":0.95}}),
            json!({"voice":{"pitch":1.05}}),
            json!({"voice":{"volume":0}}),
            json!({"nonverbal":"giggle"}),
            json!({"custom":["my.avatar.ear_twitch","tail_wag"]}),
        ] {
            assert_eq!(normalized(cue.clone()), cue);
        }
    }

    #[test]
    fn null_fields_and_duplicate_custom_cues_are_removed() {
        let input = json!({"face":{"gaze":null},"body":null,"voice":{"style":"soft","pitch":null},
            "custom":["tail_wag","ear_twitch","tail_wag"]});
        assert_eq!(
            normalized(input),
            json!({"voice":{"style":"soft"},"custom":["tail_wag","ear_twitch"]})
        );
        assert_eq!(
            normalized(json!({"custom":[],"attention":{},"emotion":null})),
            json!({})
        );
    }

    #[test]
    fn flat_draft_is_read_with_nested_fields_taking_precedence() {
        assert_eq!(
            normalized(
                json!({"attention":"speaker","gesture":"wave","posture":"stand","body":{"gesture":"nod"}})
            ),
            json!({"attention":{"target":"speaker"},"body":{"gesture":"nod","posture":"stand"}})
        );
    }

    #[test]
    fn reject_invalid_ranges_types_and_unbounded_tags() {
        for cue in [
            json!({"face":{"blush":1.1}}),
            json!({"voice":{"pitch":0}}),
            json!({"voice":{"volume":-1}}),
            json!({"body":{"action":"run"}}),
            json!({"custom":["bad tag"]}),
            json!({"custom":["x".repeat(65)]}),
            json!({"custom":vec!["x";17]}),
            json!({"custom":[{"name":"tag"}]}),
            json!({"custom":"ear_twitch"}),
        ] {
            assert!(serde_json::from_value::<Expression>(cue).is_err());
        }
    }

    #[test]
    fn strict_schema_accepts_null_for_every_key_while_storage_is_sparse() {
        fn check(sparse: &Value, strict: &Value) {
            assert!(sparse.get("required").is_none());
            let fields = sparse["properties"].as_object().unwrap();
            let required = strict["required"].as_array().unwrap();
            assert_eq!(fields.len(), required.len());
            for (key, value) in fields {
                assert!(required.contains(&json!(key)));
                let choices = &strict["properties"][key]["anyOf"];
                assert_eq!(choices[1], json!({"type":"null"}));
                if value["type"] == "object" {
                    check(value, &choices[0])
                } else {
                    assert_eq!(value, &choices[0])
                }
            }
        }
        check(&schema(), &inference_schema());
    }
}
