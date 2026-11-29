//! Independently replaceable public-response direction, without domain DTOs.
mod prompt;
use rintawa_execution_contracts::{self as x, context::Selection};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub capture: Value,
    pub subjects: Vec<Uuid>,
    pub context_refs: Vec<Uuid>,
    pub history: Vec<Value>,
    pub context: Vec<x::context::Contribution>,
    pub outputs: u32,
    pub max_outputs: u32,
    #[serde(default)]
    pub allow_unattributed: bool,
}
impl Input {
    pub fn fast(&self) -> Result<Option<Selection>, &'static str> {
        if self.max_outputs == 0
            || self.max_outputs > 4
            || self.subjects.len() > 64
            || self
                .subjects
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != self.subjects.len()
        {
            return Err("invalid-direction-input");
        }
        if !self.allow_unattributed && self.subjects.is_empty() {
            return Err("no-eligible-subject");
        }
        if self.outputs >= self.max_outputs {
            return Ok(Some(Selection {
                finish: true,
                subject: None,
                attribution: Value::Null,
                instruction: String::new(),
            }));
        }
        if !prompt::uses_model(self.subjects.len(), self.outputs, self.max_outputs) {
            return Ok(Some(Selection {
                finish: false,
                subject: Some(self.subjects[0]),
                attribution: Value::Null,
                instruction: "Write the selected subject's next response.".into(),
            }));
        }
        Ok(None)
    }
    pub fn messages(&self) -> Result<Value, &'static str> {
        self.fast()?;
        let context = json!({"eligibleSubjects":self.subjects,"contextRefs":self.context_refs,"context":self.context,"outputsAlreadyWritten":self.outputs,"maxOutputs":self.max_outputs});
        let mut history = self.history.clone();
        loop {
            let messages = prompt::messages(&history, &context);
            if prompt::fits(&messages) {
                return Ok(messages);
            }
            let index = history
                .iter()
                .position(|r| r["role"] != "data")
                .ok_or("direction-context-too-large")?;
            if history.iter().filter(|r| r["role"] != "data").count() <= 1 {
                return Err("direction-context-too-large");
            }
            history.remove(index);
        }
    }
    pub fn decide(&self, text: &str) -> Result<Selection, &'static str> {
        #[derive(Deserialize)]
        #[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
        enum Decision {
            End,
            Narration,
            Subject { subject: String },
        }
        if text.len() > 2048 {
            return Err("invalid-direction-output");
        }
        let value: x::context::Selection = match x::decode::<Decision>(text.as_bytes())? {
            Decision::End => Selection {
                finish: true,
                subject: None,
                attribution: Value::Null,
                instruction: String::new(),
            },
            Decision::Narration => Selection {
                finish: false,
                subject: None,
                attribution: json!({"label":"Narrator"}),
                instruction:
                    "Describe only the next public event; do not speak for an eligible subject."
                        .into(),
            },
            Decision::Subject { subject } => {
                let id = subject
                    .parse::<Uuid>()
                    .map_err(|_| "invalid-direction-output")?;
                if id.to_string() != subject || !self.subjects.contains(&id) {
                    return Err("subject-not-eligible");
                }
                Selection {
                    finish: false,
                    subject: Some(id),
                    attribution: Value::Null,
                    instruction: "Write only the selected subject's next public response.".into(),
                }
            }
        };
        if !value.finish && !self.allow_unattributed && value.subject.is_none() {
            return Err("unattributed-output-forbidden");
        }
        Ok(value)
    }
}
#[cfg(target_arch = "wasm32")]
#[path = "../../inference-contracts/src/guest_operation.rs"]
mod inference;
#[cfg(target_arch = "wasm32")]
mod wasm;
#[cfg(test)]
mod tests {
    use super::*;
    fn input() -> Input {
        Input {
            capture: Value::Null,
            subjects: vec![Uuid::from_u128(1), Uuid::from_u128(2)],
            context_refs: vec![],
            history: vec![json!({"role":"user","text":"Hello"})],
            context: vec![],
            outputs: 0,
            max_outputs: 4,
            allow_unattributed: true,
        }
    }
    #[test]
    fn groups_choose_public_subject_narration_or_end_without_rotation() {
        let i = input();
        assert!(i.fast().unwrap().is_none());
        assert_eq!(
            i.decide(&json!({"kind":"subject","subject":Uuid::from_u128(2)}).to_string())
                .unwrap()
                .subject,
            Some(Uuid::from_u128(2))
        );
        assert!(
            i.decide("{\"kind\":\"narration\"}")
                .unwrap()
                .subject
                .is_none()
        );
        assert!(i.decide("{\"kind\":\"end\"}").unwrap().finish);
        assert!(
            i.decide(&json!({"kind":"subject","subject":Uuid::from_u128(99)}).to_string())
                .is_err()
        );
        assert!(
            i.decide("{\"kind\":\"end\",\"kind\":\"narration\"}")
                .is_err()
        );
    }
    #[test]
    fn single_subject_needs_no_model_and_budget_ends_group() {
        let mut i = input();
        i.subjects.truncate(1);
        i.max_outputs = 1;
        assert_eq!(i.fast().unwrap().unwrap().subject, Some(i.subjects[0]));
        i.outputs = 1;
        assert!(i.fast().unwrap().unwrap().finish);
    }
}
