//! Live component icons and bounded inspection of web permission declarations.
use crate::{descriptor::Descriptor, wire};
use rintawa_package_manager::presentation::{icon_descriptor, thumbnail_media};
use serde::Deserialize;
use serde_json::{Value, json};

const ROOT_LIMIT: u32 = 16 * 1024;
const DESCRIPTOR_LIMIT: u32 = 128 * 1024;
const ICON_LIMIT: u32 = 8 * 1024;
pub const WEB_TARGET: &str = "rintawa.runtime.web-bundle@2";

fn raster(
    path: &str,
    rendering: &str,
    read: &mut impl FnMut(&str, u32) -> Option<Vec<u8>>,
) -> Option<Value> {
    let bytes = read(path, ICON_LIMIT)?;
    let media = thumbnail_media(&bytes)?;
    Some(json!({"media":media,"bytes":wire::encode_bytes(&bytes),"rendering":rendering}))
}

/// Paths are root-relative within the same verified RTW, never external URLs.
pub fn view_icon(
    descriptor: &Descriptor,
    mut read: impl FnMut(&str, u32) -> Option<Vec<u8>>,
) -> Option<Value> {
    if descriptor.host_shell {
        return None;
    }
    if let Some(icon) = &descriptor.icon
        && let Some(icon) = raster(&icon.path, &icon.rendering, &mut read)
    {
        return Some(icon);
    }
    let bytes = read("package-presentation.json", ROOT_LIMIT)?;
    let (path, rendering) = icon_descriptor(&bytes)?;
    raster(&path, &rendering, &mut read)
}

#[derive(Deserialize)]
struct Root {
    format: u32,
    content: String,
    entry: String,
}
#[derive(Deserialize)]
struct Manifest {
    components: Vec<Component>,
}
#[derive(Deserialize)]
struct Component {
    id: String,
    kind: String,
    target: Option<String>,
    entry: Option<String>,
}

fn parse_toml<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    toml::from_str(std::str::from_utf8(bytes).ok()?).ok()
}

pub struct StoredView {
    pub permissions: Option<String>,
    pub component_id: String,
}

