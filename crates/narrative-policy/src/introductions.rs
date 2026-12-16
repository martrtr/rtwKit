use rintawa_discovery_contracts::{self as discovery, introductions as intro};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Introductions {
    pub binding: String,
    pub perspective: String,
    pub actor_kind: String,
    pub place_kind: String,
}
impl Introductions {
    pub(super) fn valid(&self) -> bool {
        super::x::identifier(&self.binding)
            && super::x::identifier(&self.perspective)
            && self.actor_kind != self.place_kind
            && discovery::valid_kind(&self.actor_kind)
            && discovery::valid_kind(&self.place_kind)
    }

    // The response remains streamable Markdown. Only these reserved destinations
    // in the selected narrator's fresh output can propose a public label.
    pub(super) fn extract(&self, text: &str) -> (String, Vec<intro::Proposal>) {
        let mut clean = String::new();
        let mut proposals = Vec::<intro::Proposal>::new();
        let mut rest = text;
        while let Some((before, tail)) = rest.split_once('[') {
            clean.push_str(before);
            rest = tail;
            // Bound scans even for malformed runs of opening brackets.
            let label = &tail[..tail.floor_char_boundary(tail.len().min(256))];
            let Some((name, _)) = label.split_once("](") else {
                clean.push('[');
                continue;
            };
            if before.ends_with('!') || name.contains(['[', ']', '\n']) {
                clean.push('[');
                continue;
            }
            let link = &tail[name.len() + 2..];
            let dest = &link[..link.floor_char_boundary(link.len().min(1100))];
            let Some((target, _)) = dest.split_once(')') else {
                clean.push('[');
                continue;
            };
            let (role, description) = target.split_once(' ').unwrap_or((target, ""));
            let kind = match role {
                "speak" | "silent" => &self.actor_kind,
                "place" => &self.place_kind,
                _ => {
                    clean.push('[');
                    continue;
                }
            };
            rest = &link[target.len() + 1..];
            clean.push_str(name);
            let mut name = name.trim();
            if role == "place" {
                // Models sometimes link a whole phrase or even a generic
                // noun ("ворота [города](place)"). Keep quoted titles and
                // scripts without case. Lowercase actor roles remain valid.
                let quotes = [
                    ('«', '»'),
                    ('“', '”'),
                    ('"', '"'),
                    ('「', '」'),
                    ('『', '』'),
                ];
                if let Some(title) = quotes
                    .iter()
                    .find_map(|&(left, right)| name.split_once(left)?.1.strip_suffix(right))
                {
                    name = title.trim();
                } else if name.chars().any(char::is_lowercase)
                    && !name.chars().any(char::is_uppercase)
                    && !quotes
                        .iter()
                        .any(|&(left, right)| before.ends_with(left) && rest.starts_with(right))
                {
                    continue;
                }
            }
            let description = description.trim().trim_matches('"');
            if !discovery::valid_content(name, description) {
                continue;
            }
            if let Some(previous) = proposals
                .iter_mut()
                .find(|p| p.kind == *kind && p.name == name)
            {
                previous.speak |= role == "speak";
            } else if proposals.len() < intro::LIMIT {
                proposals.push(intro::Proposal {
                    kind: kind.clone(),
                    name: name.into(),
                    description: description.into(),
                    speak: role == "speak",
                });
            }
        }
        clean.push_str(rest);
        // A model can still append direct speech after marking the
        // speaker. Keep the introduction, let the actual actor deliver it.
        if proposals.iter().any(|p| p.speak)
            && let Some(pos) = [
                ": —", ": –", ": «", ": “", ": \"", "\n— ", "\n– ", ". — ", "! — ", "? — ",
            ]
            .iter()
            .filter_map(|sep| clean.find(sep))
            .min()
            && proposals
                .iter()
                .any(|p| p.speak && clean[..pos].contains(&p.name))
        {
            let prefix = clean[..pos].trim_end().trim_end_matches(':').trim_end();
            clean.truncate(prefix.len());
            if !clean.ends_with(['.', '!', '?']) {
                clean.push('.');
            }
            proposals.retain(|p| clean.contains(&p.name));
        }
        (clean, proposals)
    }
}

impl super::State {
    pub(super) fn narrator_introductions(&self) -> Option<&Introductions> {
        let config = self.config.introductions.as_ref()?;
        let subject = self.selection.as_ref()?.subject?;
        (self.discovery_enabled
            && self.requested_subject.is_none()
            && self.response_prefix.is_none()
            && self.context.iter().flat_map(|s| &s.contributions).any(|c| {
                c.schema == "rintawa.context.narrator@1" && c.value["narratorId"] == json!(subject)
            }))
        .then_some(config)
    }

