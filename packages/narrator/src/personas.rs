//! Page the World directory once per picker. Always read publications with live grants.
use crate::model::{Character, Result};
use serde::Serialize;
use std::collections::BTreeMap;
use std::ops::Bound::{Excluded, Unbounded};
use uuid::Uuid;

// Fits a 64 KiB reply even with fully escaped names (512 B) and titles (256 B).
const PAGE_SIZE: usize = 12;

#[derive(Default)]
pub(crate) struct Directory(BTreeMap<Uuid, String>);

#[derive(Serialize)]
pub(crate) struct Page {
    items: Vec<Persona>,
    next: Option<Uuid>,
    partial: bool,
}

#[derive(Serialize)]
struct Persona {
    id: Uuid,
    world: String,
    profile: Character,
}

pub(crate) enum Publication {
    Missing,
    Unavailable,
    Value(String),
}

impl Directory {
    pub(crate) fn page(
        &mut self,
        current: Uuid,
        after: Option<Uuid>,
        list: impl FnOnce() -> Result<BTreeMap<Uuid, String>>,
        mut read: impl FnMut(Uuid) -> Result<Publication>,
    ) -> Result<Page> {
        if after.is_none_or(|id| !self.0.contains_key(&id)) {
            self.0 = list()?;
            self.0.remove(&current);
        }
        let mut worlds = self.0.range((after.map_or(Unbounded, Excluded), Unbounded));
        let mut items = Vec::new();
        let mut partial = false;
        let mut next = None;
        for (&id, world) in worlds.by_ref().take(PAGE_SIZE) {
            next = Some(id);
            match read(id)? {
                Publication::Missing => {}
                Publication::Unavailable => partial = true,
                Publication::Value(raw) => match serde_json::from_str::<Character>(&raw) {
                    Ok(profile) if profile.validate().is_ok() => {
                        items.push(Persona {
                            id,
                            world: world.clone(),
                            profile,
                        });
                    }
                    _ => partial = true,
                },
            }
        }
        if worlds.next().is_none() {
            next = None;
            self.0.clear();
        }
        Ok(Page {
            items,
            next,
            partial,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pages_fit_the_wire_and_read_each_peer_once() {
        let mut directory = Directory::default();
        let current = Uuid::from_u128(3);
        let mut after = None;
        let mut seen = Vec::new();
        let asset = |media| json!({"digest":format!("sha256:{}", "a".repeat(64)), "size":"1234567","mediaType":media});
        let mut list_count = 0;
        loop {
            let page = directory.page(current, after, || {
                list_count += 1;
                Ok((1..=151).map(|n| (Uuid::from_u128(n), "\u{1}".repeat(256))).collect())
            }, |id| {
                seen.push(id);
                Ok(Publication::Value(json!({
                    "name":format!("{:04}{}",id.as_u128(),"\u{1}".repeat(508)),
                    "revision":"0","description":asset("text/plain"),"personality":asset("text/plain"),
                    "portrait":asset("image/png"),
                }).to_string()))
            }).unwrap();
            assert!(!page.partial);
            assert!(!page.items.is_empty());
            after = page.next;
            rintawa_execution_contracts::encode(&json!({"ok":true,"value":page})).unwrap();
            if after.is_none() {
                break;
            }
        }
        assert_eq!(list_count, 1);
        assert_eq!(seen.len(), 150);
        assert!(seen.windows(2).all(|ids| ids[0] < ids[1]));
        assert!(!seen.contains(&current));
        assert!(directory.0.is_empty());
    }

    #[test]
    fn empty_pages_advance_and_busy_peers_do_not_hide_valid_ones() {
        let mut directory = Directory::default();
        let list = || {
            Ok((1..=16)
                .map(|n| (Uuid::from_u128(n), n.to_string()))
                .collect())
        };
        let current = Uuid::nil();
        let first = directory
            .page(current, None, list, |_| Ok(Publication::Missing))
            .unwrap();
        assert!(first.items.is_empty() && !first.partial && first.next.is_some());
        let page = directory.page(current, first.next, list, |id| Ok(match id.as_u128() {
            13 => Publication::Unavailable,
            14 => Publication::Value("null".into()),
            15 => Publication::Value(r#"{"revision":"0","name":"Morgan","portrait":null,"description":null,"personality":null}"#.into()),
            _ => Publication::Missing,
        })).unwrap();
        assert!(page.partial && page.next.is_none());
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].profile.name, "Morgan");
        assert!(
            directory
                .page(current, None, list, |_| Err("persona-library-unavailable"))
                .is_err()
        );
    }
}
