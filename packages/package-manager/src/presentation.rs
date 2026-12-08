//! Optional package presentation policy; Core only supplies bounded file bytes.
pub use rintawa_package_manager::presentation::icon_descriptor;
use std::io::Cursor;

/// Resolve a relative Markdown image within the exact archive; never a network URL.
pub fn readme_image_path(readme: &str, image: &str) -> Option<String> {
    if image.is_empty() || image.starts_with('/') || image.contains([':', '\\', '?', '#', '%']) {
        return None;
    }
    let mut parts: Vec<&str> = readme.split('/').collect();
    parts.pop();
    for part in image.split('/') {
        match part {
            "." => {}
            ".." => {
                parts.pop()?;
            }
            "" => return None,
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}
pub fn image_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.is_empty() || bytes.len() > 256 * 1024 {
        return None;
    }
    let format = image::guess_format(bytes).ok()?;
    let media = match format {
        image::ImageFormat::Png => "image/png",
        image::ImageFormat::WebP => "image/webp",
        _ => return None,
    };
    let mut reader = image::ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(1024);
    limits.max_image_height = Some(1024);
    limits.max_alloc = Some(16 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().ok()?;
    (decoded.width() > 0 && decoded.height() > 0).then_some(media)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn readme_images_stay_inside_archive() {
        assert_eq!(
            readme_image_path("docs/README.md", "../assets/logo.png").as_deref(),
            Some("assets/logo.png")
        );
        for path in [
            "../logo.png",
            "https://example.com/a.png",
            "/logo.png",
            "a%2fb.png",
        ] {
            assert!(readme_image_path("README.md", path).is_none());
        }
    }
    #[test]
    fn optional_descriptor() {
        assert_eq!(
            icon_descriptor(br#"{"other":true,"icon":{"path":"logo.png"}}"#),
            Some(("logo.png".into(), "auto".into()))
        );
        assert!(icon_descriptor(br#"{"icon":{"path":"x","rendering":"magic"}}"#).is_none());
        for bytes in [b"bad".as_slice(), b"{}", b"{\"icon\":null}"] {
            assert!(icon_descriptor(bytes).is_none());
        }
    }
    #[test]
    fn bounded_png_webp_and_invalid_images() {
        for format in [image::ImageFormat::Png, image::ImageFormat::WebP] {
            let mut out = Cursor::new(Vec::new());
            image::DynamicImage::new_rgba8(2, 2)
                .write_to(&mut out, format)
                .unwrap();
            assert!(image_type(out.get_ref()).is_some());
            assert!(image_type(&out.get_ref()[..12]).is_none());
        }
        let mut out = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(1025, 1)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        assert!(image_type(out.get_ref()).is_none());
        assert!(image_type(&vec![0; 256 * 1024 + 1]).is_none());
        assert!(image_type(b"<svg/>").is_none());
    }
}
