//! Advisory metadata for an immutable application archive. The launcher
//! independently authenticates the installed bytes and the exact build.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
#[derive(Deserialize)]
struct Envelope {
    manifest: String,
    signature: String,
}

pub fn public_key(value: &str) -> Result<VerifyingKey, &'static str> {
    let key = STANDARD.decode(value).map_err(|_| "signature")?;
    let key = VerifyingKey::try_from(key.as_slice()).map_err(|_| "signature")?;
    Ok(key)
}
pub fn authenticate(bytes: &[u8], key: &VerifyingKey) -> Result<Vec<u8>, &'static str> {
    let envelope: Envelope = serde_json::from_slice(bytes).map_err(|_| "invalid")?;
    let message = STANDARD.decode(envelope.manifest).map_err(|_| "invalid")?;
    let signature = STANDARD
        .decode(envelope.signature)
        .map_err(|_| "signature")?;
    let signature = Signature::from_slice(&signature).map_err(|_| "signature")?;
    key.verify_strict(&message, &signature)
        .map_err(|_| "signature")?;
    Ok(message)
}

const RELEASES: &str = "https://github.com/martrtr/rintawa/releases/download/updates-";

pub enum Source {
    Official,
    Mirror(String),
}

impl Source {
    pub fn index(&self, channel: &str, platform: &str) -> String {
        match self {
            Self::Official => format!("{RELEASES}{channel}/{platform}.json"),
            Self::Mirror(base) => format!("{base}/{channel}/{platform}.json"),
        }
    }

    pub fn archive(&self, channel: &str, hash: &str) -> String {
        match self {
            Self::Official => format!("{RELEASES}{channel}/{hash}.rtw"),
            Self::Mirror(base) => format!("{base}/archives/{hash}.rtw"),
        }
    }
}

