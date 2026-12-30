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

#[derive(Clone, Deserialize, Serialize, PartialEq)]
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
#[derive(Deserialize, PartialEq)]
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
// The declaration must be a JSON object. A derived struct also accepts
// positional arrays, turning [] into an apparently empty declaration.
#[derive(Deserialize, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Contracts {
    Declaration {
        #[serde(default)]
        provides: Vec<String>,
        #[serde(default)]
        requires: Vec<String>,
    },
}
#[derive(Deserialize, Serialize)]
#[serde(untagged, deny_unknown_fields)]
enum WorldExtension {
    Build { subject: String, digest: String },
}
fn world_extensions<'de, D>(
    deserializer: D,
) -> std::result::Result<Option<Vec<WorldExtension>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let builds = Vec::deserialize(deserializer)?;
    let mut seen = std::collections::BTreeSet::new();
    if builds.len() > 128
        || builds
            .iter()
            .any(|WorldExtension::Build { subject, digest }| {
                subject.trim().is_empty()
                    || subject.len() > 128
                    || subject.chars().any(char::is_control)
                    || !digest
                        .strip_prefix("sha256:")
                        .is_some_and(|hash| feed::hex(hash, 64))
                    || !seen.insert(digest)
            })
    {
        return Err(serde::de::Error::custom("invalid World extensions"));
    }
    Ok(Some(builds))
}
#[derive(Deserialize, Serialize)]
pub struct Avatar {
    pub image: Blob,
    pixelated: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Previous {
    pub version: String,
    pub file: Blob,
    #[serde(skip_serializing_if = "Option::is_none")]
    contracts: Option<Contracts>,
}
#[derive(Deserialize, Serialize)]
pub struct Listing {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<Avatar>,
    #[serde(skip_serializing_if = "Option::is_none")]
    contracts: Option<Contracts>,
    #[serde(
        default,
        deserialize_with = "world_extensions",
        skip_serializing_if = "Option::is_none",
        rename = "worldExtensions"
    )]
    world_extensions: Option<Vec<WorldExtension>>,
    pub id: String,
    pub card: Card,
    pub platform: String,
    pub subject: Option<String>,
    pub content: String,
    pub file: Blob,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<Previous>,
    pub previews: Vec<Blob>,
}
impl Listing {
    pub fn use_channel_template(&mut self, file: Blob, version: String) {
        // Membership is signed for the original archive, not for the listing ID.
        self.world_extensions = None;
        self.history
            .retain(|entry| entry.file.digest != file.digest);
        self.file = file;
        self.card.version = version;
    }
}
pub type Items = BTreeMap<String, Listing>;

// An ordinary install must not silently become a rollback after a refresh.
pub struct Selection {
    pub id: String,
    pub digest: String,
    pub historical: bool,
}
impl Selection {
    pub fn unchanged(&self, before: &Items, after: &Items) -> bool {
        let (Ok((a, file, version)), Ok((b, next, label))) =
            (self.resolve(before), self.resolve(after))
        else {
            return false;
        };
        a.platform == b.platform
            && a.subject == b.subject
            && a.content == b.content
            && file == next
            && version == label
    }

