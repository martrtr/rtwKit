//! Advisory recovery warnings for Host composition.
use serde::Deserialize;
use std::collections::BTreeSet;

const PACKAGE_MANAGEMENT: (&str, &str) = ("rintawa.packages", "Package management");
const WEB_RUNTIME: (&str, &str) = ("rintawa.runtime.web-bundle@2", "Web execution runtime");

pub const LIVE_ROLES: [(&str, &str); 4] = [
    ("rintawa.host.shell", "Host shell"),
    ("rintawa.ui.home.renderer", "Home UI"),
    ("rintawa.ui.settings.renderer", "Settings"),
    PACKAGE_MANAGEMENT,
];

#[derive(Deserialize)]
struct Root {
    format: u32,
    content: String,
    entry: String,
}

#[derive(Deserialize)]
struct Component {
    target: String,
    entry: String,
}

#[derive(Deserialize)]
struct Manifest {
    components: Vec<Component>,
}

#[derive(Deserialize)]
struct Provided {
    id: String,
    version: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
struct Bundle {
    #[serde(default)]
    host_shell: bool,
    #[serde(default)]
    provides: Vec<Provided>,
}

#[derive(Deserialize)]
struct Recovery {
    roles: Vec<String>,
}

fn parse<T: serde::de::DeserializeOwned>(bytes: Option<Vec<u8>>) -> Option<T> {
    toml::from_str(std::str::from_utf8(&bytes?).ok()?).ok()
}

pub fn declared_roles(mut read: impl FnMut(&str, u32) -> Option<Vec<u8>>) -> BTreeSet<String> {
    let mut roles = BTreeSet::new();
    let Some(root) = parse::<Root>(read("rtw.toml", 16 * 1024)) else {
        return roles;
    };
    if root.format != 1 || root.content != "rintawa.extension@1" {
        return roles;
    }
    // Native WASM provides interfaces at registration time. An optional
    // advisory declaration in the immutable artifact describes offline roles.
    if let Some(recovery) = parse::<Recovery>(read("recovery-roles.toml", 4096)) {
        roles.extend(
            recovery
                .roles
                .into_iter()
                .filter(|id| id == PACKAGE_MANAGEMENT.0 || id == WEB_RUNTIME.0),
        );
    }
    if let Some(manifest) = parse::<Manifest>(read(&root.entry, 64 * 1024)) {
        for component in manifest.components {
            if component.target != "rintawa.runtime.web-bundle@2" {
                continue;
            }
            if let Some(bundle) = parse::<Bundle>(read(&component.entry, 64 * 1024)) {
                if bundle.host_shell {
                    roles.insert("rintawa.host.shell".into());
                }
                roles.extend(
                    bundle
                        .provides
                        .into_iter()
                        .filter(|provider| provider.version == 1)
                        .map(|p| p.id),
                );
            }
        }
    }
    roles
}

pub fn important_roles(declared: &BTreeSet<String>, live: &[&str]) -> Vec<&'static str> {
    LIVE_ROLES
        .iter()
        .chain(std::iter::once(&WEB_RUNTIME))
        .filter_map(|(id, label)| {
            (declared.contains(*id) || live.contains(label)).then_some(*label)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_roles_without_activation_or_a_stock_name() {
        let roles = declared_roles(|path, _| {
            let text = match path {
                "rtw.toml" => "format=1\ncontent='rintawa.extension@1'\nentry='custom.toml'",
                "custom.toml" => {
                    "[[components]]\ntarget='rintawa.runtime.web-bundle@2'\nentry='panel.toml'"
                }
                "panel.toml" => {
                    "host-shell=true\n[[provides]]\nid='rintawa.ui.settings.renderer'\nversion=1\n[[provides]]\nid='rintawa.ui.home.renderer'\nversion=2"
                }
                "recovery-roles.toml" => "roles=['rintawa.runtime.web-bundle@2', 'unrelated.role']",
                _ => return None,
            };
            Some(text.as_bytes().to_vec())
        });
        assert_eq!(
            important_roles(&roles, &["Host shell"]),
            ["Host shell", "Settings", "Web execution runtime"]
        );
        assert_eq!(
            important_roles(&BTreeSet::new(), &["Package management"]),
            ["Package management"]
        );
    }
}
