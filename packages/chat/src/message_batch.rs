//! Bounded owner-local loading of message and attribution properties.
use crate::{attribution::Attribution, model::Message};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub type MessageProperties = (Message, Option<Attribution>);
pub type MessageBatch = BTreeMap<Uuid, MessageProperties>;

pub fn decode(ids: &[Uuid], raw: &str) -> Result<BTreeMap<Uuid, MessageProperties>, &'static str> {
    let requested: BTreeSet<_> = ids.iter().copied().collect();
    let value: Value = serde_json::from_str(raw).map_err(|_| "invalid-stored-data")?;
    let properties = value["properties"]
        .as_array()
        .ok_or("invalid-stored-data")?;
    let mut values = BTreeMap::<Uuid, (Option<Message>, Option<Attribution>)>::new();
    for property in properties {
        let id = property["item"]
            .as_str()
            .and_then(|s| Uuid::parse_str(s).ok())
            .filter(|id| requested.contains(id))
            .ok_or("invalid-stored-data")?;
        let key = &property["key"];
        let slot = values.entry(id).or_default();
        match (key["id"].as_str(), key["version"].as_u64()) {
            (Some("rintawa.chat.message"), Some(2)) if slot.0.is_none() => {
                slot.0 = Some(
                    serde_json::from_value(property["data"].clone())
                        .map_err(|_| "invalid-stored-data")?,
                );
            }
            (Some("rintawa.chat.attribution"), Some(2)) if slot.1.is_none() => {
                let attribution: Attribution = serde_json::from_value(property["data"].clone())
                    .map_err(|_| "invalid-stored-data")?;
                attribution.validate().map_err(|_| "invalid-stored-data")?;
                slot.1 = Some(attribution);
            }
            _ => return Err("invalid-stored-data"),
        }
    }
    requested
        .into_iter()
        .map(|id| {
            let (message, attribution) = values.remove(&id).ok_or("invalid-stored-data")?;
            Ok((id, (message.ok_or("invalid-stored-data")?, attribution)))
        })
        .collect()
}

pub enum ReadFailure {
    TooLarge,
    Failed(&'static str),
}

/// Returns the longest attempted successful prefix, or None if even one
/// combined response exceeds the Host bound. The caller may then read that
/// one message and its attribution with independent property budgets.
pub fn read_prefix(
    ids: &[Uuid],
    mut read: impl FnMut(&[Uuid]) -> Result<String, ReadFailure>,
) -> Result<Option<(usize, MessageBatch)>, &'static str> {
    if ids.is_empty() || ids.len() > 64 {
        return Err("invalid-stored-data");
    }
    let mut count = ids.len();
    loop {
        match read(&ids[..count]) {
            Ok(raw) => return Ok(Some((count, decode(&ids[..count], &raw)?))),
            Err(ReadFailure::TooLarge) if count > 1 => count = count.div_ceil(2),
            Err(ReadFailure::TooLarge) => return Ok(None),
            Err(ReadFailure::Failed(code)) => return Err(code),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }
    fn message(id: Uuid) -> Value {
        json!({"item":id,"key":{"id":"rintawa.chat.message","version":2},"data":{"role":"assistant","text":"Hello","attachments":[],"revision":"1"}})
    }
    fn attribution(id: Uuid) -> Value {
        json!({"item":id,"key":{"id":"rintawa.chat.attribution","version":2},"data":{"kind":"actor","actorId":id,"name":"Ada","generatedBy":null}})
    }
    #[test]
    fn exact_properties_are_joined_by_message_id_independent_of_returned_order() {
        let raw =
            json!({"items":[],"properties":[attribution(id(2)),message(id(1)),message(id(2))]})
                .to_string();
        let values = decode(&[id(2), id(1), id(2)], &raw).unwrap();
        assert_eq!(values.len(), 2);
        assert_eq!(values[&id(2)].1.as_ref().unwrap().name, "Ada");
        assert!(values[&id(1)].1.is_none());
        for rows in [
            vec![message(id(1))],
            vec![message(id(1)), message(id(2)), message(id(2))],
            vec![message(id(1)), message(id(2)), attribution(id(3))],
        ] {
            assert_eq!(
                decode(
                    &[id(1), id(2)],
                    &json!({"items":[],"properties":rows}).to_string()
                ),
                Err("invalid-stored-data")
            );
        }
    }
    #[test]
    fn explicit_size_failure_halves_only_the_prefix_without_skipping_rows() {
        let ids = (1..=32).map(id).collect::<Vec<_>>();
        let mut attempts = vec![];
        let (count,values)=read_prefix(&ids,|part|{
            attempts.push(part.len());
            if part.len()>8 { return Err(ReadFailure::TooLarge); }
            Ok(json!({"items":[],"properties":part.iter().map(|id|message(*id)).collect::<Vec<_>>()}).to_string())
        }).unwrap().unwrap();
        assert_eq!(attempts, vec![32, 16, 8]);
        assert_eq!(count, 8);
        assert_eq!(values.keys().copied().collect::<Vec<_>>(), ids[..8]);
        assert!(
            read_prefix(&ids[..1], |_| Err(ReadFailure::TooLarge))
                .unwrap()
                .is_none()
        );
        assert_eq!(
            read_prefix(&ids, |_| Err(ReadFailure::Failed("unavailable"))),
            Err("unavailable")
        );
    }
}