/// Enumerate the selected immutable RTW's web descriptors, independent of activation.
/// The Host validates canonical paths and every bounded archive read.
pub fn stored_views(
    mut read: impl FnMut(&str, u32) -> Option<Vec<u8>>,
    limit: usize,
) -> Result<Vec<StoredView>, &'static str> {
    let Some(root): Option<Root> =
        read("rtw.toml", ROOT_LIMIT).and_then(|bytes| parse_toml(&bytes))
    else {
        return Ok(Vec::new());
    };
    if root.format != 1 || root.content != "rintawa.extension@1" {
        return Ok(Vec::new());
    }
    let Some(manifest): Option<Manifest> =
        read(&root.entry, DESCRIPTOR_LIMIT).and_then(|bytes| parse_toml(&bytes))
    else {
        return Ok(Vec::new());
    };
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for component in manifest.components {
        if !seen.insert(component.id.clone()) {
            return Ok(Vec::new()); // Never derive ambiguous stable identities.
        }
        if component.kind != "ui" || component.target.as_deref() != Some(WEB_TARGET) {
            continue;
        }
        let Some(entry) = component.entry.as_deref() else {
            continue;
        };
        // Execution targets resolve component entries relative to the manifest.
        let path = root
            .entry
            .rsplit_once('/')
            .map_or_else(|| entry.to_owned(), |(dir, _)| format!("{dir}/{entry}"));
        let Some(descriptor) =
            read(&path, DESCRIPTOR_LIMIT).and_then(|bytes| Descriptor::parse(&bytes).ok())
        else {
            continue;
        };
        if descriptor.host_shell {
            continue;
        }
        if result.len() >= limit {
            return Err("limit-exceeded");
        }
        result.push(StoredView {
            permissions: descriptor
                .contributions
                .into_iter()
                .find(|c| c.point == "rintawa/ui/permissions/v1")
                .map(|c| c.payload),
            component_id: component.id,
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn exact_distinct_component_icons_and_package_fallback() {
        let package = include_bytes!("../../chat/logo.png");
        let override_icon = include_bytes!("../../settings-ui/logo.png");
        let files = HashMap::from([
            ("rtw.toml", b"format = 1\ncontent = 'rintawa.extension@1'\nentry = 'nested/manifest.toml'".as_slice()),
            ("nested/manifest.toml", b"[[components]]\nid = 'first'\nkind = 'ui'\ntarget = 'rintawa.runtime.web-bundle@2'\nentry = 'first.toml'\n[[components]]\nid = 'second'\nkind = 'ui'\ntarget = 'rintawa.runtime.web-bundle@2'\nentry = 'second.toml'\n[[components]]\nid = 'backend'\nkind = 'runtime'\ntarget = 'other'\nentry = 'first.toml'".as_slice()),
            ("nested/first.toml", b"entry = 'web/index.html'\ntitle = 'First'".as_slice()),
            ("nested/second.toml", b"entry = 'web/index.html'\ntitle = 'Second'\nicon = {path = 'icons/second.png', rendering = 'pixelated'}".as_slice()),
            ("package-presentation.json", br#"{"icon":{"path":"logo.png","rendering":"auto"}}"#.as_slice()),
            ("logo.png", package.as_slice()),
            ("icons/second.png", override_icon.as_slice()),
        ]);
        let read = |p: &str, limit: u32| {
            files
                .get(p)
                .filter(|bytes| bytes.len() <= limit as usize)
                .map(|bytes| bytes.to_vec())
        };
        let views = stored_views(read, 32).unwrap();
        assert_eq!(
            views
                .iter()
                .map(|row| row.component_id.as_str())
                .collect::<Vec<_>>(),
            vec!["first", "second"]
        );
        for (id, bytes, rendering) in [
            ("first", package.as_slice(), "auto"),
            ("second", override_icon.as_slice(), "pixelated"),
        ] {
            let path = format!("nested/{id}.toml");
            let descriptor = Descriptor::parse(files[path.as_str()]).unwrap();
            let icon = view_icon(&descriptor, read).unwrap();
            assert_eq!(icon["bytes"], wire::encode_bytes(bytes));
            assert_eq!(icon["rendering"], rendering);
        }
        assert!(stored_views(read, 1).is_err());
    }

    #[test]
    fn permission_request_is_bound_to_the_declaring_component() {
        let read = |path: &str, _: u32| match path {
            "rtw.toml" => Some(include_bytes!("../../character/rtw.toml").to_vec()),
            "manifest.toml" => Some(include_bytes!("../../character/manifest.toml").to_vec()),
            "web-bundle.toml" => Some(include_bytes!("../../character/web-bundle.toml").to_vec()),
            _ => None,
        };
        let rows = stored_views(read, 32).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].component_id, "ui");
        assert_eq!(
            rows[0].permissions.as_deref(),
            Some(r#"{"permissions":["profile-read"]}"#)
        );
    }

    #[test]
    fn invalid_override_is_optional_and_falls_back() {
        let package = include_bytes!("../../chat/logo.png");
        for icon in [
            "icon = {path = 'missing.png'}",
            "icon = {path = 'bad.svg'}",
            "icon = {path = 'logo.png', rendering = 'invalid'}",
            "icon = 'invalid shape'",
        ] {
            let descriptor = Descriptor::parse(
                format!("entry = 'web/index.html'\ntitle = 'View'\n{icon}").as_bytes(),
            )
            .unwrap();
            let read = |path: &str, _limit: u32| match path {
                "package-presentation.json" => Some(br#"{"icon":{"path":"logo.png"}}"#.to_vec()),
                "logo.png" => Some(package.to_vec()),
                "bad.svg" => Some(b"<svg/>".to_vec()),
                _ => None,
            };
            assert_eq!(
                view_icon(&descriptor, read).unwrap()["bytes"],
                wire::encode_bytes(package)
            );
            assert!(view_icon(&descriptor, |_, _| None).is_none());
        }
    }
}