// GitHub issues a short-lived URL for each asset. Never accept an arbitrary
// destination from the index, or follow redirects from mirrors or the CDN.
pub fn github_asset(from: &str, to: &str) -> bool {
    crate::hub::github::redirect(from, to)
        || (from.starts_with(RELEASES) || from.starts_with(crate::kit::SOURCE))
            && to.starts_with("https://release-assets.githubusercontent.com/")
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Build {
    pub version: String,
    pub commit: String,
    pub channel: String,
    pub platform: String,
    pub build: u64,
}

#[derive(Deserialize)]
struct Commit {
    commit: String,
    subject: String,
    behind: u32,
    date: String,
}

#[derive(Deserialize)]
struct Feed {
    identity: Build,
    digest: String,
    bytes: u64,
    history: Vec<Commit>,
}

#[derive(Serialize)]
pub struct Release {
    pub identity: Build,
    pub digest: String,
    pub bytes: u64,
    behind: Option<u32>,
    notes: String,
    #[serde(rename = "installedDate")]
    installed_date: Option<String>,
}

pub(crate) fn hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl Release {
    pub fn parse(
        bytes: &[u8],
        current: &Build,
        channel: &str,
    ) -> Result<Option<Self>, &'static str> {
        let Feed {
            identity,
            digest,
            bytes,
            history,
        } = serde_json::from_slice(bytes).map_err(|_| "invalid")?;
        if identity.platform != current.platform {
            return Err("platform");
        }
        if identity.channel != channel
            || identity.build == 0
            || !hex(&identity.commit, 40)
            || identity.version.is_empty()
            || identity.version.len() > 64
            || !identity
                .version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-+_".contains(&b))
            || !digest.strip_prefix("sha256:").is_some_and(|s| hex(s, 64))
            || !(1..=540 * 1024 * 1024).contains(&bytes)
            || history
                .first()
                .is_none_or(|entry| entry.commit != identity.commit || entry.behind != 0)
            || history
                .windows(2)
                .any(|pair| pair[1].behind <= pair[0].behind)
            || history.iter().any(|entry| {
                !hex(&entry.commit, 40)
                    || entry.date.len() != 10
                    || !entry.date.bytes().enumerate().all(|(i, b)| {
                        if matches!(i, 4 | 7) {
                            b == b'-'
                        } else {
                            b.is_ascii_digit()
                        }
                    })
            })
        {
            return Err("invalid");
        }
        if channel == current.channel && identity.build <= current.build {
            return Ok(None);
        }

        let installed = history
            .iter()
            .position(|entry| entry.commit == current.commit)
            .filter(|n| *n > 0);
        let mut notes = String::new();
        let mut date = "";
        for entry in history.iter().take(installed.unwrap_or(history.len())) {
            if notes.len() >= 12_000 {
                break;
            }
            if date != entry.date {
                date = &entry.date;
                if !notes.is_empty() {
                    notes.push('\n');
                }
                notes.push_str(&format!("## {date}\n\n"));
            }
            let subject: String = entry
                .subject
                .chars()
                .filter(|c| !c.is_control())
                .take(240)
                .collect();
            notes.push_str(&format!("- {subject}  ·  {}\n", &entry.commit[..8]));
        }
        Ok(Some(Self {
            identity,
            digest,
            bytes,
            behind: installed
                .filter(|_| channel == current.channel)
                .map(|i| history[i].behind),
            installed_date: installed.map(|i| history[i].date.clone()),
            notes,
        }))
    }

    pub fn badge(&self) -> serde_json::Value {
        serde_json::json!({"componentId":"settings","behind":self.behind})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn official_and_mirror_downloads_have_separate_redirect_policies() {
        let url = Source::Official.index("dev", "windows-x86_64");
        assert_eq!(url, format!("{RELEASES}dev/windows-x86_64.json"));
        let asset = "https://release-assets.githubusercontent.com/file?signature=example";
        assert!(github_asset(&url, asset));
        assert!(github_asset(
            &format!("{}dev/linux-x86_64.json", crate::kit::SOURCE),
            asset
        ));
        assert!(github_asset(
            &Source::Official.archive("main", "hash"),
            asset
        ));
        assert!(!github_asset(asset, asset));
        assert!(!github_asset(
            &url,
            "https://release-assets.githubusercontent.com.example/file"
        ));
        assert!(!github_asset(
            &url,
            "https://release-assets.githubusercontent.com@example.com/file"
        ));
        let mirror = Source::Mirror("https://example.com".into());
        assert_eq!(
            mirror.archive("dev", "hash"),
            "https://example.com/archives/hash.rtw"
        );
        assert!(!github_asset(&mirror.index("dev", "linux-x86_64"), asset));
    }

    #[test]
    fn count_only_known_commits_and_validate_platform_channel_digest_and_order() {
        let mut current = Build {
            version: "1".into(),
            platform: "linux-x86_64".into(),
            channel: "main".into(),
            commit: "a".repeat(40),
            build: 1,
        };
        let mut doc = json!({
            "identity":Build{build:80,commit:"c".repeat(40),..current.clone()},
            "bytes":2000,"digest":format!("sha256:{}", "f".repeat(64)),
            "history":([("c",0),("b",1),("a",27)].map(|(letter,behind)| json!({"commit":letter.repeat(40),"behind":behind,"date":"2026-12-17","subject":letter})))
        });
        let parse = |current: &Build, doc: &serde_json::Value| {
            Release::parse(&serde_json::to_vec(doc).unwrap(), current, "main")
        };
        let release = parse(&current, &doc).unwrap().unwrap();
        assert_eq!(release.badge()["behind"], 27);
        assert!(!release.notes.contains("aaaaaaaa"));
        current.commit = "d".repeat(40);
        assert!(parse(&current, &doc).unwrap().unwrap().behind.is_none());
        current.build = 80;
        assert!(parse(&current, &doc).unwrap().is_none());
        current.build = 90;
        assert!(parse(&current, &doc).unwrap().is_none());
        current.channel = "dev".into();
        let switched = parse(&current, &doc).unwrap().unwrap();
        assert_eq!(switched.identity.build, 80);
        assert_eq!(switched.behind, None);
        current.channel = "main".into();
        let mut invalid = doc.clone();
        invalid["identity"]["build"] = json!(0);
        assert!(parse(&current, &invalid).is_err());
        current.build = 1;
        for (field, value) in [
            ("channel", "dev"),
            ("platform", "other"),
            ("commit", "short"),
        ] {
            let mut invalid = doc.clone();
            invalid["identity"][field] = json!(value);
            assert!(parse(&current, &invalid).is_err());
        }
        doc["digest"] = json!("sha256:../../other");
        assert!(parse(&current, &doc).is_err());
    }
}
