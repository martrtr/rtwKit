use serde::Deserialize;

const MAX_CONTRIBUTIONS: usize = 16;
const MAX_CONTRIBUTION_BYTES: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub struct ProvidedContract {
    pub id: String,
    pub version: u32,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Contribution {
    pub point: String,
    pub payload: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ComponentIcon {
    pub path: String,
    #[serde(default = "auto_rendering")]
    pub rendering: String,
}

fn auto_rendering() -> String {
    "auto".into()
}

// Presentation is optional: malformed icon metadata must not reject a valid UI.
fn optional_icon<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Option<ComponentIcon>, D::Error> {
    let value = toml::Value::deserialize(value)?;
    Ok(value.try_into::<ComponentIcon>().ok().filter(|icon| {
        !icon.path.is_empty() && matches!(icon.rendering.as_str(), "auto" | "pixelated")
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub struct Descriptor {
    pub entry: String,
    pub title: String,
    #[serde(default, deserialize_with = "optional_icon")]
    pub icon: Option<ComponentIcon>,
    #[serde(default)]
    pub host_shell: bool,
    #[serde(default = "launchable_by_default")]
    pub launchable: bool,
    #[serde(default)]
    pub world_only: bool,
    #[serde(default)]
    pub provides: Vec<ProvidedContract>,
    #[serde(default)]
    pub contributions: Vec<Contribution>,
    /// Public catalog metadata. Never registers a transport responder.
    #[serde(skip)]
    pub offers: Vec<Contribution>,
}

fn launchable_by_default() -> bool {
    true
}

// Keep the declaration grammar in sync with Core's validate_transport_point.
fn valid_point(point: &str) -> bool {
    point.len() <= 256
        && point.split('/').count() <= 5
        && point.split('/').all(|segment| {
            segment
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
                && segment.len() <= 64
                && !segment.contains("..")
                && segment
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
}

impl Descriptor {
    /// Keep the web-bundle@2 entry grammar independent of catalog revisions.
    /// Do not project transport replies (including permissions) into the catalog.
    pub fn load_offers(&mut self, bytes: &[u8]) -> Result<(), ()> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Catalog {
            offers: Vec<Contribution>,
        }
        if bytes.len() > MAX_CONTRIBUTION_BYTES {
            return Err(());
        }
        let Catalog { offers } =
            toml::from_str(std::str::from_utf8(bytes).map_err(|_| ())?).map_err(|_| ())?;
        // Count JSON escaping as well. The shell requests up to 32 entries at a time.
        if self.contributions.len() + offers.len() > MAX_CONTRIBUTIONS
            || !offers.iter().all(|offer| valid_point(&offer.point))
            || serde_json::to_vec(&offers).map_err(|_| ())?.len() > 16 * 1024
        {
            return Err(());
        }
        self.offers = offers;
        Ok(())
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, ()> {
        let descriptor: Self =
            toml::from_str(std::str::from_utf8(bytes).map_err(|_| ())?).map_err(|_| ())?;
        if descriptor.title.trim().is_empty()
            || descriptor.title.chars().count() > 128
            || descriptor.provides.len() > 8
            || descriptor.contributions.len() > MAX_CONTRIBUTIONS
            || descriptor
                .contributions
                .iter()
                .map(|c| c.payload.len())
                .sum::<usize>()
                > MAX_CONTRIBUTION_BYTES
        {
            return Err(());
        }
        let mut points = std::collections::HashSet::new();
        if !descriptor
            .contributions
            .iter()
            .all(|c| valid_point(&c.point) && points.insert(&c.point))
        {
            return Err(());
        }
        Ok(descriptor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_offers_are_bounded_and_distinct_from_transport() {
        let row = "[[offers]]\npoint = 'example/editor/v1'\npayload = '{}'\n";
        assert!(Descriptor::parse(format!("{BASE}{row}").as_bytes()).is_err());
        let mut descriptor = Descriptor::parse(BASE.as_bytes()).unwrap();
        descriptor
            .load_offers(format!("{row}{row}").as_bytes())
            .unwrap();
        assert_eq!(descriptor.offers.len(), 2);
        assert!(descriptor.contributions.is_empty());
        for bad in [
            row.replace("v1", "*"),
            row.replace("{}", &"\\".repeat(8192)),
            row.repeat(17),
        ] {
            assert!(descriptor.load_offers(bad.as_bytes()).is_err());
            assert_eq!(descriptor.offers.len(), 2);
        }
    }

    #[test]
    fn all_stock_web_components_keep_the_v2_entry_and_valid_publications() {
        use std::{fs, path::Path};
        let mut checked = 0;
        let packages = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        for directory in fs::read_dir(packages).unwrap() {
            let root = directory.unwrap().path();
            if !root.join("rtwkit.toml").is_file() {
                continue;
            }
            let manifest = fs::read_to_string(root.join("manifest.toml")).unwrap();
            let manifest: toml::Value = toml::from_str(&manifest).unwrap();
            for item in manifest["components"].as_array().unwrap() {
                if item["target"].as_str() != Some(crate::presentation::WEB_TARGET) {
                    continue;
                }
                let entry = item["entry"].as_str().unwrap();
                let mut view =
                    Descriptor::parse(&fs::read(root.join(entry)).unwrap()).expect(entry);
                if view.host_shell {
                    continue;
                }
                let file = root.join(format!("{entry}.offers.toml"));
                let data = fs::read(&file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
                view.load_offers(&data).expect(entry);
                assert!(!view.offers.is_empty());
                for offer in view.offers {
                    let payload: serde_json::Value =
                        serde_json::from_str(&offer.payload).expect(entry);
                    assert!(payload["id"].is_string(), "{entry}");
                }
                checked += 1;
            }
        }
        assert!(checked >= 18);
    }

    const BASE: &str = "entry = 'web/index.html'\ntitle = 'View'\n";

    #[test]
    fn descriptor_accepts_opaque_utf8_and_has_explicit_launchability() {
        let default = Descriptor::parse(BASE.as_bytes()).unwrap();
        assert!(default.launchable);
        assert!(!default.world_only);
        assert_eq!(default.title, "View");
        assert_eq!(default.entry, "web/index.html");
        assert!(!default.host_shell);
        let text = format!(
            "{BASE}launchable = false\nworld-only = true\n[[provides]]\nid = 'test.renderer'\nversion = 1\n[[contributions]]\npoint = 'foo/bar-v1'\npayload = '☀ opaque bytes'"
        );
        let value = Descriptor::parse(text.as_bytes()).unwrap();
        assert!(!value.launchable);
        assert!(value.world_only);
        assert_eq!(value.provides[0].id, "test.renderer");
        assert_eq!(value.provides[0].version, 1);
        assert_eq!(value.contributions[0].payload, "☀ opaque bytes");
    }

    #[test]
    fn descriptor_rejects_unknown_fields_and_invalid_transport_points() {
        for fields in [
            "settings = true",
            "pinned = true",
            "[[contributions]]\npoint = 'a'\npayload = 'b'\nowner = 'forged'",
            "[[contributions]]\npoint = 'a/*'\npayload = 'b'",
            "[[contributions]]\npoint = 'a/a..b'\npayload = 'b'",
            "[[contributions]]\npoint = 'a/b/c/d/e/f'\npayload = 'b'",
            "[[contributions]]\npoint = 'a//b'\npayload = 'b'",
            "[[contributions]]\npoint = '/a'\npayload = 'b'",
            "[[contributions]]\npoint = 'a'\npayload = 'b'\n[[contributions]]\npoint = 'a'\npayload = 'c'",
        ] {
            assert!(
                Descriptor::parse(format!("{BASE}{fields}").as_bytes()).is_err(),
                "{fields}"
            );
        }
    }

    #[test]
    fn descriptor_bounds_count_and_total_payload_bytes() {
        let mut descriptor = BASE.to_owned();
        let payload = "é".repeat(MAX_CONTRIBUTION_BYTES / 2 / MAX_CONTRIBUTIONS);
        for index in 0..MAX_CONTRIBUTIONS {
            descriptor.push_str(&format!(
                "[[contributions]]\npoint = 'point/{index}'\npayload = '{payload}'\n"
            ));
        }
        assert!(Descriptor::parse(descriptor.as_bytes()).is_ok());
        let oversized = descriptor.replacen(&payload, &format!("{payload}x"), 1);
        assert!(Descriptor::parse(oversized.as_bytes()).is_err());
        descriptor.push_str("[[contributions]]\npoint = 'point/extra'\npayload = ''");
        assert!(Descriptor::parse(descriptor.as_bytes()).is_err());
    }
}
