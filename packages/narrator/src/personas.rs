use crate::model::{Character, Result};
use serde::Serialize;
use std::collections::BTreeMap;
use uuid::Uuid;

pub(crate) type Catalog = BTreeMap<Uuid, Character>;

#[derive(Serialize)]
pub(crate) struct Persona {
    pub id: Uuid,
    pub profile: Character,
    pub worlds: Vec<String>,
}

pub(crate) fn decode_catalog(raw: Option<&str>) -> Result<Catalog> {
    let catalog: Catalog = raw
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| "invalid-persona-catalog")?
        .unwrap_or_default();
    for profile in catalog.values() {
        profile.validate()?;
    }
    Ok(catalog)
}

pub(crate) fn choices(
    catalog: Catalog,
    worlds: &BTreeMap<Uuid, String>,
    current: Uuid,
) -> Vec<Persona> {
    let mut groups = BTreeMap::new();
    for (id, mut profile) in catalog {
        let Some(world) = worlds.get(&id).filter(|_| id != current) else {
            continue;
        };
        // Revisions identify writes in a single World, not the contents of a persona.
        profile.revision = "0".into();
        let fingerprint = (
            profile.name.trim().to_owned(),
            profile
                .description
                .as_ref()
                .map(|asset| asset.digest.clone()),
            profile
                .personality
                .as_ref()
                .map(|asset| asset.digest.clone()),
            profile.portrait.as_ref().map(|asset| asset.digest.clone()),
        );
        let entry = groups.entry(fingerprint).or_insert_with(|| Persona {
            id,
            profile,
            worlds: Vec::new(),
        });
        if !entry.worlds.contains(world) {
            entry.worlds.push(world.clone());
        }
    }
    for entry in groups.values_mut() {
        entry.worlds.sort();
    }
    groups.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_equal_snapshots_and_excludes_current_and_deleted_worlds() {
        let profile = |name: &str, revision: &str| Character {
            name: name.into(),
            revision: revision.into(),
            description: None,
            personality: None,
            portrait: None,
        };
        let [a, b, c, deleted, current] = [1, 2, 3, 4, 5].map(Uuid::from_u128);
        let catalog = Catalog::from([
            (a, profile("Morgan", "2")),
            (b, profile("Morgan", "7")),
            (c, profile("Riley", "1")),
            (deleted, profile("Deleted", "0")),
            (current, profile("Current", "1")),
        ]);
        let worlds = BTreeMap::from([
            (a, "A".into()),
            (b, "B".into()),
            (c, "C".into()),
            (current, "Current".into()),
        ]);
        let result = choices(catalog, &worlds, current);
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].worlds, ["A", "B"]);
        assert_eq!(result[0].profile.revision, "0");
        assert_eq!(result[1].profile.name, "Riley");
        assert!(decode_catalog(Some("null")).is_err());
    }
}
