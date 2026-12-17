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
            || self.subjects.len() > 512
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
        if self.outputs >= self.max_outputs
            || (self.subjects.len() == 1
                && self.outputs > 0
                && !self
                    .history
                    .iter()
                    .rev()
                    .find(|row| row["role"] != "data")
                    .is_some_and(|row| {
                        row["role"] == "assistant"
                            && row["subject"].is_string()
                            && row["subject"] != json!(self.subjects[0])
                    }))
            || self.explicit_player_hold()
        {
            return Ok(Some(Selection {
                finish: true,
                continue_after_reply: false,
                subject: None,
                attribution: Value::Null,
                instruction: String::new(),
            }));
        }
        if !prompt::uses_model(self.subjects.len(), self.outputs, self.max_outputs) {
            return Ok(Some(Selection {
                finish: false,
                continue_after_reply: false,
                subject: Some(self.subjects[0]),
                attribution: Value::Null,
                instruction: "Write the selected subject's next response.".into(),
            }));
        }
        if let Some(selection) = self.reciprocal_exchange() {
            return Ok(Some(selection));
        }
        if let Some(subject) = self.direct_addressee() {
            // An indirect request (including inflected names) can need a
            // second speaker. Decide after hearing the actual question.
            let indirect = self
                .history
                .iter()
                .rev()
                .find(|r| r["role"] != "data")
                .and_then(|r| r["text"].as_str())
                .and_then(|s| s.split_once([',', ':']))
                .is_some_and(|(_, s)| {
                    matches!(
                        s.split_whitespace()
                            .next()
                            .map(str::to_lowercase)
                            .as_deref(),
                        Some("ask" | "спроси")
                    )
                });

            return Ok(Some(Selection {
                finish: false,
                continue_after_reply: indirect || self.allow_unattributed || self.role_roster().is_none(),
                subject: Some(subject),
                attribution: Value::Null,
                instruction: "Answer the latest player's direct question as the selected subject; address the actual player, not a different person mentioned in the profile. When it asks about an established public fact, give the direct factual answer from the established public history first, including the requested concrete detail. Do not merely say you know it; then express the character’s attitude.".into(),
            }));
        }
        if let Some(subject) = self.arrival_narrator() {
            return Ok(Some(Selection {
                finish: false,
                continue_after_reply: false,
                subject: Some(subject),
                attribution: Value::Null,
                instruction: "Establish the arrival and introduce the actual people encountered. Someone from the previous location cannot answer for them.".into(),
            }));
        }
        Ok(None)
    }

    // Arrival is a world action. A previous bystander may be the only
    // eligible NPC, but cannot represent an as-yet unregistered recipient.
    // Restrict the shortcut to a clear first-person action at the start of
    // the turn. Quotations, plans, questions and ambiguous casts use routing.
    fn arrival_narrator(&self) -> Option<Uuid> {
        if self.outputs != 0 || self.allow_unattributed || self.max_outputs < 2 {
            return None;
        }
        let row = self.history.iter().rev().find(|r| r["role"] != "data")?;
        if row["role"] != "user" {
            return None;
        }
        let action = row["text"]
            .as_str()?
            .trim_start_matches(['*', ' ', '\n', '\t'])
            .to_lowercase();
        let action = action.strip_prefix("я ").unwrap_or(&action);
        if ![
            "вхожу в ",
            "захожу в ",
            "вхожу во ",
            "захожу во ",
            "прихожу в ",
            "захожу к ",
            "прихожу к ",
            "i enter ",
            "i walk into ",
            "i step into ",
            "i arrive at ",
        ]
        .iter()
        .any(|phrase| {
            action
                .strip_prefix(phrase)
                .is_some_and(|rest| !rest.trim().is_empty())
        }) {
            return None;
        }
        let mut narrators = self
            .role_roster()?
            .into_iter()
            .filter(|(_, role)| role == "narrator");
        let (id, _) = narrators.next()?;
        narrators.next().is_none().then_some(id)
    }

    fn role_roster(&self) -> Option<std::collections::BTreeMap<Uuid, String>> {
        let mut roles = std::collections::BTreeMap::new();
        for row in &self.context {
            let Some(entries) = prompt::roster_fact(&json!(row), "speakerTraits") else {
                continue;
            };
            for entry in entries {
                let id = Uuid::parse_str(entry["subject"].as_str()?).ok()?;
                if !self.subjects.contains(&id) {
                    continue;
                }
                let role = entry["role"].as_str()?;
                if !matches!(role, "NPC" | "narrator")
                    || roles.insert(id, role.to_owned()).is_some()
                {
                    return None;
                }
            }
        }
        (roles.len() == self.subjects.len()).then_some(roles)
    }

    /// A bounded, explicit request for two people to exchange words is
    /// different from guessing natural activation in free-form roleplay.
    /// Resolve the second actor from the same action and newly saved first
    /// reply, never from a hidden plan or an earlier completed exchange.
    fn reciprocal_exchange(&self) -> Option<Selection> {
        if self.outputs > 1 || self.allow_unattributed {
            return None;
        }
        let mut public = self.history.iter().rev().filter(|r| r["role"] != "data");
        let previous = if self.outputs == 1 {
            let row = public.next()?;
            if row["role"] != "assistant" {
                return None;
            }
            Some(Uuid::parse_str(row["subject"].as_str()?).ok()?)
        } else {
            None
        };
        let user = public.next()?;
        if user["role"] != "user" {
            return None;
        }
        let text = user["text"].as_str()?.trim().to_lowercase();

        fn command(text: &str, allow_topic: bool) -> bool {
            let text = text.trim();
            // A colon introduces the user's topic, which stays in the
            // transcript rather than becoming an executable instruction.
            let phrase =
                if allow_topic {
                    text.split_once(':').map_or(text, |(head, tail)| {
                        if tail.trim().is_empty() { text } else { head }
                    })
                } else {
                    text
                };
            let phrase = phrase.trim().trim_end_matches(['.', '!', ' ']).trim();
            let phrase = phrase
                .strip_prefix("now ")
                .or_else(|| phrase.strip_prefix("а теперь "))
                .or_else(|| phrase.strip_prefix("теперь "))
                .unwrap_or(phrase);
            let phrase = phrase
                .strip_prefix("please, ")
                .or_else(|| phrase.strip_prefix("please "))
                .or_else(|| phrase.strip_prefix("пожалуйста, "))
                .or_else(|| phrase.strip_prefix("пожалуйста "))
                .unwrap_or(phrase);
            let phrase = phrase
                .strip_suffix(", please")
                .or_else(|| phrase.strip_suffix(" please"))
                .or_else(|| phrase.strip_suffix(", пожалуйста"))
                .or_else(|| phrase.strip_suffix(" пожалуйста"))
                .unwrap_or(phrase);
            matches!(
                phrase,
                "talk to each other"
                    | "поговорите друг с другом"
                    | "поговорите пожалуйста друг с другом"
                    | "поговорите, пожалуйста, друг с другом"
            )
        }

        fn asks<'a>(text: &'a str, name: &str) -> Option<&'a str> {
            let rest = text
                .trim()
                .strip_prefix("ask ")
                .or_else(|| text.trim().strip_prefix("спроси "))?;
            let question = rest.strip_prefix(name).and_then(|r| {
                r.strip_prefix(',')
                    .or_else(|| r.strip_prefix(':'))
                    .or_else(|| r.strip_prefix(' '))
            })?;
            let q = question.trim();
            [
                "why ",
                "what ",
                "where ",
                "how ",
                "when ",
                "who ",
                "whether ",
                "if ",
                "почему ",
                "что ",
                "где ",
                "как ",
                "когда ",
                "кто ",
                "зачем ",
                "куда ",
            ]
            .iter()
            .any(|prefix| q.starts_with(prefix))
            .then_some(q)
        }
        let roles = self.role_roster();
        let (pair, ask) = if command(&text, false) {
            let roles = roles.as_ref()?;
            let npcs = self
                .subjects
                .iter()
                .copied()
                .filter(|id| roles.get(id).is_some_and(|r| r == "NPC"))
                .collect::<Vec<_>>();
            if npcs.len() != 2 || self.subjects.len() > 3 {
                return None;
            }
            ([npcs[0], npcs[1]], None)
        } else {
            // Reconstruct the complete name table, without excluding the
            // immediately previous actor (unlike semantic direction).
            let candidates = prompt::candidates(
                &self.history,
                &json!({"eligibleSubjects":self.subjects,"context":self.context}),
            );
            let mut names = std::collections::BTreeMap::new();
            let mut original_names = std::collections::BTreeMap::new();
            for row in candidates.as_array()? {
                let original = row["label"].as_str()?.trim();
                let label = original.to_lowercase();
                let id = Uuid::parse_str(row["subject"].as_str()?).ok()?;
                if label.is_empty() || names.insert(label, id).is_some() {
                    return None;
                }
                original_names.insert(id, original.to_owned());
            }
            let mut matched = None;
            for (first, first_id) in &names {
                let Some(raw) = text.strip_prefix(first) else {
                    continue;
                };
                let vocative = raw.strip_prefix(',').or_else(|| raw.strip_prefix(':'));
                let Some(rest) = vocative
                    .or_else(|| raw.strip_prefix(" and "))
                    .or_else(|| raw.strip_prefix(" и "))
                else {
                    continue;
                };
                for (second, second_id) in &names {
                    if first_id == second_id {
                        continue;
                    }
                    let after_pair = rest.trim().strip_prefix(second);
                    let reciprocal = after_pair
                        .and_then(|r| r.strip_prefix(',').or_else(|| r.strip_prefix(':')))
                        .is_some_and(|tail| command(tail, true));
                    // A named pair already in conversation needs both voices.
                    // Restrict this to an affirmative present-tense exchange
                    // between two known NPCs, never a question about them.
                    let ongoing = vocative.is_none()
                        && roles.as_ref().is_some_and(|roles| {
                            [first_id, second_id]
                                .iter()
                                .all(|id| roles.get(id).is_some_and(|r| r == "NPC"))
                        })
                        && after_pair
                            .and_then(|tail| tail.strip_prefix(' '))
                            .is_some_and(|action| {
                                !action.contains('?')
                                    && [
                                        "спорят о ",
                                        "обсуждают ",
                                        "разговаривают о ",
                                        "are arguing about ",
                                        "are discussing ",
                                        "are talking about ",
                                    ]
                                    .iter()
                                    .any(|prefix| action.starts_with(prefix))
                            });
                    let ask = vocative
                        .and_then(|_| asks(rest, second))
                        .map(|q| (original_names[second_id].clone(), q));
                    if (reciprocal || ongoing || ask.is_some())
                        && matched.replace(([*first_id, *second_id], ask)).is_some()
                    {
                        return None;
                    }
                }
            }
            matched?
        };
        if previous.is_some_and(|id| id != pair[0]) {
            return None;
        }
        let first = self.outputs == 0;
        Some(Selection {
            finish: false,
            continue_after_reply: first && self.max_outputs > 1,
            subject: Some(if first { pair[0] } else { pair[1] }),
            attribution: Value::Null,
            instruction: if first {
                if let Some((name, question)) = ask {
                    if question.len() + name.len() <= 1024 {
                        format!(
                            "Ask {name} the exact question requested by the player: {}? Adapt the pronouns to address them directly, but do not replace it with another question. Leave their answer for them.",
                            question.trim_end_matches(['.', '?', '!', ' '])
                        )
                    } else {
                        "Ask the other named participant the question the player requested. Address them directly; leave their answer to them.".into()
                    }
                } else {
                    "Start the requested exchange with the other participant. Address that participant directly in one short beat; leave their reply to them.".into()
                }
            } else {
                "Respond directly to the previous participant's newest words or action. Advance their exchange in one short beat, without repeating their words or speaking for them.".into()
            },
        })
    }

    // Only unequivocal requests to withhold replies or return a decision to
    // the player are deterministic. A bare in-character "wait" is not one.
    fn explicit_player_hold(&self) -> bool {
        if self.outputs != 0 {
            return false;
        }
        let Some(row) = self.history.iter().rev().find(|row| row["role"] != "data") else {
            return false;
        };
        if row["role"] != "user" {
            return false;
        }
        let Some(text) = row["text"].as_str() else {
            return false;
        };
        let text = text.trim().to_lowercase();
        if text.ends_with('?') {
            return false;
        }
        let last = text
            .trim_end_matches(['.', '!', '?', ' '])
            .rsplit(['.', '!', '?', ';'])
            .next()
            .unwrap_or("")
            .trim();
        fn hold(clause: &str) -> bool {
            let clause = clause
                .strip_prefix("please, ")
                .or_else(|| clause.strip_prefix("please "))
                .or_else(|| clause.strip_prefix("пожалуйста, "))
                .unwrap_or(clause);
            matches!(
                clause,
                "wait for my decision"
                    | "don't reply yet"
                    | "do not reply yet"
                    | "дождись моего решения"
                    | "подожди моего решения"
                    | "не отвечай пока"
                    | "пока не отвечай"
            )
        }
        if hold(last) {
            return true;
        }
        if self.subjects.len() == 1 {
            let context = json!({"eligibleSubjects":self.subjects,"context":self.context});
            let candidates = prompt::candidates(&self.history, &context);
            if let Some(label) = candidates[0]["label"].as_str() {
                let label = label.trim().to_lowercase();
                if let Some(rest) = last
                    .strip_prefix(&label)
                    .and_then(|rest| rest.strip_prefix(',').or_else(|| rest.strip_prefix(':')))
                {
                    return hold(rest.trim());
                }
            }
        }
        false
    }

    // A leading name followed by a vocative comma or colon is cheap, strong
    // evidence. Do not infer a recipient from incidental mentions, quoted
    // dialogue, duplicate labels or a request naming several participants.
    fn direct_addressee(&self) -> Option<Uuid> {
        if self.outputs != 0 {
            return None;
        }
        let row = self
            .history
            .iter()
            .rev()
            .find(|row| row["role"] != "data")?;
        if row["role"] != "user" {
            return None;
        }
        let text = row["text"].as_str()?.trim().to_lowercase();
        let context = json!({"eligibleSubjects":self.subjects,"context":self.context});
        let candidates = prompt::candidates(&self.history, &context);
        let rows = candidates.as_array()?;
        // A leading singular address can mention a different actor as the
        // subject of the question. Reject additional vocatives, not ordinary
        // references ("Kaya, Kor said ... Explain why.").
        let labels = rows
            .iter()
            .map(|row| row["label"].as_str().map(|name| name.trim().to_lowercase()))
            .collect::<Option<Vec<_>>>()?;
        let index = prompt::addressed(&text, &labels, true)?;
        let candidate = rows[index]["candidate"].as_u64()?.checked_sub(1)? as usize;
        self.subjects.get(candidate).copied()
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
    // A received analysis can fail validation while its completion remains known.
    // Keep its receipt; an invalid decision is not a lost publication.
    #[cfg(any(target_arch = "wasm32", test))]
    fn analysis_reply(&self, text: &str) -> x::ProviderReply {
        use x::context::DIRECTION;
        let receipt = json!({"analysis":"completed"});
        match self.decide(text) {
            Ok(selection) => x::ProviderReply::completed(
                DIRECTION,
                json!(selection),
                json!({"analysis":"completed","selection":selection}),
            ),
            Err(code) => x::ProviderReply {
                status: x::Status::Failed,
                operation: None,
                output_schema: DIRECTION.into(),
                value: Value::Null,
                error: Some(x::Failure {
                    code: code.into(),
                    outcome: x::Outcome::Partial,
                }),
                receipt,
                progress: vec![],
                next: None,
            },
        }
    }
    pub fn decide(&self, text: &str) -> Result<Selection, &'static str> {
        #[derive(Deserialize)]
        #[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
        enum Decision {
            End,
            Narration,
            Subject {
                candidate: u32,
                #[serde(default)]
                focus: Option<String>,
                #[serde(default, rename = "continueAfterReply")]
                continue_after_reply: bool,
            },
        }
        if text.len() > 2048 {
            return Err("invalid-direction-output");
        }
        let text = text.trim();
        let text = text
            .strip_prefix("```json")
            .or_else(|| text.strip_prefix("```"))
            .and_then(|text| text.strip_suffix("```"))
            .map(str::trim)
            .unwrap_or(text);
        let value: x::context::Selection = match x::decode::<Decision>(text.as_bytes())
            .map_err(|_| "invalid-direction-output")?
        {
            Decision::End => Selection {
                finish: true,
                continue_after_reply: false,
                subject: None,
                attribution: Value::Null,
                instruction: String::new(),
            },
            Decision::Narration => Selection {
                finish: false,
                continue_after_reply: true,
                subject: None,
                attribution: json!({"label":"Narrator"}),
                instruction:
                    "Describe only the next public event; do not speak for an eligible subject."
                        .into(),
            },
            Decision::Subject {
                candidate,
                focus,
                continue_after_reply,
            } => {
                let context =
                    json!({"eligibleSubjects":self.subjects,"outputsAlreadyWritten":self.outputs});
                let subjects = prompt::model_subjects(&self.history, &context);
                let id = candidate
                    .checked_sub(1)
                    .and_then(|index| subjects.get(index as usize))
                    .and_then(|subject| x::codec::canonical_uuid((*subject).clone()).ok())
                    .ok_or("subject-not-eligible")?;
                if focus
                    .as_deref()
                    .is_some_and(|focus| focus.len() > 512 || focus.chars().any(char::is_control))
                {
                    return Err("invalid-direction-output");
                }
                let instruction = match focus.as_deref().map(str::trim) {
                    None | Some("") => {
                        "Write only the selected subject's next public response.".into()
                    }
                    Some(focus) => format!(
                        "Write only the selected subject's next public response. Descriptive focus: {focus}"
                    ),
                };
                Selection {
                    finish: false,
                    continue_after_reply: continue_after_reply
                        && self.subjects.len() != 1
                        && self.outputs + 1 < self.max_outputs,
                    subject: Some(id),
                    attribution: Value::Null,
                    instruction,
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
use rintawa_inference_contracts::guest_operation as inference;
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
    fn single_requested_speaker_can_follow_the_narrator_without_paid_direction() {
        let mut i = input();
        let narrator = i.subjects.remove(0);
        let actor = i.subjects[0];
        i.allow_unattributed = false;
        i.outputs = 1;
        i.history
            .push(json!({"role":"assistant","subject":narrator,"text":"The messenger arrives."}));
        i.history
            .push(json!({"role":"data","text":"Later context"}));
        let choice = i.fast().unwrap().unwrap();
        assert_eq!(choice.subject, Some(actor));
        assert!(!choice.continue_after_reply);
        i.history[1]["subject"] = json!(actor);
        assert!(i.fast().unwrap().unwrap().finish);
        i.history[1]["subject"] = Value::Null;
        assert!(i.fast().unwrap().unwrap().finish);
        i.history[1]["subject"] = json!(narrator);
        i.outputs = i.max_outputs;
        assert!(i.fast().unwrap().unwrap().finish);
    }

    #[test]
    fn unambiguous_leading_address_skips_paid_direction() {
        let mut i = input();
        i.context.push(x::context::Contribution {
            id:"candidates".into(), schema:"rintawa.context.facts@1".into(),
            value:json!({"text":json!({"availableSpeakers":[{"subject":i.subjects[0],"label":"Кая"},{"subject":i.subjects[1],"label":"Кор"}]}).to_string(),"sourceRefs":i.subjects}),
            provenance:Value::Null,revision:"0".into(),
        });
        i.history[0]["text"] = json!("КАЯ, объясни, чего ты боишься.");
        assert_eq!(i.fast().unwrap().unwrap().subject, Some(i.subjects[0]));
        i.history[0]["text"] =
            json!("Кая, Кор говорит, что ей больно от твоего недоверия. Объясни, чего ты боишься.");
        assert_eq!(i.fast().unwrap().unwrap().subject, Some(i.subjects[0]));
        i.history[0]["text"] = json!("Кор, если мы уйдём, где искать запасной ключ?");
        assert_eq!(i.fast().unwrap().unwrap().subject, Some(i.subjects[1]));
        for ambiguous in [
            "Кая, Кор, поговорите",
            "Кая, Кор, что вы думаете?",
            "Кая, не отвечай",
            "Кая, подожди",
            "Я видел Каю",
            "\"Кая, привет\"",
            "Кая",
        ] {
            i.history[0]["text"] = json!(ambiguous);
            assert!(i.fast().unwrap().is_none(), "{ambiguous}");
        }
        i.history[0]["text"] = json!("Кая, объясни, чего ты боишься.");
        i.outputs = 1;
        assert!(i.fast().unwrap().is_none());
    }
    #[test]
    fn explicit_singular_address_ends_burst_with_complete_role_roster() {
        let mut i = input();
        i.allow_unattributed = false;
        let npc = i.subjects[0];
        let other = i.subjects[1];
        i.history[0]["text"] = json!("Кая, почему ты не хочешь выходить под дождь?");
        i.context.push(x::context::Contribution {
            id:"candidates".into(), schema:"rintawa.context.facts@1".into(),
            value:json!({"text":json!({"availableSpeakers":[{"subject":npc,"label":"Кая"},{"subject":other,"label":"Рассказчик"}]}).to_string(),"sourceRefs":i.subjects}),
            provenance:Value::Null,revision:"0".into(),
        });
        assert!(i.fast().unwrap().unwrap().continue_after_reply);
        let roster = |role: &str| x::context::Contribution {
            id: "traits".into(),
            schema: "rintawa.context.facts@1".into(),
            value: json!({"text":json!({"speakerTraits":[{"subject":npc,"label":"Кая","role":"NPC"},{"subject":other,"label":"Рассказчик","role":role}]}).to_string(),"sourceRefs":[npc,other]}),
            provenance: Value::Null,
            revision: "0".into(),
        };
        i.context.push(roster("NPC"));
        assert!(!i.fast().unwrap().unwrap().continue_after_reply);
        i.context.pop();
        i.context.push(roster("narrator"));
        let choice = i.fast().unwrap().unwrap();
        assert_eq!(choice.subject, Some(npc));
        assert!(!choice.continue_after_reply);
        i.context.push(roster("narrator"));
        assert!(i.fast().unwrap().unwrap().continue_after_reply);
        i.context.pop();
        i.history[0]["text"] = json!("Кая, спроси у Мирона, где ключ?");
        let indirect = i.fast().unwrap().unwrap();
        assert_eq!(indirect.subject, Some(npc));
        assert!(indirect.continue_after_reply);
        i.history[0]["text"] = json!("Рассказчик, что происходило дальше?");
        assert!(!i.fast().unwrap().unwrap().continue_after_reply);
    }
    #[test]
    fn entering_a_new_place_never_selects_the_previous_bystander() {
        let mut i = input();
        i.allow_unattributed = false;
        let npc = i.subjects[0];
        let narrator = i.subjects[1];
        i.context.push(x::context::Contribution {
            id: "roles".into(),
            schema: "rintawa.context.facts@1".into(),
            value: json!({"text":json!({"speakerTraits":[{"subject":npc,"label":"Сторож","role":"NPC"},{"subject":narrator,"label":"Рассказчик","role":"narrator"}]}).to_string()}),
            provenance: Value::Null,
            revision: "0".into(),
        });
        for arrival in [
            "Захожу в лавку «Медная струна». Лада и Мирон, что продаёте?",
            "*Я вхожу в таверну.*",
            "I walk into the tavern. How much for a bed?",
        ] {
            i.history[0]["text"] = json!(arrival);
            let choice = i.fast().unwrap().unwrap();
            assert_eq!(choice.subject, Some(narrator));
            assert!(!choice.continue_after_reply);
        }
        for mention in [
            "«Захожу в лавку», — читаю вслух.",
            "I might enter the tavern.",
            "Где лавка «Медная струна»?",
        ] {
            i.history[0]["text"] = json!(mention);
            assert!(i.fast().unwrap().is_none());
        }
        i.history[0]["text"] = json!("Захожу в лавку.");
        i.outputs = 1;
        assert!(i.fast().unwrap().is_none());
        i.outputs = 0;
        i.context.clear();
        assert!(i.fast().unwrap().is_none());
    }
    #[test]
    fn explicit_exchange_uses_two_exact_committed_speakers_and_no_third_beat() {
        let mut i = input();
        i.allow_unattributed = false;
        let (a, b, n) = (i.subjects[0], i.subjects[1], Uuid::from_u128(3));
        // The narrator can appear first in the stable eligible order.
        i.subjects = vec![n, a, b];
        i.context.push(x::context::Contribution {
            id:"candidates".into(), schema:"rintawa.context.facts@1".into(),
            value:json!({"text":json!({"availableSpeakers":[{"subject":n,"label":"Storyteller"},{"subject":a,"label":"Кая"},{"subject":b,"label":"Кор"}]}).to_string(),"sourceRefs":i.subjects}),
            provenance:Value::Null,revision:"0".into(),
        });
        i.context.push(x::context::Contribution {
            id:"traits".into(), schema:"rintawa.context.facts@1".into(),
            value:json!({"text":json!({"speakerTraits":[{"subject":n,"label":"Storyteller","role":"narrator"},{"subject":a,"label":"Кая","role":"NPC"},{"subject":b,"label":"Кор","role":"NPC"}]}).to_string(),"sourceRefs":i.subjects}),
            provenance:Value::Null,revision:"0".into(),
        });
        for (text, first, second) in [
            ("Кая, Кор, поговорите друг с другом: обсудите дождь.", a, b),
            ("Кор и Кая, поговорите, пожалуйста, друг с другом!", b, a),
            ("Кор и Кая спорят о залоге. Кая перебивает сестру.", b, a),
            ("Кая and Кор are discussing the price.", a, b),
            ("А теперь поговорите пожалуйста друг с другом", a, b),
            ("Кая, спроси Кор, почему она хочет уйти одна.", a, b),
            ("Кор, спроси Кая, где ключ.", b, a),
        ] {
            i.history = vec![json!({"role":"user","text":text})];
            i.outputs = 0;
            let first_choice = i.fast().unwrap().unwrap();
            assert_eq!(first_choice.subject, Some(first), "{text}");
            assert!(first_choice.continue_after_reply);
            if text.contains("спроси") {
                assert!(
                    first_choice.instruction.starts_with(if second == b {
                        "Ask Кор"
                    } else {
                        "Ask Кая"
                    }) && first_choice.instruction.contains(if second == b {
                        "почему она хочет уйти одна?"
                    } else {
                        "где ключ?"
                    })
                );
            }
            i.outputs = 1;
            i.history
                .push(json!({"role":"assistant","subject":first,"text":"First exact reply"}));
            let second_choice = i.fast().unwrap().unwrap();
            assert_eq!(second_choice.subject, Some(second), "{text}");
            assert!(!second_choice.continue_after_reply);
            i.history[1]["subject"] = json!(n);
            assert!(i.fast().unwrap().is_none());
            // A fresh Continue after a prior assistant reply does not replay
            // the player's earlier exchange request.
            i.outputs = 0;
            assert!(i.fast().unwrap().is_none());
        }
        i.history = vec![
            json!({"role":"user","text":"Кая, Кор, поговорите друг с другом. Не отвечай пока."}),
        ];
        assert!(i.fast().unwrap().unwrap().finish);
        for ambiguous in [
            "Кая, Кор, поговорите",
            "Кая, Кор, поговорите друг с другом?",
            "Я попросил Каю и Кор поговорить друг с другом.",
            "Кая, спроси Кор не отвечать.",
            "Кая, спроси Корова, почему он пришёл.",
            "Кая и Кор спорят о залоге?",
            "Кая и Кор обсуждали погоду вчера.",
            "Кая и Кор не спорят о залоге.",
            "Storyteller и Кор спорят о залоге.",
        ] {
            i.history[0]["text"] = json!(ambiguous);
            assert!(i.fast().unwrap().is_none(), "{ambiguous}");
        }
        i.history[0]["text"] = json!("Кая, Кор, поговорите друг с другом.");
        i.max_outputs = 1;
        assert!(!i.fast().unwrap().unwrap().continue_after_reply);
        i.max_outputs = 3;
        i.context.pop();
        i.history[0]["text"] = json!("Поговорите друг с другом.");
        assert!(
            i.fast().unwrap().is_none(),
            "implicit exchange requires complete role hints"
        );
    }
    #[test]
    fn explicit_player_hold_needs_no_public_inference_even_with_one_actor() {
        let mut i = input();
        i.subjects.truncate(1);
        let actor = i.subjects[0];
        i.history =
            vec![json!({"role":"assistant","subject":actor,"label":"Кая","text":"Я слушаю."})];
        for text in [
            "Пожалуйста, остановись. Теперь я сам решу, что делать дальше; дождись моего решения.",
            "Please wait for my decision.",
            "Кая, не отвечай пока.",
        ] {
            i.history.truncate(1);
            i.history.push(json!({"role":"user","text":text}));
            let selection = i.fast().unwrap().unwrap();
            assert!(selection.finish, "{text}");
            assert!(!selection.continue_after_reply);
        }
        for text in [
            "Подожди! Ты куда идёшь?",
            "Не жди моего решения.",
            "Он сказал: \"не отвечай пока\".",
        ] {
            i.history.truncate(1);
            i.history.push(json!({"role":"user","text":text}));
            assert!(!i.fast().unwrap().unwrap().finish, "{text}");
        }
    }
    #[test]
    fn invalid_completed_analysis_has_known_receipt() {
        let reply = input().analysis_reply("I think somebody should answer.");
        assert_eq!(reply.status, x::Status::Failed);
        let error = reply.error.unwrap();
        assert_eq!(error.outcome, x::Outcome::Partial);
        assert_eq!(error.code, "invalid-direction-output");
        assert_eq!(reply.receipt, json!({"analysis":"completed"}));
        let valid = input().analysis_reply(r#"{"kind":"end"}"#);
        assert_eq!(valid.status, x::Status::Completed);
    }
    #[test]
    fn one_json_fence_is_formatting_but_invented_speakers_are_rejected() {
        let i = input();
        assert!(i.decide("```json\n{\"kind\":\"end\"}\n```").unwrap().finish);
        assert!(i.decide("```\n{\"kind\":\"end\"}\n```").unwrap().finish);
        assert!(i.decide("Here is my answer: {\"kind\":\"end\"}").is_err());
        assert!(i.decide("```json\n{\"kind\":\"subject\",\"subject\":\"00000000-0000-0000-0000-000000000099\"}\n```").is_err());
    }
    #[test]
    fn groups_choose_public_subject_narration_or_end_without_rotation() {
        let i = input();
        assert!(i.fast().unwrap().is_none());
        assert_eq!(
            i.decide(&json!({"kind":"subject","candidate":2}).to_string())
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
            i.decide(&json!({"kind":"subject","candidate":99}).to_string())
                .is_err()
        );
        assert!(
            i.decide("{\"kind\":\"end\",\"kind\":\"narration\"}")
                .is_err()
        );
    }
    #[test]
    fn direction_focus_uses_last_public_speaker_not_trailing_data() {
        let mut i = input();
        i.history.push(json!({"role":"assistant","subject":Uuid::from_u128(2),"label":"Кая","text":"Давай посмотрим?"}));
        i.history
            .push(json!({"role":"data","text":"A contextual note, not a speaker"}));
        let messages = i.messages().unwrap();
        let body: Value = serde_json::from_str(messages[1]["content"].as_str().unwrap()).unwrap();
        assert_eq!(
            body["history"][1],
            json!({"role":"assistant","speaker":2,"text":"Давай посмотрим?"})
        );
        assert!(body.get("conversationFocus").is_none());
        assert_eq!(messages.to_string().matches("Давай посмотрим?").count(), 1);
        assert_eq!(
            body["publicContext"]["candidates"],
            json!([
                {"candidate":1},
                {"candidate":2,"label":"Кая"}
            ])
        );
        assert!(body["publicContext"].get("eligibleSubjects").is_none());
    }
    #[test]
    fn numbered_candidates_keep_eligible_order_even_with_duplicate_labels() {
        let mut i = input();
        // Deliberately reverse candidate labels and include an ineligible one.
        // Display names cannot override UUID membership or candidate order.
        i.context.push(x::context::Contribution {
            id: "candidates".into(),
            schema: "rintawa.context.facts@1".into(),
            value: json!({"text":json!({"availableSpeakers":[
                {"subject": i.subjects[1], "label":"Кая"},
                {"subject":Uuid::from_u128(99),"label":"Кая"},
                {"subject": i.subjects[0], "label":"Кая"}
            ]}).to_string(),"sourceRefs":i.subjects}),
            provenance: Value::Null,
            revision: "0".into(),
        });
        let messages = i.messages().unwrap();
        let body: Value = serde_json::from_str(messages[1]["content"].as_str().unwrap()).unwrap();
        assert_eq!(
            body["publicContext"]["candidates"],
            json!([
                {"candidate":1,"label":"Кая"},
                {"candidate":2,"label":"Кая"}
            ])
        );
        for candidate in [1u32, 2] {
            let selection = i
                .decide(&json!({"kind":"subject","candidate":candidate}).to_string())
                .unwrap();
            assert_eq!(selection.subject, Some(i.subjects[candidate as usize - 1]));
            assert_eq!(
                json!(selection)["subject"],
                json!(i.subjects[candidate as usize - 1].to_string())
            );
        }
        assert_eq!(
            i.decide(r#"{"kind":"subject","candidate":0}"#).unwrap_err(),
            "subject-not-eligible"
        );
        assert_eq!(
            i.decide(r#"{"kind":"subject","candidate":3}"#).unwrap_err(),
            "subject-not-eligible"
        );
        for malformed in [
            r#"{"kind":"subject","candidate":1.5}"#,
            r#"{"kind":"subject","candidate":-1}"#,
            r#"{"kind":"subject","candidate":"1"}"#,
            r#"{"kind":"subject","candidate":1,"candidate":2}"#,
            r#"{"kind":"subject","subject":"00000000-0000-0000-0000-000000000001"}"#,
        ] {
            assert!(i.decide(malformed).is_err(), "accepted {malformed}");
        }
    }

    #[test]
    fn compact_roster_keeps_roles_and_generic_facts_with_no_transport_ids() {
        let mut i = input();
        let a = i.subjects[0];
        let b = i.subjects[1];
        let player = Uuid::from_u128(99);
        i.history = vec![
            json!({"role":"assistant","subject":a,"label":"Kaya","text":"First line"}),
            json!({"role":"assistant","subject":b,"label":"Kaya","text":"Second line"}),
            json!({"role":"user","subject":player,"label":"Player","text":"Latest question"}),
            json!({"role":"assistant","subject":Uuid::from_u128(98),"label":"Former actor","text":"Earlier scene line"}),
            json!({"role":"user","subject":player,"label":"Player","text":"My turn"}),
        ];
        for (id, text) in [
            ("cast",json!({"availableSpeakers":[{"subject":a,"label":"Kaya"},{"subject":b,"label":"Kaya"}]}).to_string()),
            ("traits",json!({"speakerTraits":[{"subject":a,"label":"Kaya","role":"narrator","traits":"restrained"},{"subject":b,"label":"Kaya","role":"NPC","traits":"impulsive"}]}).to_string()),
            ("weather","Rain is falling.".into()),
        ] {
            i.context.push(x::context::Contribution {
                id:id.into(),schema:"rintawa.context.facts@1".into(),
                value:json!({"text":text,"sourceRefs":[a,b]}),revision:"0".into(),provenance:json!({"internal":"stamp"}),
            });
        }
        let messages = i.messages().unwrap();
        let encoded = messages.to_string();
        for id in [a, b, player] {
            assert!(!encoded.contains(&id.to_string()));
        }
        assert!(!encoded.contains("sourceRefs"));
        assert!(!encoded.contains("stamp"));
        assert_eq!(encoded.matches("Latest question").count(), 1);
        assert_eq!(encoded.matches("Rain is falling.").count(), 1);
        let body: Value = serde_json::from_str(messages[1]["content"].as_str().unwrap()).unwrap();
        assert_eq!(body["history"][0]["speaker"], 1);
        assert_eq!(body["history"][1]["speaker"], 2);
        assert_eq!(body["history"][2]["speaker"], "noncandidate-1");
        assert_eq!(body["history"][2]["label"], "Player");
        assert_eq!(body["history"][3]["speaker"], "noncandidate-2");
        assert_eq!(body["history"][4]["speaker"], "noncandidate-1");
        assert!(
            messages[0]["content"]
                .as_str()
                .unwrap()
                .contains("return end when the player should decide")
        );
        assert_eq!(
            body["publicContext"]["candidates"],
            json!([
                {"candidate":1,"label":"Kaya","role":"narrator","traits":"restrained"},
                {"candidate":2,"label":"Kaya","role":"NPC","traits":"impulsive"},
            ])
        );
    }

    #[test]
    fn model_can_finish_after_one_relevant_response_without_an_extra_call() {
        let mut i = input();
        assert!(
            !i.decide(r#"{"kind":"subject","candidate":1}"#)
                .unwrap()
                .continue_after_reply
        );
        assert!(
            !i.decide(r#"{"kind":"subject","candidate":1,"continueAfterReply":false}"#)
                .unwrap()
                .continue_after_reply
        );
        assert!(
            i.decide(r#"{"kind":"subject","candidate":1,"continueAfterReply":true}"#)
                .unwrap()
                .continue_after_reply
        );
        i.outputs = i.max_outputs - 1;
        assert!(
            !i.decide(r#"{"kind":"subject","candidate":1,"continueAfterReply":true}"#)
                .unwrap()
                .continue_after_reply
        );
        assert!(
            i.decide(r#"{"kind":"subject","candidate":1,"continueAfterReply":"yes"}"#)
                .is_err()
        );
    }
    #[test]
    fn optional_focus_is_bounded_descriptive_data_not_actor_selection() {
        let i = input();
        let selection = i.decide(r#"{"kind":"subject","candidate":2,"focus":"Respond to the new question about trust."}"#).unwrap();
        assert_eq!(selection.subject, Some(i.subjects[1]));
        assert!(selection.instruction.contains("question about trust"));
        assert!(
            i.decide(&json!({"kind":"subject","candidate":2,"focus":"x".repeat(513)}).to_string())
                .is_err()
        );
        assert!(
            i.decide(&json!({"kind":"subject","candidate":2,"focus":"bad\ncontrol"}).to_string())
                .is_err()
        );
        assert!(
            i.decide(r#"{"kind":"subject","candidate":99,"focus":"Valid focus"}"#)
                .is_err()
        );
    }

    #[test]
    fn committed_actor_cannot_be_immediate_successor_but_returns_after_another() {
        let mut i = input();
        let a = i.subjects[0];
        let b = i.subjects[1];
        i.history = vec![
            json!({"role":"user","text":"Talk to each other."}),
            json!({"role":"assistant","subject":a,"label":"A","text":"My question?"}),
            json!({"role":"data","text":"Unrelated context"}),
        ];
        i.outputs = 1;
        let messages = i.messages().unwrap();
        let body: Value = serde_json::from_str(messages[1]["content"].as_str().unwrap()).unwrap();
        assert_eq!(
            body["publicContext"]["candidates"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            i.decide(r#"{"kind":"subject","candidate":1}"#)
                .unwrap()
                .subject,
            Some(b)
        );
        assert!(i.decide(r#"{"kind":"subject","candidate":2}"#).is_err());
        i.history
            .push(json!({"role":"assistant","subject":b,"label":"B","text":"My answer."}));
        i.outputs = 2;
        assert_eq!(
            i.decide(r#"{"kind":"subject","candidate":1}"#)
                .unwrap()
                .subject,
            Some(a)
        );
        i.outputs = 0;
        i.history
            .push(json!({"role":"user","text":"Another action."}));
        assert_eq!(
            i.decide(r#"{"kind":"subject","candidate":2}"#)
                .unwrap()
                .subject,
            Some(b)
        );
    }

    #[test]
    fn single_subject_needs_no_model_and_budget_ends_group() {
        let mut i = input();
        i.subjects.truncate(1);
        i.max_outputs = 1;
        let selection = i.fast().unwrap().unwrap();
        assert_eq!(selection.subject, Some(i.subjects[0]));
        assert!(!selection.continue_after_reply);
        i.outputs = 1;
        assert!(i.fast().unwrap().unwrap().finish);
    }
}
