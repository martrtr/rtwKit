//! Public RTW Hub state. Installation receipts and explicit reactions are independent.
use k256::schnorr::SigningKey;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub type Receipts = BTreeMap<String, String>;

pub fn receipts(raw: &str) -> Option<Receipts> {
    let rows: Receipts = serde_json::from_str(raw).ok()?;
    for (digest, id) in &rows {
        if !digest
            .strip_prefix("sha256:")
            .is_some_and(|s| crate::feed::hex(s, 64))
            || !crate::hub::valid_id(id)
        {
            return None;
        }
    }
    Some(rows)
}

pub type Items = BTreeSet<String>;

pub fn content(installed: &Items, likes: &Items) -> String {
    json!({"installed":installed,"likes":likes}).to_string()
}

pub fn author(secret: &[u8]) -> Option<String> {
    let key = SigningKey::from_bytes(secret).ok()?;
    Some(hex::encode(key.verifying_key().to_bytes()))
}

pub struct Publication {
    pub id: String,
    pub message: String,
}

impl Publication {
    pub fn sign(content: &str, seconds: u64, secret: &[u8], aux: &[u8; 32]) -> Option<Self> {
        let key = SigningKey::from_bytes(secret).ok()?;
        let pubkey = hex::encode(key.verifying_key().to_bytes());
        let kind = 31997;
        let tags = [["d", "rtw-hub-v1"], ["t", "rtw-hub"]];
        let canonical = json!([0, pubkey, seconds, kind, tags, content]);
        let digest = Sha256::digest(canonical.to_string().as_bytes());
        let id = hex::encode(digest);
        let sig = hex::encode(key.sign_raw(&digest, aux).ok()?.to_bytes());
        let message = json!(["EVENT",{
            "id":id,"pubkey":pubkey,"created_at":seconds,"kind":kind,
            "tags":tags,"content":content,"sig":sig
        }])
        .to_string();
        Some(Self { id, message })
    }
    pub fn acknowledgement(&self, text: &str) -> Option<bool> {
        let response: Value = serde_json::from_str(text).ok()?;
        if response[0] != "OK" || response[1] != self.id {
            return None;
        }
        response[2].as_bool()
    }
}

