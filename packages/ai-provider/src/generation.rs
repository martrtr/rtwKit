//! Captured connection choice and bounded stream observation. No network or keys.
use crate::model::{Catalog, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    #[serde(default, deserialize_with = "canonical_optional_uuid")]
    pub connection_id: Option<Uuid>,
    pub model: Option<String>,
}
impl Choice {
    pub fn valid(&self) -> bool {
        self.model.as_ref().is_none_or(|model| {
            !model.trim().is_empty() && model.len() <= 160 && !model.chars().any(char::is_control)
        })
    }
}
fn canonical_optional_uuid<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Uuid>, D::Error> {
    let s = Option::<String>::deserialize(d)?;
    s.map(|s| {
        s.parse::<Uuid>()
            .ok()
            .filter(|u| u.to_string() == s)
            .ok_or_else(|| serde::de::Error::custom("canonical UUID required"))
    })
    .transpose()
}
pub fn resolve(
    catalog: &Catalog,
    request: Option<&Choice>,
    instance: Option<&Choice>,
) -> Result<Connection, &'static str> {
    catalog.validate()?;
    let chosen = request
        .and_then(|c| c.connection_id)
        .or_else(|| instance.and_then(|c| c.connection_id));
    let mut connection = if let Some(id) = chosen {
        catalog
            .connections
            .iter()
            .find(|c| c.id == id)
            .cloned()
            .ok_or("unknown-connection")?
    } else {
        catalog.primary()?
    };
    // A request choosing a different connection uses its saved model. It must
    // not inherit the instance's model override for another connection.
    let model = request.and_then(|c| c.model.as_deref()).or_else(|| {
        if request.and_then(|c| c.connection_id).is_some() {
            None
        } else {
            instance.and_then(|c| c.model.as_deref())
        }
    });
    if let Some(model) = model {
        if !(Choice {
            connection_id: None,
            model: Some(model.into()),
        })
        .valid()
        {
            return Err("invalid-model");
        }
        connection.config.model = model.into();
    }
    connection
        .validate()
        .map_err(|_| "connection-unavailable")?;
    Ok(connection)
}
#[derive(Serialize, Debug, PartialEq)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum ResultValue {
    #[serde(rename = "committed")]
    Saved {
        item_ids: Vec<String>,
    },
    #[serde(rename = "unknown")]
    Unknown {
        item_ids: Vec<String>,
    },
    Completed {
        text: String,
    },
    #[serde(rename = "completed")]
    Models {
        models: Vec<String>,
        omitted: usize,
    },
    Failed {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
}
pub struct Terminal {
    pub result: ResultValue,
    pub expires: u64,
}
impl Terminal {
    pub fn new(result: ResultValue, now: u64) -> Self {
        Self {
            result,
            expires: now.saturating_add(120000),
        }
    }
}
impl ResultValue {
    pub fn text(&self) -> Option<&str> {
        match self {
            Self::Completed { text }
            | Self::Failed {
                text: Some(text), ..
            } => Some(text),
            _ => None,
        }
    }
    /// Reproject even a completed HTTP result when Stop raced status. Validation
    /// precedes mutation/close. Null means no observed text, not latest buffer.
    pub fn cancelled(text: &str, after: Option<&str>) -> Result<Self, &'static str> {
        let n = cursor(after, text)?;
        Ok(Self::Failed {
            reason: "cancelled".into(),
            text: Some(text[..n].into()),
        })
    }
}
pub fn cursor(after: Option<&str>, text: &str) -> Result<usize, &'static str> {
    let n = match after {
        None => 0,
        Some(s) => {
            let n = s.parse::<usize>().map_err(|_| "invalid-cursor")?;
            if n.to_string() != s {
                return Err("invalid-cursor");
            }
            n
        }
    };
    if n > text.len() || !text.is_char_boundary(n) {
        return Err("invalid-cursor");
    }
    Ok(n)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Config, Template};
    fn saved(id: u128, model: &str) -> Connection {
        Connection {
            id: Uuid::from_u128(id),
            label: format!("connection-{id}"),
            template: Template::OpenaiCompatible,
            config: Config {
                base_url: "https://models.example/v1".into(),
                model: model.into(),
                requires_api_key: false,
                max_output_tokens: 512,
                temperature: 0.7,
                thinking: false,
            },
        }
    }
    #[test]
    fn request_and_instance_choices_do_not_leak_a_model_to_another_connection() {
        let a = saved(1, "saved-a");
        let b = saved(2, "saved-b");
        let catalog = Catalog {
            connections: vec![a.clone(), b.clone()],
            default_connection_id: Some(a.id),
        };
        let instance = Choice {
            connection_id: Some(a.id),
            model: Some("instance-a".into()),
        };
        assert_eq!(
            resolve(&catalog, None, Some(&instance))
                .unwrap()
                .config
                .model,
            "instance-a"
        );
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: Some(b.id),
                    model: None
                }),
                Some(&instance)
            )
            .unwrap()
            .config
            .model,
            "saved-b"
        );
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: None,
                    model: Some("request-a".into())
                }),
                Some(&instance)
            )
            .unwrap()
            .config
            .model,
            "request-a"
        );
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: Some(Uuid::nil()),
                    model: None
                }),
                Some(&instance)
            )
            .unwrap_err(),
            "unknown-connection"
        );
    }
    #[test]
    fn stop_projects_observed_utf8_prefix_even_after_completion() {
        let complete = ResultValue::Completed {
            text: "a界later".into(),
        };
        assert_eq!(
            ResultValue::cancelled(complete.text().unwrap(), Some("4"))
                .unwrap()
                .text(),
            Some("a界")
        );
        assert_eq!(
            ResultValue::cancelled(complete.text().unwrap(), None)
                .unwrap()
                .text(),
            Some("")
        );
        for bad in ["2", "99", "04", "-1"] {
            assert!(ResultValue::cancelled(complete.text().unwrap(), Some(bad)).is_err());
        }
    }
    #[test]
    fn unknown_choice_never_uses_primary() {
        let catalog = Catalog::default();
        assert_eq!(
            resolve(
                &catalog,
                Some(&Choice {
                    connection_id: Some(Uuid::nil()),
                    model: None
                }),
                None,
            )
            .unwrap_err(),
            "unknown-connection"
        );
    }
}
