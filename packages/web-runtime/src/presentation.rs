//! Inert component presentation. Both active and saved views use the same policy.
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
    pub component_id: String,
    pub title: String,
    pub launchable: bool,
    pub pinned: bool,
    pub icon: Option<Value>,
}

/// Enumerate the selected immutable RTW's web descriptors, independent of activation.
/// The Host validates canonical paths and every bounded archive read.
pub fn stored_views(
    mut read: impl FnMut(&str, u32) -> Option<Vec<u8>>,
    limit: usize,
    icon_budget: &mut usize,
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
        let icon = (*icon_budget > 0)
            .then(|| view_icon(&descriptor, &mut read))
            .flatten()
            .filter(|icon| {
                let size = icon["bytes"].as_str().map_or(usize::MAX, str::len);
                if size > *icon_budget {
                    return false;
                }
                *icon_budget -= size;
                true
            });
        result.push(StoredView {
            component_id: component.id,
            title: descriptor.title,
            launchable: descriptor.launchable,
            pinned: descriptor.pinned,
            icon,
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn exact_distinct_component_icons_and_package_fallback_agree_live_and_stopped() {
        let package = include_bytes!("../../chat/logo.png");
        let override_icon = include_bytes!("../../settings-ui/logo.png");
        let files = HashMap::from([
            ("rtw.toml", b"format = 1\ncontent = 'rintawa.extension@1'\nentry = 'nested/manifest.toml'".as_slice()),
            ("nested/manifest.toml", b"[[components]]\nid = 'first'\nkind = 'ui'\ntarget = 'rintawa.runtime.web-bundle@2'\nentry = 'first.toml'\n[[components]]\nid = 'second'\nkind = 'ui'\ntarget = 'rintawa.runtime.web-bundle@2'\nentry = 'second.toml'\n[[components]]\nid = 'backend'\nkind = 'runtime'\ntarget = 'other'\nentry = 'first.toml'".as_slice()),
            ("nested/first.toml", b"entry = 'web/index.html'\ntitle = 'First'".as_slice()),
            ("nested/second.toml", b"entry = 'web/index.html'\ntitle = 'Second'\npinned = true\nicon = {path = 'icons/second.png', rendering = 'pixelated'}".as_slice()),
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
        let mut budget = 64 * 1024;
        let views = stored_views(read, 32, &mut budget).unwrap();
        assert_eq!(
            views
                .iter()
                .map(|row| row.component_id.as_str())
                .collect::<Vec<_>>(),
            vec!["first", "second"]
        );
        let first = views[0].icon.clone().unwrap();
        let second = views[1].icon.clone().unwrap();
        assert_eq!(views[0].title, "First");
        assert_eq!(views[1].title, "Second");
        assert!(views.iter().all(|row| row.launchable));
        assert!(!views[0].pinned);
        assert!(views[1].pinned);
        assert_eq!(first["bytes"], wire::encode_bytes(package));
        assert_eq!(second["bytes"], wire::encode_bytes(override_icon));
        assert_eq!(first["rendering"], "auto");
        assert_eq!(second["rendering"], "pixelated");
        for (id, expected) in [("first", first), ("second", second)] {
            let path = format!("nested/{id}.toml");
            let descriptor = Descriptor::parse(files[path.as_str()]).unwrap();
            assert_eq!(view_icon(&descriptor, read), Some(expected));
        }
        assert!(stored_views(read, 1, &mut budget).is_err());
        let mut none = 0;
        assert!(
            stored_views(read, 32, &mut none)
                .unwrap()
                .iter()
                .all(|row| row.icon.is_none())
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
