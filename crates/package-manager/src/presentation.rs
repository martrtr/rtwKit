//! Shared optional package presentation descriptor. Archive reads remain owner-bound.
use serde::Deserialize;

#[derive(Deserialize)]
struct IconPresentation {
    icon: Option<Icon>,
}
#[derive(Deserialize)]
struct ReadmePresentation {
    readme: Option<Readme>,
}
#[derive(Deserialize)]
struct Readme {
    path: String,
}
#[derive(Deserialize)]
struct Icon {
    path: String,
    #[serde(default = "auto")]
    rendering: String,
}
fn auto() -> String {
    "auto".into()
}

pub fn icon_descriptor(bytes: &[u8]) -> Option<(String, String)> {
    let icon = serde_json::from_slice::<IconPresentation>(bytes)
        .ok()?
        .icon?;
    if !matches!(icon.rendering.as_str(), "auto" | "pixelated") || icon.path.is_empty() {
        return None;
    }
    // Core validates canonical archive paths on the subsequent read.
    Some((icon.path, icon.rendering))
}

/// Optional archive-relative README path; Core validates the path on read.
pub fn readme_descriptor(bytes: &[u8]) -> Option<String> {
    let path = serde_json::from_slice::<ReadmePresentation>(bytes)
        .ok()?
        .readme?
        .path;
    (!path.is_empty()).then_some(path)
}

/// Accept only small PNG/WebP thumbnails for the repeated UI catalog.
pub fn thumbnail_media(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() > 8 * 1024 {
        return None;
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() >= 24 && &bytes[12..16] == b"IHDR" {
        let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
        let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
        return (width > 0 && height > 0 && width <= 512 && height <= 512).then_some("image/png");
    }
    // WebP dimension encodings differ by VP8, VP8L and VP8X. Bound them in the browser
    // using the package manager's supported small raster format and image-only decoding.
    if bytes.len() >= 30 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        // Extended WebP: canvas dimensions are 24-bit little endian, minus one.
        let dimensions = if &bytes[12..16] == b"VP8X" {
            (
                1 + u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]),
                1 + u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]),
            )
        } else if &bytes[12..16] == b"VP8L" && bytes[20] == 0x2f {
            let bits = u32::from_le_bytes(bytes[21..25].try_into().ok()?);
            (1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff))
        } else if &bytes[12..16] == b"VP8 " && bytes[23..26] == [0x9d, 0x01, 0x2a] {
            (
                u32::from(u16::from_le_bytes(bytes[26..28].try_into().ok()?) & 0x3fff),
                u32::from(u16::from_le_bytes(bytes[28..30].try_into().ok()?) & 0x3fff),
            )
        } else {
            return None;
        };
        return (dimensions.0 > 0
            && dimensions.1 > 0
            && dimensions.0 <= 512
            && dimensions.1 <= 512)
            .then_some("image/webp");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn optional_readme_descriptor() {
        assert_eq!(
            readme_descriptor(br#"{"readme":{"path":"README.md"}}"#),
            Some("README.md".into())
        );
        assert_eq!(readme_descriptor(br#"{"icon":{"path":"logo.png"}}"#), None);
        assert_eq!(readme_descriptor(b"invalid"), None);
        assert_eq!(
            icon_descriptor(br#"{"icon":{"path":"logo.png"},"readme":false}"#),
            Some(("logo.png".into(), "auto".into()))
        );
        assert_eq!(
            readme_descriptor(br#"{"icon":false,"readme":{"path":"README.md"}}"#),
            Some("README.md".into())
        );
    }
    #[test]
    fn bounded_catalog_thumbnails() {
        let logo = include_bytes!("../../../packages/chat/logo.png");
        assert_eq!(thumbnail_media(logo), Some("image/png"));
        assert_eq!(thumbnail_media(b"<svg/>"), None);
        let mut oversized = logo.to_vec();
        oversized[16..20].copy_from_slice(&2048u32.to_be_bytes());
        assert_eq!(thumbnail_media(&oversized), None);
        assert_eq!(thumbnail_media(&vec![0; 8193]), None);
    }
}