    // Discovery reports only newly joined speakers. A repeat introduction
    // may also address a known actor. Match that actor against the original
    // eligible cast, then recheck both kinds of speaker after recapture.
    pub(super) fn resolve_speakers(
        &mut self,
        joined: Vec<intro::Speaker>,
    ) -> Result<(), &'static str> {
        let mut fresh = std::collections::BTreeMap::new();
        let mut ids = std::collections::BTreeSet::new();
        for speaker in joined {
            if speaker.item_id.is_nil()
                || self.labels.contains_key(&speaker.item_id)
                || !ids.insert(speaker.item_id)
                || !self
                    .proposals
                    .iter()
                    .any(|p| p.speak && p.name == speaker.name)
                || fresh.insert(speaker.name, speaker.item_id).is_some()
            {
                return Err("invalid-introduction");
            }
        }
        let narrator = self
            .context
            .iter()
            .flat_map(|s| &s.contributions)
            .find(|c| c.schema == "rintawa.context.narrator@1")
            .ok_or("invalid-introduction")?;
        let player = narrator.value["playerName"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        for proposal in self.proposals.iter().filter(|p| p.speak) {
            let key = proposal.name.to_lowercase();
            if player == key {
                continue;
            }
            let speaker = if let Some(item_id) = fresh.remove(&proposal.name) {
                intro::Speaker {
                    item_id,
                    name: proposal.name.clone(),
                }
            } else {
                let mut matches = self
                    .labels
                    .iter()
                    .filter(|(_, label)| label.trim().to_lowercase() == key);
                let Some((&id, label)) = matches.next() else {
                    continue;
                };
                if matches.next().is_some()
                    || narrator.value["narratorId"] == json!(id)
                    || !self
                        .eligible
                        .as_ref()
                        .is_some_and(|cast| cast.contains(&id))
                {
                    continue;
                }
                intro::Speaker {
                    item_id: id,
                    name: label.clone(),
                }
            };
            if !self.speakers.iter().any(|s| s.item_id == speaker.item_id) {
                self.speakers.push_back(speaker);
            }
        }
        Ok(())
    }

    // One transfer per exchange. An introduction can consume the first
    // output, but a queued speaker always takes precedence over a transfer.
    pub(super) fn exchange_recipient(&self) -> Option<intro::Speaker> {
        if !self.speakers.is_empty()
            || self.outputs >= self.config.max_outputs
            || self.config.introductions.is_none()
        {
            return None;
        }
        let selection = self.selection.as_ref()?;
        let from = selection.subject?;
        let narrator = self
            .context
            .iter()
            .flat_map(|s| &s.contributions)
            .find(|c| c.schema == "rintawa.context.narrator@1")?
            .value["narratorId"]
            .as_str()?;
        if narrator == from.to_string() {
            return None;
        }
        let introduced = match (self.outputs, self.requested_subject) {
            (1, None) => false,
            (2, Some(id)) if id == from => {
                let previous = self
                    .capture
                    .as_ref()?
                    .history
                    .items
                    .iter()
                    .rev()
                    .find(|row| row["role"] != "data")?;
                if previous["role"] != "assistant" || previous["subject"] != narrator {
                    return None;
                }
                true
            }
            _ => return None,
        };
        let mut text = self.answer.as_deref()?.trim();
        if let Some((_, line)) = text.strip_prefix('*').and_then(|s| s.split_once('*')) {
            text = line.trim_start();
        }
        let text = text.trim_start_matches(['—', '–', '-', ' ']).to_lowercase();
        let ids = self.eligible.as_ref()?;
        let names = ids
            .iter()
            .map(|id| self.labels.get(id).map(|s| s.trim().to_lowercase()))
            .collect::<Option<Vec<_>>>()?;
        let index = super::direction_prompt::addressed(&text, &names, false)?;
        let summons = introduced && text.strip_prefix(&names[index])?.starts_with('!');
        if !selection.continue_after_reply && !text.ends_with('?') && !summons {
            return None;
        }
        let id = ids[index];
        if id == from || narrator == id.to_string() {
            return None;
        }
        Some(intro::Speaker {
            item_id: id,
            name: self.labels[&id].clone(),
        })
    }
}
