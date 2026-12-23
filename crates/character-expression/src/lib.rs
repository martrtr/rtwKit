//! Passive, renderer-independent cues for a single character utterance.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

pub const OPERATION: &str = "publish-expression";
pub const INPUT: &str = "rintawa.output.expression@1";
const MAX_CUSTOM: usize = 16;
type Fields = &'static [(&'static str, Field)];

enum Field {
    Tag,
    Number(f64, f64),
    Group(Fields),
    Tags,
    Extensions,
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
    ("extensions", Field::Extensions),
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
            Field::Extensions => json!({"type":"array","maxItems":MAX_CUSTOM,
                "items":{"type":"object","additionalProperties":false,"required":["schema","name","value"],
                    "properties":{"schema":{"type":"string","pattern":"^[a-zA-Z0-9._-]{1,64}@[1-9][0-9]{0,8}$"},
                    "name":tag,"value":{"anyOf":[tag,{"type":"number"},{"type":"boolean"}]}}}}),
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
            Field::Extensions => {
                let items = value.as_array().ok_or("invalid-expression")?;
                let mut seen = std::collections::BTreeSet::new();
                if items.len() > MAX_CUSTOM
                    || items.iter().any(|item| {
                        !valid_extension(item)
                            || !seen.insert((item["schema"].as_str(), item["name"].as_str()))
                    })
                {
                    return Err("invalid-expression");
                }
                if items.is_empty() {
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
    normalize(&mut data, CUES).map_err(D::Error::custom)?;
    Ok(data)
}

pub fn valid_schema(s: &str) -> bool {
    s.rsplit_once('@').is_some_and(|(id, v)| {
        valid_tag(id)
            && (1..=9).contains(&v.len())
            && !v.starts_with('0')
            && v.bytes().all(|b| b.is_ascii_digit())
    })
}
fn valid_extension(item: &Value) -> bool {
    item.as_object().is_some_and(|o| o.len() == 3)
        && item["schema"].as_str().is_some_and(valid_schema)
        && item["name"].as_str().is_some_and(valid_tag)
        && (item["value"].is_number()
            || item["value"].is_boolean()
            || item["value"].as_str().is_some_and(valid_tag))
}

impl Expression {
    /// At the inference boundary only, keep independently valid groups and
    /// declared extension fields. Storage and publication use strict decoding.
    pub fn from_reply(value: Value, allows: impl Fn(&str, &str, &Value) -> bool) -> Option<Self> {
        let Value::Object(mut data) = value else {
            return None;
        };
        if let Some(Value::Array(items)) = data.get_mut("extensions") {
            let mut seen = std::collections::BTreeSet::new();
            items.truncate(MAX_CUSTOM);
            items.retain(|v| {
                if !valid_extension(v) {
                    return false;
                }
                let schema = v["schema"].as_str().unwrap();
                let name = v["name"].as_str().unwrap();
                allows(schema, name, &v["value"])
                    && seen.insert((schema.to_owned(), name.to_owned()))
            });
        }
        let mut result = Map::new();
        for (key, value) in data {
            let mut field = Map::from_iter([(key, value)]);
            if normalize(&mut field, CUES).is_ok() {
                result.append(&mut field);
            }
        }
        (!result.is_empty()).then_some(Self(result))
    }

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
    fn reject_invalid_ranges_types_and_unbounded_tags() {
        for cue in [
            json!({"face":{"blush":1.1}}),
            json!({"voice":{"pitch":0}}),
            json!({"voice":{"volume":-1}}),
            json!({"body":{"action":"run"}}),
            json!({"attention":"speaker"}),
            json!({"gesture":"wave"}),
            json!({"extensions":[{"schema":"example@1","name":"speed","value":[] }]}),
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
