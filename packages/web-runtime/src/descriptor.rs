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
    #[serde(default)]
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
    pub fn parse(bytes: &[u8]) -> Result<Self, ()> {
        let descriptor: Self =
            toml::from_str(std::str::from_utf8(bytes).map_err(|_| ())?).map_err(|_| ())?;
        if descriptor.title.trim().is_empty()
            || descriptor.title.chars().count() > 128
            || descriptor.provides.len() > 8
            || descriptor.contributions.len() + descriptor.offers.len() > MAX_CONTRIBUTIONS
            || !descriptor.offers.iter().all(|offer| valid_point(&offer.point))
            // Bound the actual serialized size, including JSON escaping. A batch
            // of 32 catalog entries must fit in a single shell response.
            || serde_json::to_vec(&descriptor.offers).map_err(|_| ())?.len() > 16 * 1024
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
        let descriptor = Descriptor::parse(format!("{BASE}{row}{row}").as_bytes()).unwrap();
        assert_eq!(descriptor.offers.len(), 2);
        assert!(descriptor.contributions.is_empty());
        for bad in [
            row.replace("v1", "*"),
            row.replace("{}", &"\\".repeat(8192)),
            row.repeat(17),
        ] {
            assert!(Descriptor::parse(format!("{BASE}{bad}").as_bytes()).is_err());
        }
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
