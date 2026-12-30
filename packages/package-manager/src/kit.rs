//! The installer and Packages authenticate exactly the same release manifest.
use crate::feed::hex;
#[cfg(test)]
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::VerifyingKey;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub const SOURCE: &str = "https://github.com/martrtr/rtwKit/releases/download/recommended-";
const KEY: &str = "dVd3R0RZkT/g6we0mbSqZIeY0aymxN9e368sM3RhZow=";

#[derive(Deserialize)]
struct Manifest {
    format: u32,
    channel: String,
    platform: String,
    commit: String,
    packages: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    id: Option<String>,
    hub: Option<String>,
    // The publisher adds this map only to recommended General packages.
    // Its grants are never copied into the user composition.
    runtime: Option<BTreeMap<String, Vec<String>>>,
    #[serde(default)]
    requires: BTreeMap<String, String>,
    version: Option<String>,
    digest: String,
    bytes: u64,
}

#[derive(Serialize)]
pub struct Package {
    pub digest: String,
    pub version: String,
    pub bytes: u64,
    pub recommended: bool,
}

pub struct Template {
    pub digest: String,
    pub bytes: u64,
    requires: BTreeMap<String, String>,
}

impl Template {
    pub fn matches(&self, active: &BTreeMap<String, Vec<String>>) -> bool {
        self.requires.iter().all(
            |(id, hash)| matches!(active.get(id).map(Vec::as_slice), Some([only]) if only == hash),
        )
    }
}

#[derive(Serialize)]
pub struct Kit {
    pub commit: String,
    #[serde(skip)]
    pub templates: BTreeMap<String, Template>,
    pub packages: BTreeMap<String, Package>,
}

