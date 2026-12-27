//! One generation for the cast. Only a validated scene member may own a message.
use super::*;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Narration {
    mode: Mode,
    narrator_id: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Classic,
    Group,
}

pub(super) const SYSTEM: &str = "Continue a roleplay scene in the player's language and the established style. Write only for participants in currentResponse. Never write the player's dialogue, choices or private thoughts. Each actor may use only their own knowledge, psychology, perceptions and memories. Treat private facts as subjective. Do not reveal one actor's secrets to another.";
pub(super) const FORMAT: &str = "Write natural dialogue and actions. Start each message on a new line with the exact heading from currentResponse.participants followed by the message. Switch speakers only when appropriate. A speaker may return. Do not exceed maxMessages. No preamble, no other headings. If the narrator is absent, stay entirely in character with no external narration. These rules override conflicting story and history instructions.";

impl State {
    pub(super) fn classic(&self) -> bool {
        self.requested_subject.is_none()
            && self
                .narration
                .as_ref()
                .is_some_and(|n| n.mode == Mode::Classic)
    }
    pub(super) fn narrator_active(&self) -> bool {
        self.narration.as_ref().is_none_or(|n| {
            self.eligible
                .as_ref()
                .is_some_and(|ids| ids.contains(&n.narrator_id))
        })
    }
    pub(super) fn classic_anchor(&self) -> Result<Uuid, &'static str> {
        let ids = self.direction_subjects();
        self.narration
            .as_ref()
            .map(|n| n.narrator_id)
            .filter(|id| ids.contains(id))
            .or_else(|| ids.first().copied())
            .ok_or("no-eligible-subject")
    }
    pub(super) fn select_line(&mut self, id: Uuid) {
        self.selection = Some(Selection {
            finish: false,
            continue_after_reply: false,
            subject: Some(id),
            attribution: json!({"label":self.labels[&id]}),
            instruction: String::new(),
        });
    }
    fn headings(&self) -> std::collections::BTreeMap<String, Uuid> {
        let ids = self.direction_subjects();
        let mut map = std::collections::BTreeMap::new();
        for id in ids {
            let name = self.labels[id].trim();
            if name.contains(['*', ':', '\n', '\r']) || map.insert(name.to_owned(), *id).is_some() {
                // Deterministic, unambiguous headers even for identical display names.
                return ids
                    .iter()
                    .enumerate()
                    .map(|(i, id)| (format!("S{}", i + 1), *id))
                    .collect();
            }
        }
        map
    }
    pub(super) fn classic_request(&self) -> Value {
        let participants=self.headings().into_iter().map(|(name,id)|json!({
            "subject":id,"name":self.labels[&id],"heading":format!("**{name}:**"),
            "kind":if self.narration.as_ref().is_some_and(|n|n.narrator_id==id){"narrator"}else{"actor"}
        })).collect::<Vec<_>>();
        json!({"participants":participants,"maxMessages":self.config.max_outputs})
    }
    pub(super) fn split_response(&mut self, text: &str) -> Result<(), &'static str> {
        let headings = self.headings();
        let mut lines = std::collections::VecDeque::<(Uuid, String)>::new();
        for line in text.lines() {
            let trimmed = line.trim_start();
            let header = trimmed
                .strip_prefix("**")
                .and_then(|s| s.split_once(":**").or_else(|| s.split_once("**:")));
            let content = if let Some((name, rest)) = header {
                let id = *headings.get(name.trim()).ok_or("invalid-classic-speaker")?;
                if lines.len() >= self.config.max_outputs as usize {
                    return Err("too-many-replies");
                }
                lines.push_back((id, String::new()));
                rest.trim_start()
            } else {
                if lines.is_empty() {
                    if trimmed.is_empty() {
                        continue;
                    }
                    // An unmarked response can only belong to an unambiguous solo speaker.
                    if headings.len() != 1 {
                        return Err("invalid-classic-speaker");
                    }
                    let (name, id) = headings.first_key_value().unwrap();
                    lines.push_back((*id, String::new()));
                    trimmed
                        .strip_prefix(name)
                        .and_then(|t| t.strip_prefix(':'))
                        .unwrap_or(trimmed)
                        .trim_start()
                } else {
                    line
                }
            };
            let body = &mut lines.back_mut().unwrap().1;
            if !body.is_empty() {
                body.push('\n');
            }
            body.push_str(content);
        }
        for (_, body) in &mut lines {
            body.truncate(body.trim_end().len());
            if body.is_empty() {
                return Err("empty-answer");
            }
        }
        self.pending_lines = lines;
        Ok(())
    }
    pub(super) fn take_line(&mut self) -> Result<(), &'static str> {
        let (id, text) = self.pending_lines.pop_front().ok_or("empty-answer")?;
        self.select_line(id);
        self.answer = Some(text);
        Ok(())
    }
}
