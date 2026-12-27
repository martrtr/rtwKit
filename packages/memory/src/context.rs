//! Selected-observer presentation and bounded, exact context captures.
use crate::{
    affect, cognition,
    model::{self, Graph, Result, Subscription},
    recall::{self, RecallQuery},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(crate) const MAX_CONTEXT_BYTES: usize = 10 * 1024;
fn fits(value: &Value) -> Result<bool> {
    Ok(serde_json::to_vec(value).map_err(|_| "unavailable")?.len() <= MAX_CONTEXT_BYTES)
}
/// Revalidation fingerprints the entire selected projection, not a private
/// duplicate of every record in the generic contribution provenance.
pub(crate) fn fingerprint(value: &Value) -> Result<String> {
    let bytes = serde_json::to_vec(value).map_err(|_| "unavailable")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}
fn description(value: &Value) -> Result<serde_json::Map<String, Value>> {
    if !fits(value)? {
        return Err("context-budget-exhausted");
    }
    let records = value["records"].as_array().ok_or("invalid-stored-data")?;
    let mut descriptive = serde_json::Map::new();
    if !records.is_empty() {
        descriptive.insert(
            "recollections".into(),
            json!(
                records
                    .iter()
                    .map(|row| {
                        // Evidence and storage metadata stay in the fingerprinted full
                        // capture, not the model prompt. Preserve the complete body.
                        let mut record = json!({"kind":row["kind"],"body":row["body"]});
                        let mut sources = Vec::new();
                        let evidence = row["provenance"]["evidence"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .chain(row.get("evidence").filter(|v| v.is_object()));
                        for source in evidence {
                            let attribution = &source["attribution"];
                            let identity = if let Some(label) = attribution["label"].as_str() {
                                json!({"speaker":label,"kind":attribution["kind"]})
                            } else {
                                json!({"role":source["role"]})
                            };
                            if !sources.contains(&identity) {
                                sources.push(identity);
                            }
                        }
                        if !sources.is_empty() {
                            record["sources"] = json!(sources);
                        }
                        record
                    })
                    .collect::<Vec<_>>()
            ),
        );
    }
    if let Some(affect) = value["psychology"].as_object() {
        let axis = |name: &str| {
            affect
                .get(name)
                .and_then(Value::as_i64)
                .ok_or("invalid-stored-data")
        };
        let (valence, activation, dominance, stress) = (
            axis("valence")?,
            axis("activation")?,
            axis("dominance")?,
            axis("stress")?,
        );
        let mood = match (valence, activation) {
            (..=-35, 65..) if dominance >= 30 => "Feeling angry and highly activated.",
            (..=-35, 65..) if dominance <= -30 => "Feeling afraid and highly activated.",
            (..=-35, 65..) => "Experiencing strong unpleasant emotional arousal.",
            (..=-35, ..=30) => "Feeling low and subdued.",
            (..=-35, _) => "Feeling upset.",
            (35.., 65..) => "Feeling enthusiastic and energized.",
            (35.., ..=30) => "Feeling content and relaxed.",
            (35.., _) => "Feeling positive.",
            (_, 65..) => "Highly emotionally activated.",
            (_, ..=30) => "Emotionally quiet.",
            _ => "Emotionally balanced.",
        };
        let tension = match stress {
            85.. => "Under extreme psychological tension.",
            60.. => "Under considerable psychological tension.",
            30.. => "Experiencing some psychological tension.",
            _ => "Little psychological tension.",
        };
        descriptive.insert(
            "psychology".into(),
            json!(format!(
                "{mood} {tension} {}",
                match dominance {
                    35.. => "Feels in control.",
                    ..=-35 => "Feels little control.",
                    _ => "Feels moderate control.",
                }
            )),
        );
    }
    if let Some(cognition) = value["cognition"].get("value").filter(|v| v.is_object()) {
        let mut projected = cognition.clone();
        if let Some(rows) = projected["relationships"].as_array_mut() {
            for relation in rows {
                let mut facts = Vec::new();
                for (key, positive, negative) in [
                    ("affinity", "likes", "dislikes"),
                    ("trust", "trusts", "distrusts"),
                ] {
                    if let Some(v) = relation[key].as_i64() {
                        facts.push(if v >= 35 {
                            positive
                        } else if v <= -35 {
                            negative
                        } else if key == "trust" {
                            "uncertain trust"
                        } else {
                            "mixed feelings"
                        });
                    }
                }
                for (key, description) in [
                    ("attachment", "attached"),
                    ("fear", "afraid"),
                    ("significance", "important"),
                ] {
                    if relation[key].as_i64().is_some_and(|v| v >= 50) {
                        facts.push(description);
                    }
                }
                if let Some(map) = relation.as_object_mut() {
                    for axis in ["affinity", "trust", "attachment", "fear", "significance"] {
                        map.remove(axis);
                    }
                    map.retain(|_, v| !v.as_str().is_some_and(str::is_empty));
                    if !facts.is_empty() {
                        map.insert("attitude".into(), json!(facts.join("; ")));
                    }
                }
            }
        }
        if let Some(fields) = projected.as_object_mut() {
            fields.retain(|_, v| {
                !v.as_str().is_some_and(str::is_empty) && !v.as_array().is_some_and(Vec::is_empty)
            });
            if !fields.is_empty() {
                descriptive.insert("cognition".into(), projected);
            }
        }
    }
    if value["truncated"] == true {
        descriptive.insert("partialRecall".into(), json!(true));
    }
    Ok(descriptive)
}

pub(crate) fn contribution(value: &Value, subjects: &[Uuid], budget: u32) -> Result<Value> {
    let stamp = fingerprint(value)?;
    if let Some(values) = value.as_array() {
        let mut actors = serde_json::Map::new();
        let mut truncated = false;
        for row in values {
            let fields = description(row)?;
            if !fields.is_empty() {
                truncated |= row["truncated"] == true;
                actors.insert(
                    row["observerId"]
                        .as_str()
                        .ok_or("invalid-stored-data")?
                        .into(),
                    Value::Object(fields),
                );
            }
        }
        let mut actors = Value::Object(actors);
        // Retain psychology ahead of recall excerpts when sharing a prompt budget.
        loop {
            let text = format!(
                "Private memory and psychology by actor ID (each is known only to its owner):\n{}",
                actors
            );
            match output(text, subjects, budget, &stamp, truncated) {
                Err("context-budget-exhausted" | "message-too-large") => {
                    let mut reduced = false;
                    for actor in actors.as_object_mut().unwrap().values_mut() {
                        if let Some(records) =
                            actor.get_mut("recollections").and_then(Value::as_array_mut)
                            && !records.is_empty()
                        {
                            records.truncate(records.len() / 2);
                            reduced = true;
                        }
                    }
                    if !reduced {
                        return Err("context-budget-exhausted");
                    }
                    truncated = true;
                }
                other => return other,
            }
        }
    }
    let descriptive = description(value)?;
    let text = if descriptive.is_empty() {
        "No disclosed private memory or psychology for the selected observer.".to_owned()
    } else {
        format!(
            "Selected observer's subjective memory and psychology (not shared knowledge or objective truth):\n{}",
            Value::Object(descriptive)
        )
    };
    output(text, subjects, budget, &stamp, value["truncated"] == true)
}
fn output(
    text: String,
    subjects: &[Uuid],
    budget: u32,
    stamp: &str,
    truncated: bool,
) -> Result<Value> {
    let output = json!({"contributions":[{"id":"subjective-memory","schema":"rintawa.context.facts@1","value":{"text":text,"sourceRefs":subjects},"provenance":{"contextStamp":stamp},"revision":"0"}],"complete":true,"omittedReason":truncated.then_some("memory-selection-truncated")});
    if rintawa_execution_contracts::encode(&output)?.len() > budget as usize {
        return Err("context-budget-exhausted");
    }
    Ok(output)
}
pub(crate) fn context_value(
    observer: Uuid,
    conversation: Uuid,
    id: Option<Uuid>,
    sub: Option<&Subscription>,
    records: &[Value],
    truncated: bool,
    omitted: usize,
) -> Value {
    json!({"observerId":observer,"conversationId":conversation,"subscriptionId":id,"subscriptionRevision":sub.map(|s|&s.revision),"checkpoint":sub.and_then(|s|s.last_entry_id),"records":records,"truncated":truncated,"omitted":omitted})
}
pub(crate) fn context_records(
    g: &impl Graph,
    observer: Uuid,
    conversation: Uuid,
    id: Uuid,
    sub: &Subscription,
    query: &RecallQuery,
) -> Result<Value> {
    if sub.observer_id != observer
        || sub.conversation_id != conversation
        || !sub.enabled
        || !model::narration_enabled(g, id)?
    {
        return Ok(context_value(
            observer,
            conversation,
            None,
            None,
            &[],
            false,
            0,
        ));
    }
    if model::subscription(g, id)? != *sub {
        return Err("revision-conflict");
    }
    let psychology = affect::state(g,id)?.filter(|s|s.enabled).map(|s|json!({"model":s.model,"revision":s.revision,"valence":s.valence,"activation":s.activation,"dominance":s.dominance,"stress":s.stress}));
    let mut cognitive = cognition::disclosed(g, id, observer, conversation)?;
    if let Some(s) = &mut cognitive {
        // Keep only the highest relevance/significance links in the narrator
        // context; the graph and owner state remain complete.
        s.value.relationships.sort_by_key(|r| {
            std::cmp::Reverse((
                query.score(&format!(
                    "{} {} {}",
                    r.perception, r.stance, r.unresolved_tension
                )),
                r.significance.unwrap_or(0),
                r.target_id,
            ))
        });
        s.value.relationships.truncate(4);
        // Keep the cognitive projection below its existing budget.
        while serde_json::to_vec(&s.value)
            .map_err(|_| "invalid-stored-data")?
            .len()
            > 8192
            && !s.value.relationships.is_empty()
        {
            s.value.relationships.pop();
        }
    }
    let context = |records: &[Value], truncated, omitted| {
        let mut value = context_value(
            observer,
            conversation,
            Some(id),
            Some(sub),
            records,
            truncated,
            omitted,
        );
        value["psychology"] = json!(psychology);
        value["cognition"] = json!(cognitive);
        value
    };
    if !fits(&context(&[], true, 0))? {
        return Err("context-budget-exhausted");
    }
    let (mut records, mut truncated, mut omitted) =
        recall::select(g, id, sub, query, |records, truncated, omitted| {
            fits(&context(records, truncated, omitted))
        })?;
    if model::subscription(g, id)? != *sub {
        return Err("revision-conflict");
    }
    loop {
        let value = context(&records, truncated, omitted);
        if fits(&value)? {
            return Ok(value);
        }
        // Account for final omission-count/envelope bytes as well.
        if records.pop().is_none() {
            return Err("context-budget-exhausted");
        }
        truncated = true;
        omitted += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cycles;
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct Store(BTreeMap<(Uuid, String), Value>);
    impl Store {
        fn set(&mut self, id: Uuid, key: &str, value: impl serde::Serialize) {
            self.0.insert((id, key.into()), json!(value));
        }
    }
    impl Graph for Store {
        fn item(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self
                .0
                .keys()
                .any(|(item, _)| *item == id)
                .then(|| json!({"kind":"object"})))
        }
        fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
            Ok(self.0.get(&(id, key.into())).cloned())
        }
        fn page(&self, key: &str, after: Option<Uuid>) -> Result<Vec<Uuid>> {
            Ok(self
                .0
                .keys()
                .filter(|(id, k)| k == key && after.is_none_or(|a| *id > a))
                .map(|(id, _)| *id)
                .take(model::PAGE as usize)
                .collect())
        }
    }
    #[test]
    fn recall_combines_character_sources_and_excludes_other_characters() {
        use model::{Evidence, Kind, Record, Role, Status};
        let uid = Uuid::from_u128;
        let observer = uid(2);
        let conversation = uid(3);
        let source = uid(1);
        let mut g = Store::default();
        let current = Subscription::new(observer, conversation);
        g.set(source, model::SUBSCRIPTION, &current);
        g.set(source, model::NARRATION, json!({"enabled":true}));
        let mut other_source = Subscription::new(observer, uid(5));
        other_source.last_entry_id = Some(uid(30));
        g.set(uid(4), model::SUBSCRIPTION, &other_source);
        let mut foreign = Subscription::new(uid(9), uid(5));
        foreign.last_entry_id = Some(uid(30));
        g.set(uid(8), model::SUBSCRIPTION, &foreign);
        for (rid, owner, sid, body, status, entry) in [
            (
                100,
                observer,
                None,
                "Copper ring authored",
                Status::Active,
                None,
            ),
            (
                101,
                observer,
                Some(uid(4)),
                "Copper ring from another conversation",
                Status::Active,
                Some(uid(20)),
            ),
            (
                102,
                uid(9),
                Some(uid(8)),
                "Copper ring private foreign memory",
                Status::Active,
                Some(uid(20)),
            ),
            (
                103,
                observer,
                None,
                "Copper ring suppressed",
                Status::Suppressed,
                None,
            ),
            (
                104,
                observer,
                Some(uid(4)),
                "Copper ring beyond source checkpoint",
                Status::Active,
                Some(uid(31)),
            ),
        ] {
            g.set(
                uid(rid),
                model::RECORD,
                Record {
                    revision: "1".into(),
                    observer_id: owner,
                    subscription_id: sid,
                    kind: if sid.is_some() {
                        Kind::TranscriptObservation
                    } else {
                        Kind::Authored
                    },
                    body: body.into(),
                    status,
                    evidence: entry.map(|entry_id| Evidence {
                        entry_id,
                        message_id: uid(300),
                        message_revision: "0".into(),
                        role: Role::User,
                        attribution: None,
                    }),
                },
            );
        }
        let query = RecallQuery::from_projection(
            &json!([{"role":"user","text":"Where is the copper ring?"}]),
        )
        .unwrap();
        let result = context_records(&g, observer, conversation, source, &current, &query).unwrap();
        let ids = result["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["id"].as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        assert!(ids.contains(&uid(100).to_string()));
        assert!(ids.contains(&uid(101).to_string()));
        assert_eq!(ids.len(), 2);
    }

    #[test]
    fn prompt_projection_keeps_semantics_but_not_storage_metadata() {
        let observer = Uuid::from_u128(1);
        let conversation = Uuid::from_u128(2);
        let record_id = Uuid::from_u128(3);
        let target = Uuid::from_u128(4);
        let mut value = context_value(
            observer,
            conversation,
            None,
            None,
            &[
                json!({"id":record_id,"revision":"12","subscriptionId":Uuid::from_u128(5),"kind":"manual","body":"The key is in the blue cup.","evidence":null}),
            ],
            true,
            2,
        );
        value["cognition"] = json!({"enabled":true,"revision":"7","value":{"activeGoal":"Find the key","relationships":[{"targetId":target,"perception":"Trusted friend"}]}});
        let rendered = contribution(&value, &[observer], 24576).unwrap();
        let text = rendered["contributions"][0]["value"]["text"]
            .as_str()
            .unwrap();
        for id in [observer, conversation, record_id, Uuid::from_u128(5)] {
            assert!(!text.contains(&id.to_string()));
        }
        for fact in [
            "blue cup",
            "Find the key",
            "Trusted friend",
            "partialRecall",
        ] {
            assert!(text.contains(fact));
        }
        assert!(text.contains(&target.to_string()));
        assert_eq!(
            rendered["contributions"][0]["provenance"]["contextStamp"],
            fingerprint(&value).unwrap()
        );
        let empty = context_value(observer, conversation, None, None, &[], false, 0);
        let rendered = contribution(&empty, &[observer], 24576).unwrap();
        assert_eq!(
            rendered["contributions"][0]["value"]["text"],
            "No disclosed private memory or psychology for the selected observer."
        );
    }

    #[test]
    fn narrative_projection_omits_empty_fields_and_compacts_source_identity() {
        let observer = Uuid::from_u128(1);
        let source = Uuid::from_u128(2);
        let mut value = context_value(
            observer,
            source,
            None,
            None,
            &[
                json!({"kind":"extracted","body":"A promise","provenance":{"evidence":[{"role":"user","attribution":{"kind":"player","label":"Morgan","subject":source}}]}}),
            ],
            false,
            0,
        );
        value["cognition"] = json!({"value":{"activeGoal":"Keep the promise","focus":"","beliefs":[],"relationships":[]}});
        let rendered = contribution(&value, &[observer], 24576).unwrap();
        let text = rendered["contributions"][0]["value"]["text"]
            .as_str()
            .unwrap();
        let facts: Value = serde_json::from_str(text.split_once('\n').unwrap().1).unwrap();
        assert_eq!(facts["cognition"], json!({"activeGoal":"Keep the promise"}));
        assert_eq!(
            facts["recollections"][0]["sources"],
            json!([{"speaker":"Morgan","kind":"player"}])
        );
        assert!(!text.contains(&source.to_string()));
    }

    #[test]
    fn affect_projection_uses_descriptions_without_inventing_specific_emotion() {
        let observer = Uuid::from_u128(1);
        let mut value = context_value(observer, Uuid::from_u128(2), None, None, &[], false, 0);
        value["psychology"] =
            json!({"valence":-72,"activation":85,"dominance":0,"stress":90,"revision":"7"});
        let rendered = contribution(&value, &[observer], 24576).unwrap();
        let text = rendered["contributions"][0]["value"]["text"]
            .as_str()
            .unwrap();
        assert!(text.contains("strong unpleasant emotional arousal"));
        assert!(text.contains("extreme psychological tension"));
        assert!(!text.contains("-72"));
        assert!(!text.contains("anger"));
        assert!(!text.contains("fear"));
    }

    #[test]
    fn maximal_cognition_and_long_inference_notes_fit_selected_context() {
        let (id, observer, conversation) =
            (Uuid::from_u128(1), Uuid::from_u128(2), Uuid::from_u128(3));
        let sub = Subscription::new(observer, conversation);
        let mut g = Store::default();
        g.set(id, model::SUBSCRIPTION, &sub);
        g.set(id, model::NARRATION, json!({"enabled":true}));
        let mut cycle = cycles::new_state(
            cycles::Settings {
                interpretation: "Private interpretation note. ".repeat(136),
                ..cycles::Settings::default()
            },
            true,
        );
        // Maximum valid interpretation byte length.
        cycle.settings.interpretation.extend(std::iter::repeat_n(
            'x',
            4096 - cycle.settings.interpretation.len(),
        ));
        cycle.stress = 42;
        g.set(observer, cycles::STATE, &cycle);
        let mut state = cognition::State {
            revision: "1".into(),
            enabled: true,
            value: cognition::Cognition {
                beliefs: vec!["\\".repeat(512); 7],
                ..Default::default()
            },
        };
        // Approach the 8192-byte JSON cap with worst-case escaped text while
        // preserving per-field limits. It would be expensive to duplicate this
        // projection in both narrative text and provenance.
        while state.value.active_goal.len() < 512 {
            state.value.active_goal.push('\\');
            if serde_json::to_vec(&state.value).unwrap().len() > 8192 {
                state.value.active_goal.pop();
                break;
            }
        }
        assert!(serde_json::to_vec(&state.value).unwrap().len() >= 8190);
        g.set(observer, cognition::STATE, &state);
        let value = context_records(
            &g,
            observer,
            conversation,
            id,
            &sub,
            &RecallQuery::default(),
        )
        .unwrap();
        let other = context_records(
            &g,
            Uuid::from_u128(99),
            conversation,
            id,
            &sub,
            &RecallQuery::default(),
        )
        .unwrap();
        assert!(
            other["cognition"].is_null()
                && other["psychology"].is_null()
                && other["records"] == json!([])
        );
        assert_eq!(value["records"], json!([]));
        assert_eq!(value["cognition"], json!(state));
        assert_eq!(
            value["psychology"],
            json!({"model":cycles::MODEL,"revision":"1","valence":0,"activation":0,"dominance":0,"stress":42})
        );
        assert!(fits(&value).unwrap());
        let contribution = contribution(&value, &[observer], 24576).unwrap();
        let stamp = fingerprint(&value).unwrap();
        assert_eq!(
            contribution["contributions"][0]["provenance"],
            json!({"contextStamp":stamp})
        );
        assert!(
            !contribution
                .to_string()
                .contains("Private interpretation note")
        );
        cycle.stress = 43;
        cycle.revision = "2".into();
        g.set(observer, cycles::STATE, &cycle);
        let changed = context_records(
            &g,
            observer,
            conversation,
            id,
            &sub,
            &RecallQuery::default(),
        )
        .unwrap();
        assert_ne!(fingerprint(&changed).unwrap(), stamp);
        state.value.beliefs[0] = "Changed belief".into();
        state.revision = "2".into();
        g.set(observer, cognition::STATE, &state);
        let changed_cognition = context_records(
            &g,
            observer,
            conversation,
            id,
            &sub,
            &RecallQuery::default(),
        )
        .unwrap();
        assert_ne!(
            fingerprint(&changed).unwrap(),
            fingerprint(&changed_cognition).unwrap()
        );
    }

    #[test]
    fn relevant_middle_memory_is_selected_without_duplicate_or_foreign_evidence() {
        use crate::{
            extraction,
            model::{Evidence, Kind, Record, Role, Status},
        };
        let uid = Uuid::from_u128;
        let (id, observer, conversation) = (uid(1), uid(2), uid(3));
        let mut sub = Subscription::new(observer, conversation);
        sub.last_entry_id = Some(uid(900));
        let mut g = Store::default();
        g.set(id, model::SUBSCRIPTION, &sub);
        g.set(id, model::NARRATION, json!({"enabled":true}));
        let evidence = |entry| Evidence {
            entry_id: uid(entry),
            message_id: uid(entry + 10_000),
            message_revision: "0".into(),
            role: Role::User,
            attribution: None,
        };
        let fact = "You told me the copper key is inside the blue cup.";
        for i in 0..100u128 {
            let body = if i == 70 {
                fact.into()
            } else {
                format!("A library shelf was inspected, number {i}.")
            };
            g.set(
                uid(1000 + i),
                extraction::RECORD,
                extraction::Recollection {
                    observer_id: observer,
                    revision: "1".into(),
                    subscription_id: id,
                    body,
                    status: Status::Active,
                    author_edited: false,
                    provenance: extraction::Provenance {
                        processor: "extract-v2".into(),
                        evidence: vec![evidence(200 + i)],
                    },
                },
            );
        }
        g.set(
            id,
            extraction::STATE,
            extraction::State {
                settings: extraction::Settings::default(),
                recent_ids: (1092..1100).map(uid).collect(),
            },
        );
        for i in 0..100u128 {
            let body = if i == 80 {
                "The silver ring is in the green box.".into()
            } else {
                format!("Unrelated literal observation {i}.")
            };
            g.set(
                uid(2000 + i),
                model::RECORD,
                Record {
                    observer_id: observer,
                    revision: "1".into(),
                    subscription_id: Some(id),
                    kind: Kind::TranscriptObservation,
                    body,
                    status: Status::Active,
                    evidence: Some(evidence(400 + i)),
                },
            );
        }
        // The exact literal source is already carried by the extracted record.
        g.set(
            uid(3000),
            model::RECORD,
            Record {
                observer_id: observer,
                revision: "1".into(),
                subscription_id: Some(id),
                kind: Kind::TranscriptObservation,
                body: "The copper key is inside the blue cup.".into(),
                status: Status::Active,
                evidence: Some(evidence(270)),
            },
        );
        let question = "Where did I leave the copper key?";
        g.set(
            uid(3001),
            model::RECORD,
            Record {
                observer_id: observer,
                revision: "1".into(),
                subscription_id: Some(id),
                kind: Kind::TranscriptObservation,
                body: question.into(),
                status: Status::Active,
                evidence: Some(evidence(899)),
            },
        );
        for (rid, subscription_id, status, entry) in [
            (4000, uid(99), Status::Active, 500),
            (4001, id, Status::Suppressed, 501),
            (4002, id, Status::Active, 901),
        ] {
            g.set(
                uid(rid),
                extraction::RECORD,
                extraction::Recollection {
                    observer_id: observer,
                    revision: "1".into(),
                    subscription_id,
                    status,
                    body: "Foreign or unavailable copper key secret.".into(),
                    author_edited: false,
                    provenance: extraction::Provenance {
                        processor: "extract-v2".into(),
                        evidence: vec![evidence(entry)],
                    },
                },
            );
        }
        let query = RecallQuery::from_projection(&json!([{"role":"assistant","text":"A library shelf was inspected repeatedly, number 99."},{"role":"user","text":question}])).unwrap();
        let first = context_records(&g, observer, conversation, id, &sub, &query).unwrap();
        let rows = first["records"].as_array().unwrap();
        assert_eq!(rows[0]["id"], json!(uid(1070)));
        assert_eq!(rows[0]["body"], fact);
        assert!(rows.len() <= 3); // relevant fact + bounded semantic fallback
        for banned in [uid(3000), uid(3001), uid(4000), uid(4001), uid(4002)] {
            assert!(!rows.iter().any(|row| row["id"] == json!(banned)));
        }
        let second = context_records(&g, observer, conversation, id, &sub, &query).unwrap();
        assert_eq!(fingerprint(&first).unwrap(), fingerprint(&second).unwrap());
        let ring = RecallQuery::from_projection(
            &json!([{"role":"user","text":"Where is the silver ring?"}]),
        )
        .unwrap();
        let ring = context_records(&g, observer, conversation, id, &sub, &ring).unwrap();
        assert_eq!(ring["records"][0]["id"], json!(uid(2080)));
        // With extraction enabled this unauthenticated quote must not re-enter
        // a character's prompt through a literal keyword match.
        let mut subjective = Store(g.0.clone());
        let mut state = extraction::state(&subjective, id).unwrap();
        state.settings.enabled = true;
        subjective.set(id, extraction::STATE, state);
        let query_ring = RecallQuery::from_projection(
            &json!([{"role":"user","text":"Where is the silver ring?"}]),
        )
        .unwrap();
        let filtered =
            context_records(&subjective, observer, conversation, id, &sub, &query_ring).unwrap();
        assert!(!filtered.to_string().contains("green box"));
        let mut old = extraction::record(&g, uid(1070)).unwrap();
        let stale_value = json!(old);
        old.status = Status::Suppressed;
        old.revision = "2".into();
        g.set(uid(1070), extraction::RECORD, old);
        // Simulate the property value changing after the ranking page was read.
        // The full selected-record read must still reject the suppressed record.
        struct StalePage<'a> {
            store: &'a Store,
            id: Uuid,
            value: Value,
        }
        impl Graph for StalePage<'_> {
            fn item(&self, id: Uuid) -> Result<Option<Value>> {
                self.store.item(id)
            }
            fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
                self.store.property(id, key)
            }
            fn page(&self, key: &str, after: Option<Uuid>) -> Result<Vec<Uuid>> {
                self.store.page(key, after)
            }
            fn page_values(
                &self,
                key: &str,
                after: Option<Uuid>,
                limit: u32,
            ) -> Result<(Vec<(Uuid, Value)>, bool)> {
                let (mut rows, complete) = self.store.page_values(key, after, limit)?;
                if key == extraction::RECORD {
                    for (id, value) in &mut rows {
                        if *id == self.id {
                            *value = self.value.clone();
                        }
                    }
                }
                Ok((rows, complete))
            }
        }
        let stale = StalePage {
            store: &g,
            id: uid(1070),
            value: stale_value,
        };
        let changed = context_records(&stale, observer, conversation, id, &sub, &query).unwrap();
        assert!(
            !changed["records"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["id"] == json!(uid(1070)))
        );
        assert_eq!(changed["truncated"], true);
        assert_ne!(fingerprint(&first).unwrap(), fingerprint(&changed).unwrap());
        // A bounded scan must not silently claim an exhaustive corpus, and
        // the maintained recent tail still supplies a fact past the scan cap.
        for i in 100..600u128 {
            g.set(
                uid(1000 + i),
                extraction::RECORD,
                extraction::Recollection {
                    observer_id: observer,
                    revision: "1".into(),
                    subscription_id: id,
                    body: if i == 599 {
                        "The obsidian compass is on the desk.".into()
                    } else {
                        format!("Another unrelated library event {i}.")
                    },
                    status: Status::Active,
                    author_edited: false,
                    provenance: extraction::Provenance {
                        processor: "extract-v2".into(),
                        evidence: vec![evidence(200 + i)],
                    },
                },
            );
        }
        g.set(
            id,
            extraction::STATE,
            extraction::State {
                settings: extraction::Settings::default(),
                recent_ids: (1592..1600).map(uid).collect(),
            },
        );
        let compass = RecallQuery::from_projection(
            &json!([{"role":"user","text":"Where is the obsidian compass?"}]),
        )
        .unwrap();
        let bounded = context_records(&g, observer, conversation, id, &sub, &compass).unwrap();
        assert_eq!(bounded["truncated"], true);
        assert_eq!(bounded["records"][0]["id"], json!(uid(1599)));
    }
}

#[test]
fn cast_keeps_each_actors_private_context_under_its_own_id() {
    let actors = [Uuid::from_u128(3), Uuid::from_u128(4)];
    let values = actors
        .iter()
        .zip(["Find the key", "Hide the key"])
        .map(|(id, goal)| {
            let mut v = context_value(*id, Uuid::from_u128(1), None, None, &[], false, 0);
            v["cognition"] = json!({"enabled":true,"revision":"1","value":{"activeGoal":goal}});
            v
        })
        .collect::<Vec<_>>();
    let c = contribution(&json!(values), &actors, 24576).unwrap();
    let text = c["contributions"][0]["value"]["text"].as_str().unwrap();
    let data: Value = serde_json::from_str(text.split_once('\n').unwrap().1).unwrap();
    for (actor, v) in actors.iter().zip(values) {
        assert_eq!(
            data[actor.to_string()],
            Value::Object(description(&v).unwrap())
        );
    }
}
