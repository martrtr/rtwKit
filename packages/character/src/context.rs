//! Native Character facts and exact profile revision fingerprints.
use crate::model::Profile;
use serde_json::Value;

pub fn expand_native(
    text: &str,
    narrator_name: &str,
    player_name: &str,
) -> Result<String, &'static str> {
    let expanded = text
        .replace("{{narrator.name}}", narrator_name)
        .replace("{{player.name}}", player_name);
    if expanded.len() > 57344 {
        return Err("context-budget-exceeded");
    }
    Ok(expanded)
}
pub fn fingerprint(value: &Value) -> Result<String, &'static str> {
    use sha2::{Digest, Sha256};
    let bytes = serde_json::to_vec(value).map_err(|_| "invalid-stored-data")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}
/// Direction needs a short public sketch, never the selected output persona.
pub fn short_traits(description: &str, personality: &str) -> String {
    fn bounded(text: &str, maximum: usize) -> String {
        let mut chars = text.trim().chars();
        let mut result = chars.by_ref().take(maximum).collect::<String>();
        if chars.next().is_some() {
            result.push('…');
        }
        result
    }
    [bounded(description, 180), bounded(personality, 180)]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("; ")
}
pub fn facts(
    subject: &Profile,
    description: &str,
    personality: &str,
    player: Option<(&Profile, &str, &str)>,
    narrator: Option<(&Profile, &str, &str)>,
) -> Result<String, &'static str> {
    fn persona(
        text: &mut String,
        heading: &str,
        profile: &Profile,
        description: &str,
        personality: &str,
    ) {
        text.push_str(heading);
        text.push_str(&profile.name);
        if !description.trim().is_empty() {
            text.push_str("\nDescription: ");
            text.push_str(description);
        }
        if !personality.trim().is_empty() {
            text.push_str("\nPersonality: ");
            text.push_str(personality);
        }
        text.push('\n');
    }
    let mut text = String::new();
    persona(
        &mut text,
        "Selected speaker (the only persona you portray): ",
        subject,
        description,
        personality,
    );
    if let Some((n, d, personality)) = narrator {
        persona(
            &mut text,
            "Other participant — storyteller, not your identity: ",
            n,
            d,
            personality,
        );
    }
    if let Some((p, d, personality)) = player {
        persona(
            &mut text,
            "Other participant — player, never your role: ",
            p,
            d,
            personality,
        );
    }
    if text.len() > 57344 {
        return Err("context-budget-exceeded");
    }
    Ok(text)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direction_traits_are_unicode_bounded_but_output_facts_are_not_truncated() {
        let long = "я".repeat(250);
        let short = short_traits(&long, "strong-willed");
        assert!(short.starts_with(&"я".repeat(180)));
        assert!(short.ends_with("…; strong-willed"));
        assert!(!short.contains(&"я".repeat(181)));
    }
    #[test]
    fn fingerprint_changes_with_revision() {
        let a = serde_json::json!({"revision":"0","name":"N"});
        let b = serde_json::json!({"revision":"1","name":"N"});
        assert_ne!(fingerprint(&a).unwrap(), fingerprint(&b).unwrap());
    }
    #[test]
    fn native_names_resolve_without_tavern_parser() {
        assert_eq!(
            expand_native("{{narrator.name}} greets {{player.name}}.", "Ada", "Morgan").unwrap(),
            "Ada greets Morgan."
        );
    }
}
