use serde::{
    Deserialize, Deserializer, Serialize,
    de::{self, DeserializeOwned, MapAccess, SeqAccess, Visitor},
};
use serde_json::{Map, Number, Value};
use std::fmt;

/// A field with this deserializer is required even when its value can be null.
pub fn required_option<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    Option::deserialize(d)
}

struct Unique(Value);
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Unique;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("JSON without duplicate keys")
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Unique, E> {
                Ok(Unique(Value::Bool(v)))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Unique, E> {
                Number::from_f64(v)
                    .map(|n| Unique(Value::Number(n)))
                    .ok_or_else(|| E::custom("invalid number"))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_none<E: de::Error>(self) -> Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Unique, A::Error> {
                let mut rows = Vec::new();
                while let Some(Unique(v)) = a.next_element()? {
                    rows.push(v)
                }
                Ok(Unique(Value::Array(rows)))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Unique, A::Error> {
                let mut rows = Map::new();
                while let Some(key) = a.next_key::<String>()? {
                    if rows.contains_key(&key) {
                        return Err(de::Error::custom("duplicate key"));
                    }
                    let Unique(v) = a.next_value()?;
                    rows.insert(key, v);
                }
                Ok(Unique(Value::Object(rows)))
            }
        }
        d.deserialize_any(V)
    }
}
pub fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, &'static str> {
    if bytes.len() > crate::MAX_MESSAGE {
        return Err("message-too-large");
    }
    let Unique(value) = serde_json::from_slice(bytes).map_err(|_| "invalid-request")?;
    serde_json::from_value(value).map_err(|_| "invalid-request")
}
pub fn encode<T: Serialize>(v: &T) -> Result<Vec<u8>, &'static str> {
    let bytes = serde_json::to_vec(v).map_err(|_| "invalid-response")?;
    if bytes.len() > crate::MAX_MESSAGE {
        return Err("message-too-large");
    }
    Ok(bytes)
}

/// UUID fields are canonical lower-case hyphenated strings on the wire.
pub fn canonical_uuid<'de, D: Deserializer<'de>>(d: D) -> Result<uuid::Uuid, D::Error> {
    let raw = String::deserialize(d)?;
    let id = raw.parse::<uuid::Uuid>().map_err(de::Error::custom)?;
    if id.to_string() != raw {
        return Err(de::Error::custom("noncanonical UUID"));
    }
    Ok(id)
}

fn uuid_from_wire<E: de::Error>(raw: String) -> Result<uuid::Uuid, E> {
    let id = raw.parse::<uuid::Uuid>().map_err(E::custom)?;
    if id.to_string() != raw {
        return Err(E::custom("noncanonical UUID"));
    }
    Ok(id)
}
pub fn canonical_uuid_option<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<uuid::Uuid>, D::Error> {
    Option::<String>::deserialize(d)?
        .map(uuid_from_wire)
        .transpose()
}
pub fn canonical_uuid_vec<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<uuid::Uuid>, D::Error> {
    Vec::<String>::deserialize(d)?
        .into_iter()
        .map(uuid_from_wire)
        .collect()
}
pub fn canonical_uuid_page<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<crate::context::Page<uuid::Uuid>, D::Error> {
    let page = crate::context::Page::<String>::deserialize(d)?;
    Ok(crate::context::Page {
        items: page
            .items
            .into_iter()
            .map(uuid_from_wire)
            .collect::<Result<_, D::Error>>()?,
        next: page.next,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Debug, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        #[serde(deserialize_with = "required_option")]
        after: Option<String>,
        value: Value,
    }
    #[test]
    fn strict_envelope_and_nested_duplicate_keys() {
        assert_eq!(
            decode::<Input>(br#"{"after":null,"value":{"x":1,"x":2}}"#).unwrap_err(),
            "invalid-request"
        );
        assert!(decode::<Input>(br#"{"value":{}}"#).is_err());
        assert!(decode::<Input>(br#"{"after":null,"value":{},"extra":1}"#).is_err());
        let v = decode::<Input>(br#"{"after":null,"value":{"x":1}}"#).unwrap();
        assert!(v.after.is_none());
        assert_eq!(v.value["x"], 1);
    }
}