    pub fn resolve<'a>(&self, items: &'a Items) -> Result<(&'a Listing, &'a Blob, &'a str)> {
        let row = items.get(&self.id).ok_or("stale-release")?;
        if self.historical {
            let old = row
                .history
                .iter()
                .find(|v| v.file.digest == self.digest)
                .ok_or("stale-release")?;
            Ok((row, &old.file, &old.version))
        } else if row.file.digest == self.digest {
            Ok((row, &row.file, &row.card.version))
        } else {
            Err("stale-release")
        }
    }
}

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
            || row.history.len() > 5
            || (row.world_extensions.is_some() && row.content != "rintawa.world-template@1")
            || row.previews.len() > 8
            || serde_json::to_vec(&row).map_err(|_| "invalid")?.len() > 48 * 1024
        {
            return Err("invalid");
        }
        row.file.check(&["rtw"], 256 * 1024 * 1024)?;
        for (i, old) in row.history.iter().enumerate() {
            old.file.check(&["rtw"], 256 * 1024 * 1024)?;
            if old.version.len() > 128
                || semver::Version::parse(&old.version).is_err()
                || (old.contracts.is_some() && row.subject.is_none())
                || old.file.digest == row.file.digest
                || row.history[..i]
                    .iter()
                    .any(|v| v.file.digest == old.file.digest)
            {
                return Err("invalid");
            }
        }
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
    fn world_membership_requires_a_bounded_template_declaration() {
        let hash = "a".repeat(64);
        let file =
            json!({"digest":format!("sha256:{hash}"),"file":format!("{hash}.rtw"),"bytes":123});
        let base = json!({"id":"user/world","content":"rintawa.world-template@1",
            "card":{"name":"World","summary":"","version":"1.0.0","license":"MIT"},
            "platform":"any","previews":[],"file":file});
        let load = |row: serde_json::Value| -> Result<serde_json::Value> {
            let bytes = serde_json::to_vec(&json!([row])).unwrap();
            let digest = format!("{:x}", Sha256::digest(&bytes));
            let page = Blob {
                digest: format!("sha256:{digest}"),
                file: format!("{digest}.json"),
                bytes: bytes.len() as u64,
            };
            let mut items = Items::new();
            append(&mut items, &page, &bytes)?;
            Ok(json!(items["user/world"]))
        };
        assert!(load(base.clone()).unwrap().get("worldExtensions").is_none());
        let mut row = base.clone();
        row["worldExtensions"] = json!([]);
        assert_eq!(load(row.clone()).unwrap()["worldExtensions"], json!([]));
        let exact =
            json!({"subject":"developer.story","digest":format!("sha256:{}", "b".repeat(64))});
        row["worldExtensions"] = json!([exact]);
        assert_eq!(
            load(row.clone()).unwrap()["worldExtensions"],
            json!([exact])
        );
        let mut template: Listing = serde_json::from_value(row.clone()).unwrap();
        let next = "c".repeat(64);
        template.use_channel_template(
            Blob {
                digest: format!("sha256:{next}"),
                file: format!("{next}.rtw"),
                bytes: 456,
            },
            "dev · 12345678".into(),
        );
        assert!(json!(template).get("worldExtensions").is_none());

        for invalid in [
            json!(null),
            json!([exact, exact]),
            json!([{"subject":" ","digest":exact["digest"]}]),
            json!([{"subject":"developer.story","digest":"sha256:ABC"}]),
            json!([["developer.story", exact["digest"]]]),
            json!([{"subject":"developer.story","digest":exact["digest"],"extra":true}]),
            json!(vec![exact.clone(); 129]),
        ] {
            row["worldExtensions"] = invalid;
            assert!(load(row.clone()).is_err());
        }
        row["content"] = json!("rintawa.extension@1");
        row["subject"] = json!("developer.story");
        row["worldExtensions"] = json!([]);
        assert!(load(row).is_err());
        let mut old = base;
        old["history"] = json!([{"version":"0.1.0","file":file,
            "worldExtensions":[]}]);
        assert!(load(old).is_err());
    }
    #[test]
    fn history_is_bounded_and_requires_an_explicit_choice_in_the_latest_page() {
        let file = |c: char| {
            let hash = c.to_string().repeat(64);
            json!({"file":format!("{hash}.rtw"),"digest":format!("sha256:{hash}"),"bytes":123})
        };
        let previous = |c| json!({"version":"1.0.0","file":file(c)});
        let load = |history: serde_json::Value| -> Result<Items> {
            let rows = json!([{
                "id":"user/story", "subject":"user.story", "platform":"any",
                "content":"rintawa.extension@1","previews":[], "file":file('a'),
                "card":{"name":"Story","version":"1.0.0","license":"MIT","summary":""},
                "contracts":{"requires":["story@2"]},
                "history":history,
            }]);
            let bytes = serde_json::to_vec(&rows).unwrap();
            let digest = format!("{:x}", Sha256::digest(&bytes));
            let page = Blob {
                digest: format!("sha256:{digest}"),
                file: format!("{digest}.json"),
                bytes: bytes.len() as u64,
            };
            let mut items = Items::new();
            append(&mut items, &page, &bytes)?;
            Ok(items)
        };
        let mut rebuild = previous('b');
        rebuild["contracts"] = json!({"requires":["story@1"]});
        let items = load(json!([rebuild,{"version":"0.9.0","file":file('c')},
            {"version":"0.8.0","file":file('d'),"contracts":{}}]))
        .unwrap();
        let row = json!(items["user/story"]);
        assert_eq!(row["contracts"]["requires"], json!(["story@2"]));
        assert_eq!(
            row["history"][0]["contracts"]["requires"],
            json!(["story@1"])
        );
        assert!(row["history"][1].get("contracts").is_none());
        assert_eq!(
            row["history"][2]["contracts"],
            json!({"provides":[],"requires":[]})
        );
        for invalid in [json!({"requires":"story@1"}), json!([]), json!([[], []])] {
            rebuild["contracts"] = invalid;
            assert!(load(json!([rebuild])).is_err());
        }
        let choice = |c, historical| Selection {
            id: "user/story".into(),
            digest: file(c)["digest"].as_str().unwrap().into(),
            historical,
        };
        assert!(choice('a', false).resolve(&items).is_ok());
        assert!(choice('a', true).resolve(&items).is_err());
        assert!(choice('b', false).resolve(&items).is_err());
        let same = choice('b', true);
        assert_eq!(same.resolve(&items).unwrap().1.digest, same.digest);
        assert_eq!(choice('c', true).resolve(&items).unwrap().2, "0.9.0");
        assert!(
            same.resolve(&load(json!([previous('c')])).unwrap())
                .is_err()
        );
        assert!(same.resolve(&Items::new()).is_err());
        let mut next = load(json!([previous('b')])).unwrap();
        assert!(same.unchanged(&items, &next));
        next.get_mut("user/story").unwrap().platform = "linux-x86_64".into();
        assert!(!same.unchanged(&items, &next));
        assert!(!same.unchanged(&items, &load(json!([])).unwrap()));
        assert!(load(json!([previous('a')])).is_err());
        assert!(load(json!([previous('b'), previous('b')])).is_err());
        assert!(load(json!(['b', 'c', 'd', 'e', 'f'].map(previous))).is_ok());
        assert!(load(json!(['b', 'c', 'd', 'e', 'f', '0'].map(previous))).is_err());
        for (field, value) in [
            ("/file/bytes", json!(0)),
            ("/file/file", json!("../file.rtw")),
            ("/file/digest", json!(file('e')["digest"])),
            ("/version", json!("latest")),
        ] {
            let mut old = previous('b');
            *old.pointer_mut(field).unwrap() = value;
            assert!(load(json!([old])).is_err());
        }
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
