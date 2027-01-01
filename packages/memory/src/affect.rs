//! Explicit authored affect. No reads, wall clock, inference or text classification.
use crate::model::{self, Graph, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
pub const STATE: &str = "rintawa.memory.affect@4";
pub const APPRAISAL: &str = "rintawa.memory.appraisal@2";
pub const COMMAND: &str = "rintawa.memory.affect-author@2";
pub const MODEL: &str = "affect-pad-v1";
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Axes {
    pub valence: i32,
    pub activation: i32,
    pub dominance: i32,
    pub stress: i32,
}
impl Axes {
    pub fn valid(&self) -> bool {
        (-100..=100).contains(&self.valence)
            && (0..=100).contains(&self.activation)
            && (-100..=100).contains(&self.dominance)
            && (0..=100).contains(&self.stress)
    }
    pub fn recovery_valid(&self) -> bool {
        [self.valence, self.activation, self.dominance, self.stress]
            .iter()
            .all(|v| (1..=86400).contains(v))
    }
    pub fn recovery_default() -> Self {
        Self {
            valence: 600,
            activation: 600,
            dominance: 600,
            stress: 600,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sample {
    pub elapsed_seconds: String,
    pub axes: Axes,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct State {
    pub revision: String,
    pub model: String,
    pub enabled: bool,
    pub automatic_enabled: bool,
    pub settings: crate::cycles::Settings,
    pub cycles: String,
    pub history: Vec<Sample>,
    pub valence: i32,
    pub activation: i32,
    pub dominance: i32,
    pub stress: i32,
    pub elapsed_seconds: String,
    pub applied_count: String,
    pub last_record_id: Option<Uuid>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Deltas {
    pub valence: i32,
    pub activation: i32,
    pub dominance: i32,
    pub stress: i32,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Appraisal {
    pub model: String,
    pub record_revision: String,
    pub elapsed_seconds: u32,
    pub deltas: Deltas,
    pub resulting_state_revision: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Command {
    SetEnabled {
        character_id: Uuid,
        expected_state_revision: Option<String>,
        enabled: bool,
    },
    Appraise {
        character_id: Uuid,
        record_id: Uuid,
        expected_state_revision: String,
        expected_record_revision: String,
        elapsed_seconds: u32,
        deltas: Deltas,
    },
    AdvanceTime {
        character_id: Uuid,
        expected_state_revision: String,
        elapsed_seconds: u32,
    },
}
fn count(v: &str) -> Option<u64> {
    v.parse::<u64>().ok().filter(|n| n.to_string() == v)
}
impl Deltas {
    pub fn valid(&self) -> bool {
        [self.valence, self.activation, self.dominance, self.stress]
            .into_iter()
            .all(|n| (-20..=20).contains(&n))
    }
}
impl State {
    pub(crate) fn new(enabled: bool) -> Self {
        Self {
            revision: "1".into(),
            model: MODEL.into(),
            enabled,
            automatic_enabled: false,
            settings: Default::default(),
            cycles: "0".into(),
            history: vec![],
            valence: 0,
            activation: 0,
            dominance: 0,
            stress: 0,
            elapsed_seconds: "0".into(),
            applied_count: "0".into(),
            last_record_id: None,
        }
    }
    pub(crate) fn valid(&self) -> bool {
        self.model == MODEL
            && model::revision(&self.revision).is_some()
            && (-100..=100).contains(&self.valence)
            && (-100..=100).contains(&self.dominance)
            && self.settings.valid()
            && count(&self.cycles).is_some()
            && self.history.len() <= 32
            && self.history.iter().all(|h| {
                h.axes.valid()
                    && count(&h.elapsed_seconds)
                        .is_some_and(|n| count(&self.elapsed_seconds).is_some_and(|t| n <= t))
            })
            && (!self.automatic_enabled || self.enabled)
            && (0..=100).contains(&self.activation)
            && (0..=100).contains(&self.stress)
            && count(&self.elapsed_seconds).is_some()
            && count(&self.applied_count).is_some()
    }
    fn advance(&mut self, seconds: u32) -> Result<()> {
        if seconds > 86400 {
            return Err("invalid-elapsed-time");
        }
        let old = count(&self.elapsed_seconds).ok_or("invalid-stored-data")?;
        let next = old.checked_add(seconds as u64).ok_or("counter-exhausted")?;
        fn recover(value: i32, baseline: i32, interval: i32, old: u64, next: u64) -> i32 {
            let ticks = (next / interval as u64 - old / interval as u64) as i32;
            let distance = value - baseline;
            baseline + distance.signum() * (distance.abs() - ticks).max(0)
        }
        let b = &self.settings.baseline;
        let r = &self.settings.recovery_seconds;
        self.valence = recover(self.valence, b.valence, r.valence, old, next);
        self.activation = recover(self.activation, b.activation, r.activation, old, next);
        self.dominance = recover(self.dominance, b.dominance, r.dominance, old, next);
        self.stress = recover(self.stress, b.stress, r.stress, old, next);
        self.elapsed_seconds = next.to_string();
        Ok(())
    }
    pub fn axes(&self) -> Axes {
        Axes {
            valence: self.valence,
            activation: self.activation,
            dominance: self.dominance,
            stress: self.stress,
        }
    }
    pub(crate) fn sample(&mut self) {
        let sample = Sample {
            elapsed_seconds: self.elapsed_seconds.clone(),
            axes: self.axes(),
        };
        if self.history.last() == Some(&sample) {
            return;
        }
        if self.history.len() == 32 {
            self.history.remove(0);
        }
        self.history.push(sample);
    }
    pub(crate) fn analysis_projection(&self) -> Value {
        json!({"current":self.axes(),"baseline":self.settings.baseline,"interpretation":self.settings.interpretation,"temperament":self.settings.temperament,"values":self.settings.values,"traits":self.settings.traits})
    }
    pub(crate) fn apply_deltas(&mut self, deltas: &Deltas) -> Result<()> {
        if !deltas.valid() {
            return Err("invalid-appraisal");
        }
        let scale = |d: i32| (d * self.settings.reactivity_percent + d.signum() * 50) / 100;
        self.valence = (self.valence + scale(deltas.valence)).clamp(-100, 100);
        self.activation = (self.activation + scale(deltas.activation)).clamp(0, 100);
        self.dominance = (self.dominance + scale(deltas.dominance)).clamp(-100, 100);
        self.stress = (self.stress + scale(deltas.stress)).clamp(0, 100);
        Ok(())
    }
}
pub fn state(g: &impl Graph, subscription: Uuid) -> Result<Option<State>> {
    character_state(g, model::subscription(g, subscription)?.observer_id)
}
pub fn character_state(g: &impl Graph, character_id: Uuid) -> Result<Option<State>> {
    let Some(v) = g.property(character_id, STATE)? else {
        return Ok(None);
    };
    let s: State = model::decode(v, "invalid-stored-data")?;
    if !s.valid() {
        return Err("invalid-stored-data");
    }
    Ok(Some(s))
}
pub fn appraisal(g: &impl Graph, record: Uuid) -> Result<Option<Appraisal>> {
    model::record(g, record)?;
    let Some(v) = g.property(record, APPRAISAL)? else {
        return Ok(None);
    };
    let a: Appraisal = model::decode(v, "invalid-stored-data")?;
    if a.model != MODEL
        || model::revision(&a.record_revision).is_none()
        || model::revision(&a.resulting_state_revision).is_none()
        || !a.deltas.valid()
        || a.elapsed_seconds > 86400
    {
        return Err("invalid-stored-data");
    }
    Ok(Some(a))
}
pub fn inspect(g: &impl Graph, character_id: Uuid) -> Result<Value> {
    Ok(json!({"characterId":character_id,"state":character_state(g,character_id)?}))
}
fn set(id: Uuid, key: &str, data: impl Serialize) -> Value {
    model::set(id, key, data)
}
pub(crate) fn active(g: &impl Graph, id: Uuid, expected: &str) -> Result<State> {
    let mut s = character_state(g, id)?.ok_or("affect-disabled")?;
    if !s.enabled {
        return Err("affect-disabled");
    }
    s.revision = model::next(&s.revision, expected)?;
    Ok(s)
}
pub fn changes(g: &impl Graph, c: Command) -> Result<Value> {
    let tx = match c {
        Command::SetEnabled {
            character_id,
            expected_state_revision,
            enabled,
        } => {
            if g.item(character_id)?.is_none_or(|v| v["kind"] != "object") {
                return Err("invalid-observer");
            }
            let mut s = match (character_state(g, character_id)?, expected_state_revision) {
                (None, None) => State::new(enabled),
                (Some(mut s), Some(rev)) => {
                    s.revision = model::next(&s.revision, &rev)?;
                    s.enabled = enabled;
                    s
                }
                _ => return Err("revision-conflict"),
            };
            s.enabled = enabled;
            if !enabled {
                s.automatic_enabled = false;
            }
            vec![set(character_id, STATE, s)]
        }
        Command::AdvanceTime {
            character_id,
            expected_state_revision,
            elapsed_seconds,
        } => {
            let mut s = active(g, character_id, &expected_state_revision)?;
            s.advance(elapsed_seconds)?;
            s.sample();
            vec![set(character_id, STATE, s)]
        }
        Command::Appraise {
            character_id,
            record_id,
            expected_state_revision,
            expected_record_revision,
            elapsed_seconds,
            deltas,
        } => {
            if !deltas.valid() {
                return Err("invalid-appraisal");
            }
            let r = model::record(g, record_id)?;
            if r.observer_id != character_id {
                return Err("invalid-context");
            }
            if r.revision != expected_record_revision {
                return Err("revision-conflict");
            }
            if r.status != model::Status::Active {
                return Err("record-suppressed");
            }
            if appraisal(g, record_id)?.is_some() {
                return Err("already-appraised");
            }
            appraise(
                active(g, character_id, &expected_state_revision)?,
                character_id,
                record_id,
                r.revision,
                elapsed_seconds,
                deltas,
            )?
        }
    };
    Ok(json!({"changes":tx}))
}
pub(crate) fn appraise(
    mut s: State,
    character_id: Uuid,
    record_id: Uuid,
    record_revision: String,
    elapsed_seconds: u32,
    deltas: Deltas,
) -> Result<Vec<Value>> {
    s.advance(elapsed_seconds)?;
    s.apply_deltas(&deltas)?;
    s.sample();
    s.applied_count = count(&s.applied_count)
        .unwrap()
        .checked_add(1)
        .ok_or("counter-exhausted")?
        .to_string();
    s.last_record_id = Some(record_id);
    let a = Appraisal {
        model: MODEL.into(),
        record_revision,
        elapsed_seconds,
        deltas,
        resulting_state_revision: s.revision.clone(),
    };
    Ok(vec![
        set(record_id, APPRAISAL, a),
        set(character_id, STATE, s),
    ])
}
fn obj(props: Value) -> Value {
    let required: Vec<_> = props.as_object().unwrap().keys().cloned().collect();
    json!({"type":"object","properties":props,"required":required,"additionalProperties":false})
}
fn id() -> Value {
    json!({"type":"string","pattern":"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"})
}
fn rev() -> Value {
    json!({"type":"string","pattern":"^[1-9][0-9]{0,19}$"})
}
fn count_schema() -> Value {
    json!({"type":"string","pattern":"^(0|[1-9][0-9]{0,19})$"})
}
fn seconds() -> Value {
    json!({"type":"integer","minimum":0,"maximum":86400})
}
fn axis(min: i32, max: i32) -> Value {
    json!({"type":"integer","minimum":min,"maximum":max})
}
pub(crate) fn delta_schema() -> Value {
    obj(
        json!({"valence":axis(-20,20),"activation":axis(-20,20),"dominance":axis(-20,20),"stress":axis(-20,20)}),
    )
}
pub fn axes_schema(recovery: bool) -> Value {
    if recovery {
        obj(
            json!({"valence":axis(1,86400),"activation":axis(1,86400),"dominance":axis(1,86400),"stress":axis(1,86400)}),
        )
    } else {
        obj(
            json!({"valence":axis(-100,100),"activation":axis(0,100),"dominance":axis(-100,100),"stress":axis(0,100)}),
        )
    }
}
pub fn state_schema() -> Value {
    obj(
        json!({"revision":rev(),"model":{"const":MODEL},"enabled":{"type":"boolean"},"valence":axis(-100,100),"activation":axis(0,100),"dominance":axis(-100,100),"automaticEnabled":{"type":"boolean"},"settings":crate::cycles::settings_schema(),"cycles":count_schema(),"history":{"type":"array","maxItems":32,"items":obj(json!({"elapsedSeconds":count_schema(),"axes":axes_schema(false)}))},"stress":axis(0,100),"elapsedSeconds":count_schema(),"appliedCount":count_schema(),"lastRecordId":{"oneOf":[id(),{"type":"null"}]}}),
    )
}
pub fn appraisal_schema() -> Value {
    obj(
        json!({"model":{"const":MODEL},"recordRevision":rev(),"elapsedSeconds":seconds(),"deltas":delta_schema(),"resultingStateRevision":rev()}),
    )
}
pub fn command_schema() -> Value {
    json!({"oneOf":[obj(json!({"method":{"const":"set-enabled"},"characterId":id(),"expectedStateRevision":{"oneOf":[rev(),{"type":"null"}]},"enabled":{"type":"boolean"}})),obj(json!({"method":{"const":"advance-time"},"characterId":id(),"expectedStateRevision":rev(),"elapsedSeconds":seconds()})),obj(json!({"method":{"const":"appraise"},"characterId":id(),"recordId":id(),"expectedStateRevision":rev(),"expectedRecordRevision":rev(),"elapsedSeconds":seconds(),"deltas":delta_schema()}))]})
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Store(BTreeMap<(Uuid, String), Value>);
    impl Graph for Store {
        fn item(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self
                .0
                .keys()
                .any(|(i, _)| *i == id)
                .then(|| json!({"kind":"object"})))
        }
        fn property(&self, id: Uuid, k: &str) -> Result<Option<Value>> {
            Ok(self.0.get(&(id, k.into())).cloned())
        }
        fn page(&self, _: &str, _: Option<Uuid>) -> Result<Vec<Uuid>> {
            Ok(vec![])
        }
    }
    fn idn(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }
    fn event() -> crate::observation::Observation {
        crate::observation::Observation {
            character_id: idn(2),
            record_id: idn(5),
            elapsed_seconds: 12,
            expected_affect: None,
            expected_cognition: None,
            reaction: crate::observation::Reaction {
                body: "I found the missing key.".into(),
                deltas: Deltas {
                    valence: 8,
                    activation: 4,
                    dominance: 2,
                    stress: -3,
                },
                focus: Some("key".into()),
                tension: None,
            },
        }
    }
    #[test]
    fn observation_needs_only_a_character_and_cannot_replay() {
        let mut g = Store::default();
        g.0.insert((idn(2), "profile".into()), json!({}));
        let tx = crate::observation::changes(&g, event()).unwrap();
        for change in tx["changes"].as_array().unwrap().iter().skip(1) {
            let key = &change["key"];
            g.0.insert(
                (
                    serde_json::from_value(change["item"].clone()).unwrap(),
                    format!("{}@{}", key["id"].as_str().unwrap(), key["version"]),
                ),
                change["data"].clone(),
            );
        }
        let memory = model::record(&g, idn(5)).unwrap();
        assert_eq!(memory.subscription_id, None);
        assert_eq!(memory.body, "I found the missing key.");
        assert_eq!(appraisal(&g, idn(5)).unwrap().unwrap().record_revision, "1");
        let state = character_state(&g, idn(2)).unwrap().unwrap();
        assert_eq!(
            (state.valence, state.stress, state.elapsed_seconds.as_str()),
            (8, 0, "12")
        );
        assert_eq!(
            crate::cognition::character_state(&g, idn(2))
                .unwrap()
                .unwrap()
                .value
                .focus,
            "key"
        );
        assert_eq!(crate::observation::changes(&g, event()), Err("item-exists"));
        let mut next = event();
        next.record_id = idn(6);
        assert_eq!(
            crate::observation::changes(&g, next.clone()),
            Err("revision-conflict")
        );
        next.expected_affect = Some("1".into());
        assert_eq!(
            crate::observation::changes(&g, next.clone()),
            Err("revision-conflict")
        );
        next.expected_cognition = Some("1".into());
        next.reaction.focus = None;
        let tx = crate::observation::changes(&g, next).unwrap();
        assert_eq!(tx["changes"].as_array().unwrap().len(), 4);
        assert_eq!(tx["changes"][3]["data"]["valence"], 16);
    }
    #[test]
    fn invalid_reaction_or_disabled_affect_rejects_whole_event() {
        let mut g = store();
        let mut next = event();
        next.expected_affect = Some("1".into());
        next.reaction.deltas.stress = 21;
        assert_eq!(
            crate::observation::changes(&g, next.clone()),
            Err("invalid-appraisal")
        );
        g.0.insert((idn(2), STATE.into()), json!(State::new(false)));
        next.reaction.deltas.stress = 0;
        assert_eq!(
            crate::observation::changes(&g, next),
            Err("affect-disabled")
        );
    }
    fn store() -> Store {
        let mut g = Store::default();
        g.0.insert(
            (idn(1), model::SUBSCRIPTION.into()),
            json!(model::Subscription::new(idn(2), idn(3))),
        );
        g.0.insert((idn(2), STATE.into()), json!(State::new(true)));
        g.0.insert(
            (idn(4), model::RECORD.into()),
            json!(model::Record {
                revision: "1".into(),
                observer_id: idn(2),
                subscription_id: None,
                kind: model::Kind::Authored,
                body: "An event".into(),
                status: model::Status::Active,
                evidence: None
            }),
        );
        g
    }
    fn input() -> Command {
        Command::Appraise {
            character_id: idn(2),
            record_id: idn(4),
            expected_state_revision: "1".into(),
            expected_record_revision: "1".into(),
            elapsed_seconds: 0,
            deltas: Deltas {
                valence: -20,
                activation: 10,
                dominance: 0,
                stress: 20,
            },
        }
    }
    #[test]
    fn world_character_state_is_shared_across_sources_and_revision_guarded() {
        let mut g = store();
        g.0.insert(
            (idn(5), model::SUBSCRIPTION.into()),
            json!(model::Subscription::new(idn(2), idn(6))),
        );
        g.0.insert(
            (idn(7), model::SUBSCRIPTION.into()),
            json!(model::Subscription::new(idn(8), idn(6))),
        );
        assert_eq!(state(&g, idn(1)), state(&g, idn(5)));
        assert_eq!(state(&g, idn(7)), Ok(None));
        let tx = changes(&g, input()).unwrap();
        assert_eq!(tx["changes"][1]["item"], json!(idn(2)));
        g.0.insert((idn(2), STATE.into()), tx["changes"][1]["data"].clone());
        assert_eq!(state(&g, idn(5)).unwrap().unwrap().stress, 20);
        assert_eq!(
            changes(
                &g,
                Command::AdvanceTime {
                    character_id: idn(2),
                    expected_state_revision: "1".into(),
                    elapsed_seconds: 600
                }
            ),
            Err("revision-conflict")
        );
    }
    #[test]
    fn individual_recovery_reactivity_and_history_share_one_state() {
        let mut state = State::new(true);
        state.settings.baseline = Axes {
            valence: 20,
            activation: 25,
            dominance: 10,
            stress: 5,
        };
        state.settings.recovery_seconds = Axes {
            valence: 60,
            activation: 120,
            dominance: 240,
            stress: 300,
        };
        state.settings.reactivity_percent = 50;
        state
            .apply_deltas(&Deltas {
                valence: -20,
                activation: 20,
                dominance: -20,
                stress: 20,
            })
            .unwrap();
        assert_eq!(
            state.axes(),
            Axes {
                valence: -10,
                activation: 10,
                dominance: -10,
                stress: 10
            }
        );
        state.sample();
        let mut split = state.clone();
        state.advance(600).unwrap();
        for _ in 0..10 {
            split.advance(60).unwrap();
        }
        assert_eq!(state, split);
        assert_eq!(
            state.axes(),
            Axes {
                valence: 0,
                activation: 15,
                dominance: -8,
                stress: 8
            }
        );
        state.sample();
        assert_eq!(state.history.len(), 2);
        state.sample();
        assert_eq!(state.history.len(), 2);
        state
            .apply(&crate::cycles::Appraisal {
                deltas: Deltas {
                    valence: 0,
                    activation: 0,
                    dominance: 20,
                    stress: 0,
                },
            })
            .unwrap();
        assert_eq!(state.dominance, 2);
        assert_eq!(state.history.len(), 3);
        assert_eq!(state.elapsed_seconds, "600");
    }
    #[test]
    fn decay_is_chunk_invariant_and_read_free() {
        let mut a = State::new(true);
        a.valence = -50;
        a.activation = 40;
        a.stress = 20;
        let mut b = a.clone();
        a.advance(1200).unwrap();
        for _ in 0..120 {
            b.advance(10).unwrap();
        }
        assert_eq!(a, b);
        assert_eq!((a.valence, a.activation, a.stress), (-48, 38, 18));
    }
    #[test]
    fn appraisal_and_state_are_one_transaction_and_not_replayable() {
        let mut g = store();
        let tx = changes(&g, input()).unwrap();
        assert_eq!(tx["changes"].as_array().unwrap().len(), 2);
        assert_eq!(tx["changes"][1]["data"]["stress"], 20);
        g.0.insert((idn(4), APPRAISAL.into()), tx["changes"][0]["data"].clone());
        assert_eq!(changes(&g, input()), Err("already-appraised"));
    }
    #[test]
    fn stale_wrong_branch_and_invalid_deltas_reject() {
        let g = store();
        let mut c = input();
        if let Command::Appraise {
            expected_state_revision,
            ..
        } = &mut c
        {
            *expected_state_revision = "2".into();
        }
        assert_eq!(changes(&g, c), Err("revision-conflict"));
        let mut c = input();
        if let Command::Appraise { deltas, .. } = &mut c {
            deltas.stress = 21;
        }
        assert_eq!(changes(&g, c), Err("invalid-appraisal"));
        let mut c = input();
        if let Command::Appraise { character_id, .. } = &mut c {
            *character_id = idn(9);
        }
        assert_eq!(changes(&g, c), Err("invalid-context"));
    }
    #[test]
    fn clamp_and_overflow_are_explicit() {
        let mut g = store();
        let mut near = State::new(true);
        near.valence = 95;
        near.activation = 5;
        near.stress = 95;
        g.0.insert((idn(2), STATE.into()), json!(near));
        let c = Command::Appraise {
            character_id: idn(2),
            record_id: idn(4),
            expected_state_revision: "1".into(),
            expected_record_revision: "1".into(),
            elapsed_seconds: 0,
            deltas: Deltas {
                valence: 20,
                activation: -20,
                dominance: 0,
                stress: 20,
            },
        };
        let tx = changes(&g, c).unwrap();
        assert_eq!(tx["changes"][1]["data"]["valence"], 100);
        assert_eq!(tx["changes"][1]["data"]["activation"], 0);
        assert_eq!(tx["changes"][1]["data"]["stress"], 100);
        let mut s = State::new(true);
        s.elapsed_seconds = u64::MAX.to_string();
        assert_eq!(s.advance(1), Err("counter-exhausted"));
        assert!(
            model::decode::<Deltas>(json!({"valence":0.5,"activation":0,"stress":0}), "invalid")
                .is_err()
        );
        assert!(
            !Deltas {
                valence: 0,
                activation: 0,
                dominance: 0,
                stress: 30
            }
            .valid()
        );
    }
}