// The relay is untrusted. Keep only the winning addressable event per public key.
#[derive(Default)]
pub struct Tally {
    events: BTreeMap<String, (u64, String, Items)>,
}
impl Tally {
    pub fn record(&mut self, event: &Value, now: u64) -> Option<()> {
        use k256::schnorr::{Signature, VerifyingKey};
        let seconds = event["created_at"].as_u64()?;
        let id = event["id"].as_str()?;
        let pk = event["pubkey"].as_str()?;
        let sig = event["sig"].as_str()?;
        let text = event["content"].as_str()?;
        let tags = &event["tags"];
        if event["kind"] != 31997
            || seconds > now.saturating_add(60)
            || tags != &json!([["d", "rtw-hub-v1"], ["t", "rtw-hub"]])
            || !crate::feed::hex(pk, 64)
            || !crate::feed::hex(id, 64)
            || !crate::feed::hex(sig, 128)
            || text.len() > 16 * 1024
            || self.events.len() >= 500 && !self.events.contains_key(pk)
        {
            return None;
        }
        if let Some((time, old, ..)) = self.events.get(pk)
            && (*time > seconds || *time == seconds && old.as_str() <= id)
        {
            return None;
        }
        let canonical = json!([0, pk, seconds, 31997, tags, text]);
        let hash = Sha256::digest(canonical.to_string().as_bytes());
        if hex::encode(hash) != id {
            return None;
        }
        let key = VerifyingKey::from_bytes(&hex::decode(pk).ok()?).ok()?;
        let signature = Signature::try_from(hex::decode(sig).ok()?.as_slice()).ok()?;
        key.verify_raw(&hash, &signature).ok()?;
        #[derive(serde::Deserialize)]
        struct State {
            likes: Items,
            installed: Items,
        }
        let data: State = serde_json::from_str(text).ok()?;
        if !data
            .likes
            .iter()
            .chain(&data.installed)
            .all(|s| crate::hub::valid_id(s))
        {
            return None;
        }
        self.events
            .insert(pk.to_owned(), (seconds, id.to_owned(), data.likes));
        Some(())
    }
    // The relay may still carry our previous reaction. Only count peers here.
    pub fn counts(self, local: Option<&str>) -> BTreeMap<String, usize> {
        let mut result = BTreeMap::new();
        for (author, (_, _, likes)) in self.events {
            if Some(author.as_str()) == local {
                continue;
            }
            for id in likes {
                *result.entry(id).or_default() += 1;
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use k256::schnorr::{Signature, VerifyingKey};

    #[test]
    fn public_snapshot_is_signed_and_acknowledged_by_exact_id() {
        let digest = format!("sha256:{}", "f".repeat(64));
        let rows = receipts(&json!({&digest:"author/theme"}).to_string()).unwrap();
        let ids = rows.into_values().collect();
        let data = content(&ids, &Items::new());
        assert_eq!(data, r#"{"installed":["author/theme"],"likes":[]}"#);
        let doc = Publication::sign(&data, 1777777777, &[9; 32], &[3; 32]).unwrap();
        let message: Value = serde_json::from_str(&doc.message).unwrap();
        let event = &message[1];
        assert_eq!(message[0], "EVENT");
        let key =
            VerifyingKey::from_bytes(&hex::decode(event["pubkey"].as_str().unwrap()).unwrap())
                .unwrap();
        let sig = Signature::try_from(
            hex::decode(event["sig"].as_str().unwrap())
                .unwrap()
                .as_slice(),
        )
        .unwrap();
        let bytes = serde_json::to_vec(&(
            0,
            &event["pubkey"],
            &event["created_at"],
            &event["kind"],
            &event["tags"],
            &event["content"],
        ))
        .unwrap();
        let hash = Sha256::digest(bytes);
        assert_eq!(event["id"], hex::encode(hash));
        key.verify_raw(&hash, &sig).unwrap();
        assert!(key.verify_raw(&[0; 32], &sig).is_err());
        assert_eq!(doc.acknowledgement(r#"["OK","another",true,""]"#), None);
        for ok in [true, false] {
            assert_eq!(
                doc.acknowledgement(&json!(["OK", doc.id, ok, ""]).to_string()),
                Some(ok)
            );
        }
    }
    #[test]
    fn verified_counts_ignore_replays_forgeries_and_superseded_likes() {
        let event = |time, secret, liked| {
            let likes = if liked {
                Items::from(["a/item".to_string()])
            } else {
                Items::new()
            };
            let msg = Publication::sign(
                &content(&Items::new(), &likes),
                time,
                &[secret; 32],
                &[1; 32],
            )
            .unwrap();
            serde_json::from_str::<Value>(&msg.message).unwrap()[1].clone()
        };
        let mut tally = Tally::default();
        let first = event(1, 3, true);
        tally.record(&first, 5).unwrap();
        assert!(tally.record(&first, 5).is_none());
        let mut forged = event(2, 3, false);
        forged["sig"] = json!("0".repeat(128));
        assert!(tally.record(&forged, 5).is_none());
        assert!(tally.record(&event(500, 4, true), 5).is_none());
        tally.record(&event(2, 4, true), 5).unwrap();
        tally.record(&event(3, 4, false), 5).unwrap();
        assert!(tally.record(&event(2, 4, true), 5).is_none());
        let local = author(&[3; 32]).unwrap();
        assert_eq!(local, first["pubkey"]);
        let mut other = Tally::default();
        other.record(&first, 5).unwrap();
        assert_eq!(other.counts(None)["a/item"], 1);
        tally.record(&event(4, 5, true), 5).unwrap();
        let peers = tally.counts(Some(&local));
        assert_eq!(peers["a/item"], 1, "only the other active voter counts");
    }
    #[test]
    fn malformed_receipts_fail_closed() {
        for bad in [
            "label",
            "../private",
            "author/sub/item",
            "alice/local file",
            "a/",
            "A/theme",
        ] {
            assert!(
                receipts(&json!({format!("sha256:{}","a".repeat(64)):bad}).to_string()).is_none()
            );
        }
        assert!(receipts(r#"{"local":"alice/theme"}"#).is_none());
        assert!(Publication::sign("{}", 1, &[0; 32], &[0; 32]).is_none());
    }
}