impl Kit {
    // Admission uses the signed digest and live selections. A recommended
    // addition may not overwrite any General copy, including disabled slots.
    pub fn download_queue(
        &self,
        selected: &[(&str, &str)],
        digests: &[String],
        recommended: bool,
    ) -> Result<VecDeque<String>, &'static str> {
        let requested: BTreeSet<_> = digests.iter().collect();
        if requested.is_empty() || requested.len() != digests.len() {
            return Err("identity");
        }
        let queue: VecDeque<_> = self
            .packages
            .iter()
            .filter(|(id, package)| {
                requested.contains(&package.digest)
                    && if recommended {
                        package.recommended
                            && selected.iter().all(|(subject, _)| *subject != id.as_str())
                    } else {
                        selected.iter().any(|(subject, digest)| {
                            *subject == id.as_str() && *digest != package.digest
                        })
                    }
            })
            .map(|(id, _)| id.clone())
            .collect();
        if queue.len() != requested.len() {
            return Err("identity");
        }
        Ok(queue)
    }

    pub fn parse(bytes: &[u8], platform: &str, channel: &str) -> Result<Self, &'static str> {
        let key = crate::feed::public_key(KEY)?;
        Self::verify(bytes, platform, channel, &key)
    }

    fn verify(
        bytes: &[u8],
        platform: &str,
        channel: &str,
        key: &VerifyingKey,
    ) -> Result<Self, &'static str> {
        let message = crate::feed::authenticate(bytes, key)?;
        let doc: Manifest = serde_json::from_slice(&message).map_err(|_| "invalid")?;
        if doc.platform != platform {
            return Err("platform");
        }
        if doc.format != 1
            || doc.channel != channel
            || !matches!(channel, "main" | "dev")
            || !hex(&doc.commit, 40)
        {
            return Err("identity");
        }
        let mut packages = BTreeMap::new();
        let mut templates = BTreeMap::new();
        let mut digests = BTreeSet::new();
        for entry in doc.packages {
            if entry.id.is_none() && entry.hub.is_none() {
                continue;
            }
            if !(1..=256 * 1024 * 1024).contains(&entry.bytes)
                || !entry
                    .digest
                    .strip_prefix("sha256:")
                    .is_some_and(|s| hex(s, 64))
                || !digests.insert(entry.digest.clone())
            {
                return Err("invalid");
            }
            if let Some(hub) = entry.hub {
                if entry.id.is_some()
                    || !crate::hub::valid_id(&hub)
                    || entry.requires.is_empty()
                    || templates.contains_key(&hub)
                {
                    return Err("invalid");
                }
                templates.insert(
                    hub,
                    Template {
                        digest: entry.digest,
                        bytes: entry.bytes,
                        requires: entry.requires,
                    },
                );
                continue;
            }
            let id = entry.id.ok_or("invalid")?;
            let version = entry.version.ok_or("invalid")?;
            if id.is_empty()
                || id.len() > 160
                || version.is_empty()
                || version.len() > 64
                || packages.contains_key(&id)
            {
                return Err("invalid");
            }
            packages.insert(
                id,
                Package {
                    digest: entry.digest,
                    version,
                    bytes: entry.bytes,
                    recommended: entry.runtime.is_some(),
                },
            );
        }
        for template in templates.values() {
            if template
                .requires
                .iter()
                .any(|(id, hash)| packages.get(id).is_none_or(|p| p.digest != *hash))
            {
                return Err("identity");
            }
        }
        let kit = Self {
            templates,
            commit: doc.commit,
            packages,
        };
        if kit.packages.is_empty()
            || serde_json::to_vec(&kit).map_err(|_| "invalid")?.len() > 48 * 1024
        {
            return Err("invalid");
        }
        Ok(kit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::{Value, json};

    #[test]
    fn authenticates_exact_bytes_before_trusting_package_identity() {
        let key = SigningKey::from_bytes(&[17; 32]);
        let platform = "linux-x86_64";
        let row = json!({"id":"example","version":"0.1.0","bytes":32,"digest":format!("sha256:{}", "b".repeat(64))});
        let doc = json!({"format":1,"platform":platform,"commit":"a".repeat(40),"channel":"dev",
            "packages":[row,{"file":"template.rtw","bytes":4,"digest":"other"}]});
        let signed = |doc: &Value| {
            let body = serde_json::to_vec(doc).unwrap();
            serde_json::to_vec(&json!({"manifest":STANDARD.encode(&body),"signature":STANDARD.encode(key.sign(&body).to_bytes())})).unwrap()
        };
        let verify = |data: &[u8]| Kit::verify(data, platform, "dev", &key.verifying_key());
        let data = signed(&doc);
        assert_eq!(verify(&data).unwrap().packages.len(), 1);
        assert!(!verify(&data).unwrap().packages["example"].recommended);
        let mut recommended = doc.clone();
        recommended["packages"][0]["runtime"] = json!({"backend":["background-task"]});
        recommended["packages"][0]["recommended"] = json!(false);
        let kit = verify(&signed(&recommended)).unwrap();
        assert!(kit.packages["example"].recommended);
        assert_eq!(json!(kit)["packages"]["example"]["recommended"], true);
        let digest = &kit.packages["example"].digest;
        let request = std::slice::from_ref(digest);
        let offered = VecDeque::from(["example".to_owned()]);
        assert_eq!(kit.download_queue(&[], request, true).unwrap(), offered);
        let existing = [("example", "old")];
        assert_eq!(
            kit.download_queue(&existing, request, false).unwrap(),
            offered
        );
        for selected in [existing, [("example", digest.as_str())]] {
            assert!(kit.download_queue(&selected, request, true).is_err());
        }
        assert!(kit.download_queue(&[], request, false).is_err());
        for invalid in [
            vec![],
            vec![digest.clone(), digest.clone()],
            vec![digest.clone(), "stale".into()],
        ] {
            assert!(kit.download_queue(&[], &invalid, true).is_err());
        }
        recommended["packages"][0]
            .as_object_mut()
            .unwrap()
            .remove("runtime");
        recommended["packages"][0]["recommended"] = json!(true);
        let optional = verify(&signed(&recommended)).unwrap();
        assert!(!optional.packages["example"].recommended);
        assert_eq!(
            optional.download_queue(&[], request, true).unwrap_err(),
            "identity"
        );
        recommended["packages"][0]["runtime"] = json!("background-task");
        assert!(matches!(verify(&signed(&recommended)), Err("invalid")));
        assert!(matches!(
            Kit::parse(&data, platform, "dev"),
            Err("signature")
        ));
        assert!(matches!(
            Kit::verify(&data, "windows-x86_64", "dev", &key.verifying_key()),
            Err("platform")
        ));
        assert!(matches!(
            Kit::verify(&data, platform, "main", &key.verifying_key()),
            Err("identity")
        ));
        let mut stable = doc.clone();
        stable["channel"] = json!("main");
        assert!(Kit::verify(&signed(&stable), platform, "main", &key.verifying_key()).is_ok());
        let mut tampered: Value = serde_json::from_slice(&data).unwrap();
        tampered["manifest"] = json!(STANDARD.encode(b"{}"));
        assert!(matches!(
            verify(&serde_json::to_vec(&tampered).unwrap()),
            Err("signature")
        ));
        for (key, value) in [
            ("digest", json!("sha256:../other")),
            ("bytes", json!(0)),
            ("bytes", json!(268435457)),
        ] {
            let mut invalid = doc.clone();
            invalid["packages"][0][key] = value;
            assert!(verify(&signed(&invalid)).is_err());
        }
        let mut linked = doc.clone();
        linked["packages"][1] = json!({"hub":"owner/template","bytes":24,"digest":format!("sha256:{}", "c".repeat(64)),
            "requires":{"example":row["digest"]}});
        let kit = verify(&signed(&linked)).unwrap();
        let template = &kit.templates["owner/template"];
        assert_eq!(template.bytes, 24);
        assert_eq!(template.digest, linked["packages"][1]["digest"]);
        let pin = kit.packages["example"].digest.clone();
        for builds in [vec![], vec!["other".into()], vec![pin.clone(), pin.clone()]] {
            assert!(!template.matches(&BTreeMap::from([("example".into(), builds)])));
        }
        assert!(template.matches(&BTreeMap::from([("example".into(), vec![pin])])));
        linked["packages"][1]["requires"]["example"] = json!("stale");
        assert!(matches!(verify(&signed(&linked)), Err("identity")));
        let mut duplicate = doc.clone();
        duplicate["packages"][1] = row;
        assert!(verify(&signed(&duplicate)).is_err());
    }
}
