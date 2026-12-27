//! Owner-contributed discovery of named entities from story sources and committed history.
//! No dependency on the stock observer or any particular domain owner.
pub mod visibility;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
pub const CONTRACT: &str = "rintawa.discovery.contributor";
pub const POINT: &str = "rintawa/discovery-contributor/v1";
pub const CREATE: &str = "begin-ensure-discovered";
pub const MAX_CONTRIBUTORS: usize = 8;
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Descriptor {
    pub kind: String,
    pub label: String,
    pub editor_label: String,
    pub guidance: String,
    pub attach_to_scene: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup: Option<Setup>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Setup {
    pub guidance: String,
    pub fields: std::collections::BTreeMap<String, String>,
}
impl Setup {
    pub fn valid(&self) -> bool {
        bounded(&self.guidance, 512)
            && self.fields.len() <= 8
            && self.fields.iter().all(|(k, v)| {
                bounded(k, 48)
                    && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && bounded(v, 160)
            })
    }

    pub fn accepts(&self, fields: &std::collections::BTreeMap<String, String>) -> bool {
        fields
            .iter()
            .all(|(key, value)| self.fields.contains_key(key) && bounded(value, 512))
    }
}
impl Descriptor {
    pub fn valid(&self) -> bool {
        valid_kind(&self.kind)
            && bounded(&self.label, 64)
            && bounded(&self.editor_label, 64)
            && bounded(&self.guidance, 1024)
            && self.setup.as_ref().is_none_or(Setup::valid)
    }
}

pub const ENRICHER: &str = "rintawa.discovery.enricher";
pub const ENRICH_POINT: &str = "rintawa/discovery-enricher/v1";
pub const ENRICH: &str = "begin-ensure-enrichment";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Enricher {
    pub id: String,
    pub target: String,
    pub label: String,
    pub setup: Setup,
}
impl Enricher {
    pub fn valid(&self) -> bool {
        valid_kind(&self.id)
            && valid_kind(&self.target)
            && bounded(&self.label, 64)
            && !self.setup.fields.is_empty()
            && self.setup.valid()
    }
}

pub fn valid_kind(kind: &str) -> bool {
    !kind.is_empty()
        && kind.len() <= 96
        && kind.contains('.')
        && kind.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}
fn bounded(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.len() <= max && !text.chars().any(char::is_control)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Describe,
    ListKnown {
        after: Option<Uuid>,
    },
    GetDiscovered {
        item_id: Uuid,
    },
    BeginEnsureDiscovered {
        item_id: Uuid,
        name: String,
        description: String,
        #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
        fields: std::collections::BTreeMap<String, String>,
    },
    Status {
        operation: String,
    },
    Release {
        operation: String,
    },
}
pub fn valid_proposal(item_id: Uuid, name: &str, description: &str) -> bool {
    !item_id.is_nil() && valid_content(name, description)
}
pub fn valid_content(name: &str, description: &str) -> bool {
    bounded(name, 128)
        && description.len() <= 1024
        && !description
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    pub item_id: Uuid,
    pub name: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Page {
    pub items: Vec<Known>,
    pub next: Option<Uuid>,
}

/// Bounded public proposals from a committed narrator response. Only the
/// discovery owner allocates IDs and decides which entities actually joined.
pub mod introductions {
    use super::*;
    pub const OPERATION: &str = "introduce";
    pub const INPUT: &str = "rintawa.discovery.introductions@1";
    pub const OUTPUT: &str = "rintawa.discovery.joined@1";
    pub const LIMIT: usize = 3;
    pub const PERSPECTIVE: &str = "perspective";
    pub const VIEW_INPUT: &str = "rintawa.discovery.subject@1";
    pub const VIEW_OUTPUT: &str = "rintawa.discovery.perspective@1";

    #[derive(Debug, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct Perspective {
        pub enabled: bool,
        pub after_entry_id: Option<Uuid>,
    }

    #[derive(Clone, Debug, Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    pub struct Proposal {
        pub kind: String,
        pub name: String,
        pub description: String,
        pub speak: bool,
    }

    #[derive(Debug, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct Request {
        pub conversation_id: Uuid,
        pub entry_id: Uuid,
        pub message_id: Uuid,
        pub proposals: Vec<Proposal>,
    }

    #[derive(Clone, Debug, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct Speaker {
        pub item_id: Uuid,
        pub name: String,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn optional_setup_metadata_never_implicitly_adds_editable_fields() {
        let mut offer = serde_json::json!({"kind":"garden.plant","label":"Plant","editorLabel":"Planter",
            "guidance":"Use the plant name","attachToScene":true,"color":"green",
            "setup":{"fields":{"species":"Plant species"},"guidance":"Identify it","layout":"compact"}});
        let descriptor: Descriptor = serde_json::from_value(offer.clone()).unwrap();
        assert!(descriptor.valid());
        assert!(
            !descriptor
                .setup
                .unwrap()
                .accepts(&[("layout".into(), "wide".into())].into())
        );
        offer["attachToScene"] = serde_json::json!("true");
        assert!(serde_json::from_value::<Descriptor>(offer).is_err());
    }
    #[test]
    fn contributor_request_is_named_entity_not_arbitrary_owner_mutation() {
        let item = Uuid::from_u128(1);
        let request = serde_json::json!({"method":"begin-ensure-discovered","itemId":item,"name":"Star Relic","description":"A fictional object."});
        assert!(matches!(
            serde_json::from_value::<Request>(request.clone()),
            Ok(Request::BeginEnsureDiscovered { .. })
        ));
        let mut invalid = request;
        invalid["foreignWrite"] = serde_json::json!({"schema":"another.owner"});
        assert!(serde_json::from_value::<Request>(invalid).is_err());
        assert!(!valid_proposal(item, "", "x"));
        assert!(!valid_proposal(item, "A", "x".repeat(1025).as_str()));
    }
    #[test]
    fn descriptors_are_bounded_and_namespaced() {
        let mut d = Descriptor {
            kind: "example.relic".into(),
            label: "Relic".into(),
            editor_label: "Relics".into(),
            guidance: "Named relic.".into(),
            attach_to_scene: true,
            setup: None,
        };
        assert!(d.valid());
        d.kind = "relic".into();
        assert!(!d.valid());
        d.kind = "example.relic".into();
        d.guidance = "x".repeat(1025);
        assert!(!d.valid());
    }
}
