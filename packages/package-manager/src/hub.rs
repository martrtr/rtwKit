//! Signed Hub format. Transport, activation and social state are independent.
use crate::feed;
use ed25519_dalek::VerifyingKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub type Result<T> = std::result::Result<T, &'static str>;
pub const KEY: &str = "/+uR6YdYMQ++TWOlfmn0t77im7Uvx++aePAFmZ5tW8U=";
const PAGE: u64 = 120 * 1024;

pub mod github {
    pub const INDEX: &str =
        "https://github.com/martrtr/rtw-hub/releases/latest/download/index.json";
    const RELEASES: &str = "https://github.com/martrtr/rtw-hub/releases/download/";
    pub fn object(file: &str) -> String {
        format!("{RELEASES}objects/{file}")
    }
    pub fn counts(page: u32) -> String {
        format!(
            "https://api.github.com/repos/martrtr/rtw-hub/releases/487092856/assets?per_page=30&page={page}"
        )
    }
    pub fn redirect(from: &str, to: &str) -> bool {
        if from == INDEX {
            return to
                .strip_prefix(RELEASES)
                .and_then(|s| s.strip_prefix("snapshot-"))
                .and_then(|s| s.strip_suffix("/index.json"))
                .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()));
        }
        from.starts_with(RELEASES)
            && to.starts_with("https://release-assets.githubusercontent.com/")
    }
}
pub fn valid_id(id: &str) -> bool {
    let slug = |s: &str| {
        (1..=64).contains(&s.len())
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    };
    id.split_once('/').is_some_and(|(a, b)| slug(a) && slug(b))
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Blob {
    pub digest: String,
    pub file: String,
    pub bytes: u64,
}
impl Blob {
    fn check(&self, extensions: &[&str], limit: u64) -> Result<()> {
        let hash = self
            .digest
            .strip_prefix("sha256:")
            .filter(|s| feed::hex(s, 64))
            .ok_or("invalid")?;
        if !(1..=limit).contains(&self.bytes)
            || !extensions
                .iter()
                .any(|ext| self.file == format!("{hash}.{ext}"))
        {
            return Err("invalid");
        }
        Ok(())
    }
    pub fn verify(&self, data: &[u8]) -> Result<()> {
        if data.len() as u64 != self.bytes
            || format!("sha256:{:x}", Sha256::digest(data)) != self.digest
        {
            return Err("signature");
        }
        Ok(())
    }
}
#[derive(Deserialize)]
pub struct Index {
    format: u32,
    source: String,
    channel: String,
    pub sequence: u64,
    pub count: usize,
    pub pages: Vec<Blob>,
}
impl Index {
    pub fn parse(bytes: &[u8], key: &VerifyingKey, floor: u64) -> Result<Self> {
        let body = feed::authenticate(bytes, key)?;
        let index: Self = serde_json::from_slice(&body).map_err(|_| "invalid")?;
        if index.format != 1 || index.source != "rtw-hub" || index.channel != "main" {
            return Err("identity");
        }
        if index.sequence < floor.max(1) {
            return Err("stale-release");
        }
        if !(1..=10_000).contains(&index.count)
            || index.pages.is_empty()
            || index.pages.len() > index.count
        {
            return Err("invalid");
        }
        let mut total = 0;
        for page in &index.pages {
            page.check(&["json"], PAGE)?;
            total += page.bytes;
        }
        if total > 8 * 1024 * 1024 {
            return Err("invalid");
        }
        Ok(index)
    }
}

#[derive(Deserialize, Serialize)]
pub struct Card {
    name: String,
    pub version: String,
    summary: String,
    license: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    changes: Vec<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Contracts {
    #[serde(default)]
    provides: Vec<String>,
    #[serde(default)]
    requires: Vec<String>,
}
#[derive(Deserialize, Serialize)]
pub struct Avatar {
    pub image: Blob,
    pixelated: bool,
}
#[derive(Deserialize, Serialize)]
pub struct Listing {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<Avatar>,
    #[serde(skip_serializing_if = "Option::is_none")]
    contracts: Option<Contracts>,
    pub id: String,
    pub card: Card,
    pub platform: String,
    pub subject: Option<String>,
    pub content: String,
    pub file: Blob,
    pub previews: Vec<Blob>,
}
pub type Items = BTreeMap<String, Listing>;

// Use only display fields. The actual permission review always inspects the RTW.
pub fn append(items: &mut Items, page: &Blob, bytes: &[u8]) -> Result<()> {
    page.verify(bytes)?;
    let rows: Vec<Listing> = serde_json::from_slice(bytes).map_err(|_| "invalid")?;
    if rows.is_empty() || items.len() + rows.len() > 10_000 {
        return Err("invalid");
    }
    for row in rows {
        if !valid_id(&row.id)
            || row.card.name.is_empty()
            || row.card.version.is_empty()
            || row.content.is_empty()
            || (row.content == "rintawa.extension@1") != row.subject.is_some()
            || row.previews.len() > 8
            || serde_json::to_vec(&row).map_err(|_| "invalid")?.len() > 48 * 1024
        {
            return Err("invalid");
        }
        row.file.check(&["rtw"], 256 * 1024 * 1024)?;
        if let Some(avatar) = &row.avatar {
            avatar
                .image
                .check(&["webp", "png", "gif", "jpeg"], 256 * 1024)?;
        }
        for p in &row.previews {
            if p.file.ends_with(".webm") || p.file.ends_with(".mp4") {
                p.check(&["webm", "mp4"], 8 * 1024 * 1024)?;
            } else {
                p.check(&["webp", "png", "gif", "jpeg"], 4 * 1024 * 1024)?;
            }
        }
        if items.insert(row.id.clone(), row).is_some() {
            return Err("identity");
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;
    #[test]
    fn snapshot_and_objects_are_bound_to_source_and_sequence() {
        let key = SigningKey::from_bytes(&[23; 32]);
        let hash = "a".repeat(64);
        let obj =
            json!({"digest":format!("sha256:{hash}"),"file":format!("{hash}.rtw"),"bytes":123});
        let rows = json!([{"id":"user/story","content":"user.book@1","card":{"name":"Story","summary":"A book","version":"1.0.0","license":"MIT"},"platform":"any","previews":[],"file":obj}]);
        let bytes = rows.to_string();
        let h = format!("{:x}", Sha256::digest(bytes.as_bytes()));
        let page =
            json!({"digest":format!("sha256:{h}"),"file":format!("{h}.json"),"bytes":bytes.len()});
        let mut root = json!({"format":1,"source":"rtw-hub","channel":"main","sequence":5,"count":1,"pages":[page]});
        let sign = |root: &serde_json::Value| {
            let msg = serde_json::to_vec(root).unwrap();
            json!({"manifest":STANDARD.encode(&msg),"signature":STANDARD.encode(key.sign(&msg).to_bytes())}).to_string()
        };
        let signed = sign(&root);
        let parse = |text: &str, n| Index::parse(text.as_bytes(), &key.verifying_key(), n);
        let index = parse(&signed, 5).unwrap();
        assert!(parse(&signed, 6).is_err());
        assert!(Index::parse(signed.as_bytes(), &feed::public_key(KEY).unwrap(), 1).is_err());
        let mut items = Items::new();
        let page = &index.pages[0];
        assert!(append(&mut items, page, b"[]").is_err());
        append(&mut items, page, bytes.as_bytes()).unwrap();
        assert!(append(&mut items, page, bytes.as_bytes()).is_err());
        assert_eq!(items["user/story"].content, "user.book@1");
        root["pages"][0]["file"] = json!("../p.json");
        assert!(parse(&sign(&root), 1).is_err());
        root["source"] = json!("other");
        assert!(matches!(parse(&sign(&root), 1), Err("identity")));
    }
    #[test]
    fn media_files_are_bound_to_their_hash_type_and_size() {
        let hash = "1".repeat(64);
        let blob = |ext: &str, size: u64| json!({"digest":format!("sha256:{hash}"),"file":format!("{hash}.{ext}"),"bytes":size});
        let accepts = |avatar: &str, clip: &str, size: u64| {
            let page = json!([{
                "id":"author/item","content":"example.book@1","platform":"any",
                "card":{"name":"Book","summary":"Story","version":"1.0.0","license":"MIT"},
                "file":blob("rtw",200),
                "avatar":{"image":blob(avatar,512),"pixelated":false},
                "previews":[blob("png",4096),blob(clip,size)]
            }]);
            let data = serde_json::to_vec(&page).unwrap();
            let digest = format!("{:x}", Sha256::digest(&data));
            let descriptor = Blob {
                digest: format!("sha256:{digest}"),
                file: format!("{digest}.json"),
                bytes: data.len() as u64,
            };
            append(&mut Items::new(), &descriptor, &data).is_ok()
        };
        for format in ["png", "webp", "gif", "jpeg"] {
            assert!(accepts(format, format, 4 * 1024 * 1024));
            assert!(!accepts(format, format, 4 * 1024 * 1024 + 1));
        }
        assert!(accepts("png", "webm", 8 * 1024 * 1024));
        assert!(accepts("webp", "mp4", 1000));
        assert!(!accepts("mp4", "mp4", 1000));
        assert!(!accepts("png", "../demo.mp4", 1000));
        assert!(!accepts("png", "webm", 8 * 1024 * 1024 + 1));
        assert!(!accepts("png", "png", 4 * 1024 * 1024 + 1));
    }
    #[test]
    fn only_fixed_snapshot_and_cdn_redirects() {
        let target = github::INDEX.replace("latest/download", "download/snapshot-1");
        assert!(github::redirect(github::INDEX, &target));
        assert!(!github::redirect(
            github::INDEX,
            &target.replace("snapshot-1", "../../main")
        ));
        assert!(!github::redirect(
            &target,
            "https://release-assets.githubusercontent.com.invalid/test"
        ));
        assert!(github::redirect(
            &github::object("test"),
            "https://release-assets.githubusercontent.com/test"
        ));
        assert!(github::counts(1).ends_with("page=1"));
    }
}
