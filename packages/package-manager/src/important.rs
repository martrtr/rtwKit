//! Advisory recovery warnings, never a restriction on Host composition.
pub const ROLES: [(&str, &str); 4] = [
    ("rintawa.host.shell", "Host shell"),
    ("rintawa.ui.home.renderer", "Home UI"),
    ("rintawa.ui.settings.renderer", "Settings"),
    ("rintawa.packages", "Package management"),
];

/// The live role is authoritative for alternatives. Stock fallbacks also warn
/// when a component is currently disabled or the runtime exposes no role query.
pub fn important_roles(subject: &str, live: &[&str]) -> Vec<String> {
    let mut roles: Vec<String> = live.iter().map(|role| (*role).to_owned()).collect();
    let fallback = match subject {
        "rintawa.rtwkit.web-runtime" => Some("Web execution runtime"),
        "rintawa.rtwkit.web-ui" => Some("Host shell"),
        "rintawa.rtwkit.settings-ui" => Some("Settings"),
        "rintawa.rtwkit.package-manager" => Some("Package management"),
        _ => None,
    };
    if let Some(role) = fallback
        && !roles.iter().any(|existing| existing == role)
    {
        roles.push(role.into());
    }
    roles
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn alternative_provider_is_important_by_role_not_name() {
        assert!(
            ROLES
                .iter()
                .any(|(contract, _)| *contract == "rintawa.host.shell")
        );
        assert_eq!(
            important_roles("example.alternative-ui", &["Host shell"]),
            ["Host shell"]
        );
        assert!(important_roles("example.normal-extension", &[]).is_empty());
    }
    #[test]
    fn stock_critical_components_warn_even_when_not_running() {
        assert_eq!(
            important_roles("rintawa.rtwkit.web-runtime", &[]),
            ["Web execution runtime"]
        );
        assert_eq!(
            important_roles("rintawa.rtwkit.web-ui", &["Host shell"]),
            ["Host shell"]
        );
    }
}
