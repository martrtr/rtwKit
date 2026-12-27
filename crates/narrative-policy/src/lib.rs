//! Dataflow policy over opaque captures and generic, owner-produced facts.
//! Optional discovery handoffs use owner contracts, without package identities or storage access.
use rintawa_execution_contracts as x;
use rintawa_inference_contracts::execution::{INFERENCE, INFERENCE_INPUT};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

mod classic;
mod introductions;
pub use introductions::Introductions;
use rintawa_discovery_contracts::introductions as intro;
pub const INPUT: &str = "rintawa.narrative.request@1";
pub use x::context::*;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContextBinding {
    pub binding: String,
    pub required: bool,
    pub phase: Phase,
    pub projection: Projection,
    pub budget_bytes: u32,
    /// Applicability of an independent direction context contribution.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_eligible_subjects: Option<u32>,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum Phase {
    Candidates,
    References,
    Direction,
    Output,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Projection {
    pub capture: bool,
    pub subjects: bool,
    pub context_refs: bool,
    #[serde(default)]
    pub related_refs: bool,
    pub history: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub source: String,
    pub context: Vec<ContextBinding>,
    pub direction: String,
    pub inference: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    pub output: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub introductions: Option<Introductions>,
    /// AI owner validates this opaque choice. Never an endpoint or API key.
    pub model_choice: Value,
    pub max_outputs: u32,
    /// Destination/UI chooses whether a response may have no selected subject.
    #[serde(default)]
    pub allow_unattributed: bool,
    /// Ask compatible providers for structured character replies.
    #[serde(default)]
    pub character_expressions: bool,
    /// Optional vocabulary hints for the current template's renderers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_expressions: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    /// Restrict direction to a speaker already eligible after all reference filters.
    #[serde(
        default,
        deserialize_with = "x::codec::canonical_uuid_option",
        skip_serializing_if = "Option::is_none"
    )]
    pub requested_subject: Option<uuid::Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_prefix: Option<String>,
    pub config: Config,
    pub request: Value,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Stage {
    CheckOutput,
    Preset,
    Capture,
    PageSubjects,
    PageRefs,
    PageHistory,
    CandidatesContext,
    ReferencesContext,
    ReferencePage,
    DirectionContext,
    Direction,
    Perspective,
    OutputContext,
    Inference,
    ReviewEncounter,
    Revalidate,
    Publish,
    Introduce,
    Done,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
struct ReferenceCursor {
    binding: String,
    schema: String,
    provenance: Value,
    local_id: String,
    revision: String,
    after: String,
    budget_bytes: u32,
    used_bytes: usize,
    required: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
struct ContextSource {
    binding: ContextBinding,
    contributions: Vec<Contribution>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct State {
    narration: Option<classic::Narration>,
    pending_lines: std::collections::VecDeque<(uuid::Uuid, String)>,
    requested_subject: Option<uuid::Uuid>,
    response_prefix: Option<String>,
    config: Config,
    #[serde(skip)] // Already bounded by the owner wire reply; not part of context-state quota.
    preset: Value,
    preset_revision: Value,
    context_tokens: u64,
    response_tokens: u64,
    #[serde(skip)]
    older_history: Vec<std::rc::Rc<Vec<prompt::HistoryRow>>>,
    #[serde(skip)]
    history_cursors: std::collections::BTreeSet<String>,
    history_bytes: usize,
    history_available: usize,
    steps_left: u32,
    request: Value,
    capture: Option<Capture>,
    stage: Stage,
    sequence: u32,
    outputs: u32,
    context: Vec<ContextSource>,
    omitted: Vec<String>,
    selection: Option<Selection>,
    answer: Option<String>,
    discovery_enabled: bool,
    proposals: Vec<intro::Proposal>,
    after_entry_id: Option<uuid::Uuid>,
    speakers: std::collections::VecDeque<intro::Speaker>,
    #[serde(default)]
    structured_reply: bool,
    #[serde(default)]
    expression: Option<rintawa_character_expression::Expression>,
    interrupted: bool,
    preflight: bool,
    failure: Option<String>,
    eligible: Option<Vec<uuid::Uuid>>,
    labels: std::collections::BTreeMap<uuid::Uuid, String>,
    related_refs: Vec<uuid::Uuid>,
    reference_pages: Vec<ReferenceCursor>,
    context_cursor: usize,
    planned_count: usize,
    // Current runner budget for independent read packing.
    batch_limit: usize,
    retained_bytes_left: usize,
    required_captures: Vec<(ContextBinding, Value, Vec<Contribution>)>,
}
fn parse<T: serde::de::DeserializeOwned>(value: &Value) -> Result<T, &'static str> {
    x::decode(&x::encode(value)?)
}
fn ok_result<'a>(r: &'a x::CallResult, schema: &str) -> Result<&'a Value, &'static str> {
    if r.output_schema != schema {
        return Err("unsupported-schema");
    }
    if r.status != x::Status::Completed {
        return Err("required-call-failed");
    }
    Ok(&r.value)
}
fn call(
    id: String,
    binding: &str,
    operation: &str,
    input_schema: &str,
    input: Value,
) -> x::PlannedCall {
    x::PlannedCall {
        id,
        binding: binding.into(),
        operation: operation.into(),
        input_schema: input_schema.into(),
        input,
    }
}
impl State {
    fn new(input: Input) -> Result<Self, &'static str> {
        let c = &input.config;
        if let Some(prefix) = &input.response_prefix
            && (input.requested_subject.is_none()
                || c.max_outputs != 1
                || prefix.trim().is_empty()
                || prefix.len() >= 44 * 1024)
        {
            return Err("invalid-response-prefix");
        }
        if x::encode(c)?.len() > 56 * 1024 {
            return Err("invalid-policy-config");
        }
        if c.max_outputs == 0
            || c.max_outputs > 4
            || c.introductions.as_ref().is_some_and(|i| !i.valid())
            || c.context.len() > 64
            || c.custom_expressions.len() > 64
            || c.custom_expressions
                .iter()
                .any(|tag| !rintawa_character_expression::valid_tag(tag))
            || c.preset.as_ref().is_some_and(|s| !x::identifier(s))
            || [&c.source, &c.direction, &c.inference, &c.output]
                .iter()
                .any(|s| !x::identifier(s))
        {
            return Err("invalid-policy-config");
        }
        let mut keys = std::collections::BTreeSet::new();
        for b in &c.context {
            if !x::identifier(&b.binding)
                || !keys.insert(&b.binding)
                || b.budget_bytes == 0
                || b.budget_bytes > 56 * 1024
                || b.min_eligible_subjects.is_some_and(|minimum| {
                    b.phase != Phase::Direction || !(1..=512).contains(&minimum)
                })
            {
                return Err("invalid-policy-config");
            }
        }
        let stage = if c.character_expressions {
            Stage::CheckOutput
        } else if c.preset.is_some() {
            Stage::Preset
        } else {
            Stage::Capture
        };
        Ok(Self {
            narration: None,
            pending_lines: Default::default(),
            requested_subject: input.requested_subject,
            response_prefix: input.response_prefix,
            config: input.config,
            preset: Value::Null,
            preset_revision: Value::Null,
            context_tokens: 0,
            response_tokens: 0,
            older_history: vec![],
            history_cursors: Default::default(),
            history_bytes: 0,
            history_available: crate::preset::MAX_ALL_HISTORY_BYTES,
            steps_left: 0,
            request: input.request,
            capture: None,
            stage,
            sequence: 0,
            outputs: 0,
            context: vec![],
            omitted: vec![],
            selection: None,
            answer: None,
            discovery_enabled: false,
            proposals: vec![],
            after_entry_id: None,
            speakers: Default::default(),
            structured_reply: false,
            expression: None,
            interrupted: false,
            preflight: false,
            failure: None,
            eligible: None,
            labels: std::collections::BTreeMap::new(),
            related_refs: vec![],
            reference_pages: vec![],
            context_cursor: 0,
            planned_count: 0,
            batch_limit: 1,
            retained_bytes_left: 0,
            required_captures: vec![],
        })
    }
    fn single<'a>(&self, results: &'a [x::CallResult]) -> Result<&'a x::CallResult, &'static str> {
        if results.len() != 1 || results[0].id != format!("step-{}", self.sequence - 1) {
            return Err("invalid-policy-results");
        }
        Ok(&results[0])
    }
    fn omit(&mut self, binding: &str, reason: &str) {
        let diagnostic = format!("{binding}:{reason}");
        if !self.omitted.contains(&diagnostic) {
            self.omitted.push(diagnostic);
        }
    }
    fn omit_optional_context(&mut self, reason: &str) -> bool {
        let Some(index) = self
            .context
            .iter()
            .rposition(|source| !source.binding.required)
        else {
            return false;
        };
        let source = self.context.remove(index);
        self.omit(&source.binding.binding, reason);
        true
    }
    fn validate_collection(
        &self,
        b: &ContextBinding,
        collection: &Collection,
    ) -> Result<(), &'static str> {
        if collection.omitted_reason.as_ref().is_some_and(|reason| {
            reason.is_empty() || reason.len() > 256 || reason.chars().any(char::is_control)
        }) {
            return Err("invalid-context-omission");
        }
        if !collection.complete && b.required {
            return Err("required-context-incomplete");
        }
        if x::encode(collection)?.len() > b.budget_bytes as usize
            || collection.contributions.len() > 32
        {
            return Err("context-budget-exhausted");
        }
        let mut ids = std::collections::BTreeSet::new();
        let mut expression_sources = std::collections::BTreeSet::new();
        for c in &collection.contributions {
            if !x::identifier(&c.id) || !ids.insert(&c.id) {
                return Err("invalid-contribution-id");
            }
            if x::decimal(&c.revision).is_none() {
                return Err("invalid-contribution-revision");
            }
            match c.schema.as_str() {
                prompt::EXPRESSION_HINTS if b.phase == Phase::Output => {
                    let schema = prompt::validate_hints(&c.value)?;
                    if !expression_sources.insert(schema)
                        || self
                            .context
                            .iter()
                            .flat_map(|s| &s.contributions)
                            .any(|previous| {
                                previous.schema == prompt::EXPRESSION_HINTS
                                    && previous.value["schema"] == schema
                            })
                    {
                        return Err("ambiguous-expression-schema");
                    }
                }
                "rintawa.context.lore@1" if b.phase == Phase::Output => {
                    if c.value.as_object().is_none_or(|v| v.len() != 3)
                        || c.value["beforeCharacter"].as_str().is_none()
                        || c.value["afterCharacter"].as_str().is_none()
                    {
                        return Err("invalid-lore-context");
                    }
                    x::codec::canonical_uuid_vec(c.value["sourceRefs"].clone())
                        .map_err(|_| "invalid-lore-context")?;
                }
                "rintawa.context.narrator@1" if b.phase == Phase::Output => {
                    crate::prompt::validate_narrator(&c.value)?;
                }
                "rintawa.context.candidates@1" if b.phase == Phase::Candidates => {}
                "rintawa.context.facts@1" => {
                    let value = c.value.as_object().ok_or("invalid-facts")?;
                    if value.len() != 2 || value.get("text").and_then(Value::as_str).is_none() {
                        return Err("invalid-facts");
                    }
                    x::codec::canonical_uuid_vec(
                        value.get("sourceRefs").cloned().ok_or("invalid-facts")?,
                    )
                    .map_err(|_| "invalid-facts")?;
                }
                "rintawa.context.references@1" | "rintawa.context.eligibility@1"
                    if b.phase != Phase::References =>
                {
                    return Err("unsupported-context-phase");
                }
                "rintawa.context.references@1" | "rintawa.context.eligibility@1" => {}
                _ => return Err("unsupported-contribution-schema"),
            }
        }
        Ok(())
    }
    fn merge_collection(
        &mut self,
        b: &ContextBinding,
        collection: Collection,
    ) -> Result<(), &'static str> {
        self.validate_collection(b, &collection)?;
        if b.required {
            self.required_captures.push((
                b.clone(),
                self.projected(b, b.phase),
                collection
                    .contributions
                    .iter()
                    .cloned()
                    .map(|mut c| {
                        c.value = Value::Null;
                        c
                    })
                    .collect(),
            ));
        }
        if b.phase == Phase::Candidates {
            self.candidate_collection(b, &collection)?;
        }
        if b.phase == Phase::References {
            self.reference_collection(b, &collection)?;
        }
        if x::encode(&self.related_refs)?.len() > 56 * 1024 {
            return Err("references-budget-exhausted");
        }

        let mut facts = collection
            .contributions
            .into_iter()
            .filter(|c| {
                matches!(
                    c.schema.as_str(),
                    "rintawa.context.facts@1"
                        | "rintawa.context.narrator@1"
                        | "rintawa.context.lore@1"
                        | prompt::EXPRESSION_HINTS
                )
            })
            .collect::<Vec<_>>();
        facts.sort_by(|a, b| a.id.cmp(&b.id));
        if !facts.is_empty() {
            self.context.push(ContextSource {
                binding: b.clone(),
                contributions: facts,
            });
        }
        // Collection order follows phases; assembly follows configured order.
        self.context.sort_by_key(|source| {
            self.config
                .context
                .iter()
                .position(|b| b.binding == source.binding.binding)
                .expect("configured context binding")
        });
        if let Some(reason) = collection.omitted_reason {
            self.omit(&b.binding, &reason);
        } else if !collection.complete {
            self.omit(&b.binding, "incomplete");
        }
        // Context is private retained state, not a wire packet. Let final
        // assembly omit optional groups before enforcing its actual call limit.
        while serde_json::to_vec(self)
            .map_err(|_| "invalid-policy-state")?
            .len()
            > session::MAX_STATE_BYTES
        {
            if !self.omit_optional_context("context-state-budget-exhausted") {
                return Err("context-budget-exhausted");
            }
        }
        Ok(())
    }
    // Preserve the full participant set for transcript attribution. Only the
    // direction provider sees the narrowed choice, after eligibility checks.
    fn direction_subjects(&self) -> &[uuid::Uuid] {
        match &self.requested_subject {
            Some(id) => std::slice::from_ref(id),
            None => self
                .eligible
                .as_ref()
                .unwrap_or(&self.capture.as_ref().unwrap().subjects.items),
        }
    }
    fn context_applies(&self, b: &ContextBinding, phase: Phase) -> bool {
        b.phase == phase
            && b.min_eligible_subjects.is_none_or(|minimum| {
                self.capture.is_some() && self.direction_subjects().len() >= minimum as usize
            })
    }
    fn contexts(&mut self, phase: Phase, results: &[x::CallResult]) -> Result<(), &'static str> {
        let bindings = self
            .config
            .context
            .iter()
            .filter(|b| self.context_applies(b, phase))
            .skip(self.context_cursor)
            .take(self.planned_count)
            .cloned()
            .collect::<Vec<_>>();
        if self.planned_count == 0
            || bindings.len() != self.planned_count
            || results.len() != self.planned_count
            || results
                .iter()
                .enumerate()
                .any(|(index, result)| result.id != format!("step-{}-{index}", self.sequence - 1))
        {
            return Err("invalid-policy-results");
        }
        for (b, result) in bindings.iter().zip(results) {
            // The bounded state copy stages all structural/factual changes. A
            // later invalid record cannot leave an eligibility/ref/fact prefix.
            let accepted = (|| {
                // Budget is over the encoded value, not the unescaped facts.
                // A read collection cannot allocate an unbounded wire receipt.
                if !result.receipt.is_null()
                    || x::encode(&result.value)?.len() > b.budget_bytes as usize
                {
                    return Err("context-budget-exhausted");
                }
                let collection = parse::<Collection>(ok_result(result, CONTEXT)?)?;
                let mut candidate = self.clone();
                candidate.merge_collection(b, collection)?;
                Ok::<_, &'static str>(candidate)
            })();
            match accepted {
                Ok(candidate) => *self = candidate,
                Err(reason) if !b.required => self.omit(
                    &b.binding,
                    result
                        .error
                        .as_ref()
                        .map(|e| e.code.as_str())
                        .unwrap_or(reason),
                ),
                Err(reason) => {
                    self.failure = result.error.as_ref().map(|e| e.code.clone());
                    return Err(reason);
                }
            }
        }
        self.context_cursor += bindings.len();
        self.planned_count = 0;
        Ok(())
    }
    fn candidate_collection(
        &mut self,
        b: &ContextBinding,
        collection: &Collection,
    ) -> Result<(), &'static str> {
        if collection.contributions.len() != 1 {
            return Err("invalid-candidates");
        }
        for c in &collection.contributions {
            if c.schema != "rintawa.context.candidates@1" {
                return Err("unsupported-contribution-schema");
            }
            let value = &c.value;
            let narration = value
                .get("narration")
                .map(parse::<classic::Narration>)
                .transpose()?;
            if self.eligible.is_some() && self.narration != narration {
                return Err("stale-context");
            }
            self.narration = narration;
            if value.as_object().is_none_or(|v| {
                v.len() != 3 + usize::from(self.narration.is_some()) || !v.contains_key("next")
            }) {
                return Err("invalid-candidates");
            }
            let subjects = x::codec::canonical_uuid_vec(value["subjects"].clone())
                .map_err(|_| "invalid-candidates")?;
            let labels = value["labels"].as_array().ok_or("invalid-candidates")?;
            if subjects.len() > 32 || labels.len() != subjects.len() {
                return Err("invalid-candidates");
            }
            let current = self.eligible.get_or_insert_with(Vec::new);
            for (id, label) in subjects.iter().zip(labels) {
                if label.as_object().is_none_or(|v| v.len() != 2)
                    || label["subject"] != json!(id)
                    || label["label"]
                        .as_str()
                        .is_none_or(|s| s.trim().is_empty() || s.len() > 512)
                    || current.contains(id)
                {
                    return Err("invalid-candidates");
                }
                current.push(*id);
                self.labels
                    .insert(*id, label["label"].as_str().unwrap().to_string());
            }
            if current.len() > 512 {
                return Err("candidates-too-large");
            }
            let next = value["next"].as_str();
            if !value["next"].is_null() && next.is_none() {
                return Err("invalid-candidates");
            }
            if let Some(after) = next {
                if subjects.is_empty() || x::decimal(after).is_none() {
                    return Err("invalid-candidates");
                }
                self.reference_pages.push(ReferenceCursor {
                    binding: b.binding.clone(),
                    schema: c.schema.clone(),
                    provenance: c.provenance.clone(),
                    local_id: c.id.clone(),
                    revision: c.revision.clone(),
                    after: after.into(),
                    budget_bytes: b.budget_bytes,
                    used_bytes: x::encode(collection)?.len(),
                    required: b.required,
                });
            }
            let facts = Contribution {
                id: format!("candidates-{}", current.len()),
                schema: "rintawa.context.facts@1".into(),
                value: json!({"text":json!({"availableSpeakers":labels}).to_string(),"sourceRefs":subjects}),
                provenance: c.provenance.clone(),
                revision: c.revision.clone(),
            };
            if let Some(source) = self
                .context
                .iter_mut()
                .find(|s| s.binding.binding == b.binding)
            {
                source.contributions.push(facts)
            } else {
                self.context.push(ContextSource {
                    binding: b.clone(),
                    contributions: vec![facts],
                })
            }
        }
        Ok(())
    }
    fn reference_collection(
        &mut self,
        b: &ContextBinding,
        collection: &Collection,
    ) -> Result<(), &'static str> {
        let mut subjects = Vec::new();
        let mut restricted = false;
        for c in &collection.contributions {
            if c.schema == "rintawa.context.eligibility@1" {
                if c.value.as_object().is_none_or(|value| value.len() != 2) {
                    return Err("invalid-eligibility");
                }

                let ids = x::codec::canonical_uuid_vec(c.value["subjects"].clone())
                    .map_err(|_| "invalid-eligibility")?;
                if ids.len() > 32
                    || ids.iter().any(|id| {
                        !self
                            .eligible
                            .as_ref()
                            .unwrap_or(&self.capture.as_ref().unwrap().subjects.items)
                            .contains(id)
                    })
                {
                    return Err("invalid-eligibility");
                }
                restricted |= c.value["restricted"]
                    .as_bool()
                    .ok_or("invalid-eligibility")?;
                subjects.extend(ids);
            } else if c.schema == "rintawa.context.references@1" {
                let page = x::codec::canonical_uuid_page(c.value.clone())
                    .map_err(|_| "invalid-reference-page")?;
                validate_page(&page)?;
                let used = x::encode(collection)?.len();
                for id in page.items {
                    if !self.related_refs.contains(&id) {
                        self.related_refs.push(id)
                    }
                }
                if let Some(after) = page.next {
                    self.reference_pages.push(ReferenceCursor {
                        binding: b.binding.clone(),
                        schema: c.schema.clone(),
                        provenance: c.provenance.clone(),
                        local_id: c.id.clone(),
                        revision: c.revision.clone(),
                        after,
                        budget_bytes: b.budget_bytes,
                        used_bytes: used,
                        required: b.required,
                    });
                }
            }
        }
        if restricted {
            let previous = self
                .eligible
                .as_ref()
                .unwrap_or(&self.capture.as_ref().unwrap().subjects.items);
            self.eligible = Some(
                previous
                    .iter()
                    .copied()
                    .filter(|id| subjects.contains(id))
                    .collect(),
            );
        }
        Ok(())
    }
    fn reference_page(
        &mut self,
        cursor: &ReferenceCursor,
        collection: &Collection,
    ) -> Result<(), &'static str> {
        let binding = self
            .config
            .context
            .iter()
            .find(|b| b.binding == cursor.binding)
            .ok_or("invalid-reference-page")?;
        self.validate_collection(binding, collection)?;
        if !collection.complete || collection.contributions.len() != 1 {
            return Err("invalid-reference-page");
        }
        let c = &collection.contributions[0];
        if c.schema != cursor.schema
            || c.provenance != cursor.provenance
            || c.id != cursor.local_id
            || c.revision != cursor.revision
        {
            return Err("invalid-reference-page");
        }
        if c.schema == "rintawa.context.candidates@1" {
            if c.value["next"].as_str() == Some(&cursor.after) {
                return Err("invalid-reference-cursor");
            }
            let used = cursor
                .used_bytes
                .checked_add(x::encode(collection)?.len())
                .ok_or("candidates-budget-exhausted")?;
            if used > cursor.budget_bytes as usize {
                return Err("candidates-budget-exhausted");
            }
            let binding = binding.clone();
            self.candidate_collection(&binding, collection)?;
            for pending in &mut self.reference_pages {
                if pending.binding == cursor.binding {
                    pending.used_bytes = used;
                }
            }
            return Ok(());
        }
        let page =
            x::codec::canonical_uuid_page(c.value.clone()).map_err(|_| "invalid-reference-page")?;
        validate_page(&page)?;
        if page.next.as_ref() == Some(&cursor.after) {
            return Err("invalid-reference-cursor");
        }
        let used = cursor
            .used_bytes
            .checked_add(x::encode(collection)?.len())
            .ok_or("references-budget-exhausted")?;
        if used > cursor.budget_bytes as usize
            || x::encode(&self.related_refs)?.len() + x::encode(&page.items)?.len() > 56 * 1024
        {
            return Err("references-budget-exhausted");
        }
        for pending in &mut self.reference_pages {
            if pending.binding == cursor.binding {
                pending.used_bytes = used;
            }
        }
        for id in page.items {
            if !self.related_refs.contains(&id) {
                self.related_refs.push(id)
            }
        }
        if let Some(after) = page.next {
            self.reference_pages.insert(
                0,
                ReferenceCursor {
                    after,
                    used_bytes: used,
                    ..cursor.clone()
                },
            );
        }
        Ok(())
    }
    fn projected(&self, b: &ContextBinding, phase: Phase) -> Value {
        let source = self.capture.as_ref().unwrap();
        let subjects = if phase == Phase::Output && !self.classic() {
            self.selection
                .as_ref()
                .and_then(|s| s.subject)
                .into_iter()
                .collect::<Vec<_>>()
        } else if phase == Phase::Direction {
            self.direction_subjects().to_vec()
        } else {
            self.eligible
                .clone()
                .unwrap_or_else(|| source.subjects.items.clone())
        };
        json!({"capture":if b.projection.capture{source.capture.clone()}else{Value::Null},
            "subjects":if b.projection.subjects{subjects}else{vec![]},
            "contextRefs":({let mut refs=if b.projection.context_refs{source.context_refs.items.clone()}else{vec![]};if b.projection.related_refs{for id in &self.related_refs{if !refs.contains(id){refs.push(*id)}}}refs}),
            "query":if phase==Phase::Candidates{json!({"phase":"candidates"})}else if b.projection.history{json!(source.history.items)}else if phase==Phase::Output && self.narration.is_some(){json!({"phase":if self.classic(){"classic"}else{"output"},"narratorActive":self.narrator_active()})}else{Value::Null},"budgetBytes":b.budget_bytes})
    }
    fn plan_context(&mut self, phase: Phase) -> Result<x::Next, &'static str> {
        if phase == Phase::Direction
            && let Some(id) = self.requested_subject
        {
            let eligible = self
                .eligible
                .as_ref()
                .unwrap_or(&self.capture.as_ref().unwrap().subjects.items);
            if let Some(speaker) = self.speakers.front()
                && (self.labels.get(&id) != Some(&speaker.name) || speaker.item_id != id)
            {
                return Err("stale-introduction");
            }
            if !eligible.contains(&id) {
                return Ok(x::Next::Fail {
                    code: "subject-not-eligible".into(),
                });
            }
            self.config.allow_unattributed = false;
        }
        if phase == Phase::Direction
            && !self.config.allow_unattributed
            && self
                .eligible
                .as_ref()
                .unwrap_or(&self.capture.as_ref().unwrap().subjects.items)
                .is_empty()
        {
            return Ok(x::Next::Fail {
                code: "no-eligible-subject".into(),
            });
        }
        if phase == Phase::Direction && self.classic() {
            // This anchor is used for preset expansion only. Actual attribution
            // comes from the validated speaker headings in the response.
            let anchor = self.classic_anchor()?;
            self.select_line(anchor);
            return self.plan_context(Phase::Output);
        }
        let limit = match phase {
            Phase::Direction | Phase::Output => self.batch_limit,
            Phase::Candidates | Phase::References => 1,
        };
        let mut calls = Vec::new();
        // The next PolicyRequest contains the exact encoded Collection Value,
        // not another JSON string, plus one CallResult wrapper per call. A
        // provider failure code is at most 256 bytes and can require six JSON
        // bytes per byte; identifiers/schema/status/receipt and all wrapper
        // fields fit in the remaining 512 bytes. The fixed step envelope
        // (opaque run ID, sequence cursor, budget, etc.) fits in 1024 bytes.
        const RESULT_OVERHEAD: usize = 2048;
        const REQUEST_OVERHEAD: usize = 1024;
        let mut result_bound = REQUEST_OVERHEAD;
        for b in self
            .config
            .context
            .iter()
            .filter(|b| self.context_applies(b, phase))
            .skip(self.context_cursor)
            .take(limit)
        {
            calls.push(call(
                format!("step-{}-{}", self.sequence, calls.len()),
                &b.binding,
                "collect",
                CONTEXT_INPUT,
                self.projected(b, phase),
            ));
            result_bound += b.budget_bytes as usize + RESULT_OVERHEAD;
            // Keep the original single-call semantics. A failed packing
            // candidate stays at the cursor for the next step.
            if calls.len() > 1 && (result_bound > x::MAX_MESSAGE || !self.read_batch_fits(&calls)) {
                calls.pop();
                break;
            }
        }
        if calls.is_empty() {
            self.context_cursor = 0;
            self.stage = match phase {
                Phase::Candidates => {
                    if !self.reference_pages.is_empty() {
                        Stage::ReferencePage
                    } else {
                        return self.plan_context(Phase::References);
                    }
                }
                Phase::References => {
                    if !self.reference_pages.is_empty() {
                        Stage::ReferencePage
                    } else {
                        return self.plan_context(Phase::Direction);
                    }
                }
                Phase::Direction => Stage::Direction,
                Phase::Output => {
                    if self.required_captures.is_empty() {
                        Stage::Inference
                    } else {
                        self.preflight = true;
                        Stage::Revalidate
                    }
                }
            };
            return self.plan();
        }
        self.planned_count = calls.len();
        self.stage = match phase {
            Phase::Candidates => Stage::CandidatesContext,
            Phase::References => Stage::ReferencesContext,
            Phase::Direction => Stage::DirectionContext,
            Phase::Output => Stage::OutputContext,
        };
        self.sequence += 1;
        Ok(x::Next::Calls { calls })
    }
    fn read_batch_fits(&self, calls: &[x::PlannedCall]) -> bool {
        // The runner reserves two max messages per read. Binding/target JSON
        // (including escaped instance/component IDs), used IDs and activity
        // metadata are bounded by the profile contract. Reserve another 16 KiB
        // per call for them when packing a multi-call batch.
        const READ_RESERVE: usize = 2 * x::MAX_MESSAGE + 16 * 1024;
        if !calls.iter().all(|planned| {
            x::encode(&x::ProviderRequest::Invoke {
                run_id: uuid::Uuid::nil(),
                call_id: planned.id.clone(),
                operation: planned.operation.clone(),
                input_schema: planned.input_schema.clone(),
                input: planned.input.clone(),
            })
            .is_ok()
        }) {
            return false;
        }
        let envelope = json!({"ok":true,"value":{"continuation":{"sequence":(self.sequence+1).to_string()},"next":{"kind":"calls","calls":calls}}});
        x::encode(&envelope).is_ok_and(|bytes| {
            // The runner's exact retained-budget check remains authoritative
            // for a single read.
            calls.len() == 1 || bytes.len() + calls.len() * READ_RESERVE <= self.retained_bytes_left
        })
    }
    fn validation_barrier(&mut self) -> Result<x::Next, &'static str> {
        // Index zero is source, followed by required collection captures in
        // their original order. Each capture is independently revalidated.
        let mut calls = Vec::new();
        for index in self.context_cursor..=self.required_captures.len() {
            if calls.len() == self.batch_limit {
                break;
            }
            let id = if calls.is_empty() {
                format!("step-{}", self.sequence)
            } else {
                format!("step-{}-{}", self.sequence, calls.len())
            };
            let planned = if index == 0 {
                call(
                    id,
                    &self.config.source,
                    "revalidate",
                    SOURCE_INPUT,
                    json!({"capture":self.capture.as_ref().unwrap().capture}),
                )
            } else {
                let (binding, projection, contributions) = &self.required_captures[index - 1];
                call(
                    id,
                    &binding.binding,
                    "revalidate",
                    CONTEXT_INPUT,
                    json!({"projection":projection,"captures":contributions.iter().map(|c|json!({"id":c.id,"provenance":c.provenance,"revision":c.revision})).collect::<Vec<_>>()}),
                )
            };
            calls.push(planned);
            if !self.read_batch_fits(&calls) {
                calls.pop();
                break;
            }
        }
        if calls.is_empty() {
            return Err("validation-budget-exhausted");
        }
        self.planned_count = calls.len();
        self.sequence += 1;
        Ok(x::Next::Calls { calls })
    }
    fn plan(&mut self) -> Result<x::Next, &'static str> {
        let id = format!("step-{}", self.sequence);
        let planned = match self.stage {
            Stage::CheckOutput => {
                self.sequence += 1;
                return Ok(x::Next::Check {
                    call: call(
                        id,
                        &self.config.output,
                        rintawa_character_expression::OPERATION,
                        rintawa_character_expression::INPUT,
                        Value::Null,
                    ),
                });
            }
            Stage::Preset => call(
                id,
                self.config.preset.as_ref().unwrap(),
                "active-preset",
                INFERENCE_INPUT,
                json!({"modelChoice":self.config.model_choice}),
            ),
            Stage::Capture => call(
                id,
                &self.config.source,
                "capture",
                SOURCE_INPUT,
                self.request.clone(),
            ),
            Stage::PageSubjects | Stage::PageRefs | Stage::PageHistory => {
                let capture = self.capture.as_ref().unwrap();
                let (collection, after) = match self.stage {
                    Stage::PageSubjects => ("subjects", &capture.subjects.next),
                    Stage::PageRefs => ("contextRefs", &capture.context_refs.next),
                    _ => ("history", &capture.history.next),
                };
                call(
                    id,
                    &self.config.source,
                    "page",
                    SOURCE_INPUT,
                    json!({"capture":capture.capture,"collection":collection,"after":after}),
                )
            }
            Stage::ReferencePage => {
                let page = &self.reference_pages[0];
                call(
                    id,
                    &page.binding,
                    "page",
                    CONTEXT_INPUT,
                    json!({"provenance":page.provenance,"after":page.after,"budgetBytes":page.budget_bytes}),
                )
            }
            Stage::Direction => {
                let input = prompt::direction(self)?;
                call(id, &self.config.direction, "choose", DIRECTION_INPUT, input)
            }
            Stage::Inference => {
                let messages = prompt::messages(self)?;
                let mut input = json!({"modelChoice":self.config.model_choice,"maxOutputTokens":null,"responseSchema":prompt::response_schema(self.structured_reply)});
                input["messages"] = messages;
                if self.config.preset.is_some() {
                    input["presetRevision"] = self.preset_revision.clone();
                }
                call(
                    id,
                    &self.config.inference,
                    "generate",
                    INFERENCE_INPUT,
                    input,
                )
            }
            Stage::Perspective => call(
                id,
                &self.config.introductions.as_ref().unwrap().perspective,
                intro::PERSPECTIVE,
                intro::VIEW_INPUT,
                json!({"subject":self.selection.as_ref().unwrap().subject,"contextRefs":self.capture.as_ref().unwrap().context_refs.items}),
            ),
            Stage::Revalidate => return self.validation_barrier(),
            Stage::Publish => {
                let selection = self.selection.as_ref().unwrap();
                let mut attribution = selection.attribution.clone();
                for c in self.context.iter().flat_map(|source| &source.contributions) {
                    if c.schema == "rintawa.context.narrator@1" && self.narrator_active() {
                        if !attribution.is_object() {
                            attribution = json!({});
                        }
                        attribution["generatedBy"] = json!({"narratorId":c.value["narratorId"],"revision":c.value["revision"]});
                    }
                }
                let mut input = json!({
                    "capture": self.capture.as_ref().unwrap().capture,
                    "subject": selection.subject, "attribution": attribution,
                    "text": self.answer, "interrupted": self.interrupted
                });
                if let Some(expression) = &self.expression {
                    input["expression"] = json!(expression);
                }
                let (operation, schema) = if self.config.character_expressions {
                    (
                        rintawa_character_expression::OPERATION,
                        rintawa_character_expression::INPUT,
                    )
                } else {
                    ("finalize", OUTPUT_INPUT)
                };
                call(id, &self.config.output, operation, schema, input)
            }
            Stage::Done => {
                return Ok(x::Next::Finish {
                    schema: "rintawa.narrative.result@1".into(),
                    value: json!({"outputs":self.outputs,"omitted":self.omitted,"interrupted":self.interrupted}),
                });
            }
            _ => return Err("invalid-policy-state"),
        };
        self.sequence += 1;
        Ok(x::Next::Calls {
            calls: vec![planned],
        })
    }
    fn history_budget(&self) -> usize {
        if self.config.preset.is_none() {
            return 0;
        }
        let budget = if self.context_tokens == 0 {
            usize::MAX
        } else {
            usize::try_from(
                self.context_tokens
                    .saturating_sub(self.response_tokens)
                    .saturating_mul(6),
            )
            .unwrap_or(usize::MAX)
        };
        budget
            .min(crate::preset::MAX_HISTORY_BYTES.saturating_sub(64 * 1024))
            .min(self.history_available.saturating_sub(64 * 1024))
    }
    fn history_reserve(&self) -> u32 {
        // Leave room for each context call/revalidation, direction and publication.
        (self.config.context.len() as u32)
            .saturating_mul(2)
            .saturating_add(16)
    }
    fn pages(&mut self) -> Result<x::Next, &'static str> {
        let c = self.capture.as_ref().unwrap();
        self.stage = if c.subjects.next.is_some() {
            Stage::PageSubjects
        } else if c.context_refs.next.is_some() {
            Stage::PageRefs
        } else if c.history.next.is_some()
            && self.history_budget() > self.history_bytes
            && self.steps_left > self.history_reserve()
        {
            Stage::PageHistory
        } else {
            if c.history.next.is_some() {
                self.omit("history", "history-budget-exhausted");
            }
            return self.plan_context(Phase::Candidates);
        };
        self.plan()
    }
    fn recapture(&mut self) {
        if let Some(speaker) = self.speakers.front() {
            self.requested_subject = Some(speaker.item_id);
        }
        self.capture = None;
        self.context.clear();
        self.eligible = None;
        self.narration = None;
        self.pending_lines.clear();
        self.labels.clear();
        self.related_refs.clear();
        self.reference_pages.clear();
        self.required_captures.clear();
        self.context_cursor = 0;
        self.selection = None;
        self.after_entry_id = None;
        self.discovery_enabled = false;
        self.answer = None;
        self.expression = None;
        self.structured_reply = false;
        self.stage = Stage::Capture;
    }
    fn advance(&mut self, results: &[x::CallResult], stop: bool) -> Result<x::Next, &'static str> {
        if stop && self.preflight {
            self.stage = Stage::Done;
            return self.plan();
        }
        if stop
            && !matches!(
                self.stage,
                Stage::Inference | Stage::ReviewEncounter | Stage::Revalidate | Stage::Publish
            )
        {
            self.stage = Stage::Done;
            return self.plan();
        }
        if !matches!(
            self.stage,
            Stage::CandidatesContext
                | Stage::ReferencesContext
                | Stage::ReferencePage
                | Stage::DirectionContext
                | Stage::OutputContext
                | Stage::Inference
                | Stage::ReviewEncounter
                | Stage::Revalidate
                | Stage::Done
        ) {
            let r = self.single(results)?;
            if r.status != x::Status::Completed {
                return Ok(x::Next::Fail {
                    code: r
                        .error
                        .as_ref()
                        .map(|e| e.code.clone())
                        .unwrap_or_else(|| "required-call-failed".into()),
                });
            }
        }
        match self.stage {
            Stage::CheckOutput => {
                let result = self.single(results)?;
                if !ok_result(result, OUTPUT)?.is_null() || !result.receipt.is_null() {
                    return Err("invalid-policy-results");
                }
                self.stage = if self.config.preset.is_some() {
                    Stage::Preset
                } else {
                    Stage::Capture
                };
            }
            Stage::Preset => {
                let v = ok_result(self.single(results)?, "rintawa.inference.preset@1")?;
                let (preset, revision, context, response) = crate::preset::validate(v)?;
                self.context_tokens = context;
                self.response_tokens = response;
                self.preset = preset;
                self.preset_revision = revision;
                self.stage = Stage::Capture;
            }
            Stage::Capture => {
                let c: Capture = parse(ok_result(self.single(results)?, SOURCE)?)?;
                validate_page(&c.subjects)?;
                validate_page(&c.context_refs)?;
                validate_page(&c.history)?;
                self.history_bytes = serde_json::to_vec(&c.history.items)
                    .map_err(|_| "invalid-history")?
                    .len();
                self.older_history.clear();
                self.history_cursors.clear();
                if let Some(cursor) = &c.history.next {
                    self.history_cursors.insert(cursor.clone());
                }
                for row in &c.history.items {
                    prompt::HistoryRow::parse(row)?;
                }
                self.capture = Some(c);
                self.request = Value::Null;
                return self.pages();
            }
            Stage::PageSubjects | Stage::PageRefs | Stage::PageHistory => {
                let result = self.single(results)?.clone();
                let value = ok_result(&result, SOURCE)?;
                let c = self.capture.as_mut().unwrap();
                match self.stage {
                    Stage::PageSubjects => merge_page(
                        &mut c.subjects,
                        x::codec::canonical_uuid_page(value.clone())
                            .map_err(|_| "invalid-source-page")?,
                    )?,
                    Stage::PageRefs => merge_page(
                        &mut c.context_refs,
                        x::codec::canonical_uuid_page(value.clone())
                            .map_err(|_| "invalid-source-page")?,
                    )?,
                    _ => {
                        let new: Page<Value> = parse(value)?;
                        validate_page(&new)?;
                        if new
                            .next
                            .as_ref()
                            .is_some_and(|cursor| !self.history_cursors.insert(cursor.clone()))
                        {
                            return Err("invalid-source-page");
                        }
                        self.history_bytes = self.history_bytes.saturating_add(
                            serde_json::to_vec(&new.items)
                                .map_err(|_| "invalid-history")?
                                .len(),
                        );
                        self.older_history.push(std::rc::Rc::new(
                            new.items
                                .iter()
                                .map(prompt::HistoryRow::parse)
                                .collect::<Result<_, _>>()?,
                        ));
                        c.history.next = new.next;
                    }
                }
                if x::encode(&self.capture)?.len() > 60 * 1024 {
                    return Err("source-budget-exhausted");
                }
                return self.pages();
            }
            Stage::CandidatesContext => {
                if let Err(code) = self.contexts(Phase::Candidates, results) {
                    return Ok(x::Next::Fail {
                        code: self.failure.take().unwrap_or_else(|| code.into()),
                    });
                }
                return self.plan_context(Phase::Candidates);
            }
            Stage::ReferencesContext => {
                if let Err(code) = self.contexts(Phase::References, results) {
                    return Ok(x::Next::Fail {
                        code: self.failure.take().unwrap_or_else(|| code.into()),
                    });
                }
                return self.plan_context(Phase::References);
            }
            Stage::ReferencePage => {
                let result = self.single(results)?.clone();
                let cursor = self.reference_pages.remove(0);
                let accepted = (|| {
                    let collection = parse::<Collection>(ok_result(&result, CONTEXT)?)?;
                    let mut candidate = self.clone();
                    candidate.reference_page(&cursor, &collection)?;
                    Ok::<_, &'static str>(candidate)
                })();
                match accepted {
                    Ok(candidate) => *self = candidate,
                    Err(reason) if !cursor.required => {
                        self.omit(
                            &cursor.binding,
                            result
                                .error
                                .as_ref()
                                .map(|e| e.code.as_str())
                                .unwrap_or(reason),
                        );
                        self.reference_pages.retain(|p| p.binding != cursor.binding);
                    }
                    Err(reason) => {
                        return Ok(x::Next::Fail {
                            code: result
                                .error
                                .map(|e| e.code)
                                .unwrap_or_else(|| reason.into()),
                        });
                    }
                }
                if !self.reference_pages.is_empty() {
                    return self.plan();
                }
                if cursor.schema == "rintawa.context.candidates@1" {
                    return self.plan_context(Phase::References);
                }
                if !self.config.allow_unattributed
                    && self
                        .eligible
                        .as_ref()
                        .unwrap_or(&self.capture.as_ref().unwrap().subjects.items)
                        .is_empty()
                {
                    return Ok(x::Next::Fail {
                        code: "no-eligible-subject".into(),
                    });
                }
                return self.plan_context(Phase::Direction);
            }
            Stage::DirectionContext => {
                if let Err(code) = self.contexts(Phase::Direction, results) {
                    return Ok(x::Next::Fail {
                        code: self.failure.take().unwrap_or_else(|| code.into()),
                    });
                }
                return self.plan_context(Phase::Direction);
            }
            Stage::Direction => {
                let result = self.single(results)?;
                if result.status != x::Status::Completed {
                    return Ok(x::Next::Fail {
                        code: result
                            .error
                            .as_ref()
                            .map(|e| e.code.clone())
                            .unwrap_or_else(|| "required-call-failed".into()),
                    });
                }
                let mut s: Selection = parse(ok_result(result, DIRECTION)?)?;
                if s.finish && s.continue_after_reply {
                    return Err("invalid-selection");
                }
                if s.finish || stop {
                    self.stage = Stage::Done
                } else {
                    if (!self.config.allow_unattributed && s.subject.is_none())
                        || s.instruction.len() > 2048
                        || s.subject
                            .is_some_and(|id| !self.direction_subjects().contains(&id))
                    {
                        return Err("invalid-selection");
                    }
                    if let Some(label) = s.subject.and_then(|id| self.labels.get(&id)) {
                        s.attribution = json!({"label":label});
                    }
                    let perspective = self.config.introductions.is_some() && s.subject.is_some();
                    self.selection = Some(s);
                    self.context.retain(|source| {
                        matches!(
                            source.binding.phase,
                            Phase::Candidates | Phase::References | Phase::Direction
                        )
                    });
                    if perspective {
                        self.stage = Stage::Perspective;
                    } else {
                        return self.plan_context(Phase::Output);
                    }
                }
            }
            Stage::Perspective => {
                let view: intro::Perspective =
                    parse(ok_result(self.single(results)?, intro::VIEW_OUTPUT)?)?;
                self.discovery_enabled = view.enabled;
                if let Some(after) = view.after_entry_id {
                    self.after_entry_id = Some(after);
                    self.capture.as_mut().unwrap().history.items.retain(|row| {
                        row["role"] == "data"
                            || row["entryId"]
                                .as_str()
                                .and_then(|id| id.parse::<uuid::Uuid>().ok())
                                .is_some_and(|id| id > after)
                    });
                    // A router sees the whole scene. Its free-text focus could
                    // repeat information from before this actor arrived.
                    self.selection.as_mut().unwrap().instruction =
                        "Respond to the latest visible event.".into();
                }
                return self.plan_context(Phase::Output);
            }
            Stage::OutputContext => {
                if let Err(code) = self.contexts(Phase::Output, results) {
                    return Ok(x::Next::Fail {
                        code: self.failure.take().unwrap_or_else(|| code.into()),
                    });
                }
                if stop {
                    self.stage = Stage::Done
                } else {
                    return self.plan_context(Phase::Output);
                }
            }
            Stage::Inference => {
                let result = self.single(results)?;
                if result.output_schema != INFERENCE {
                    return Err("unsupported-schema");
                }
                let text = result.value["text"].as_str().unwrap_or("");
                let decoded;
                let text = if self.structured_reply {
                    if stop || result.status != x::Status::Completed {
                        return Ok(x::Next::Fail {
                            code: if stop {
                                "cancelled".into()
                            } else {
                                result
                                    .error
                                    .as_ref()
                                    .map(|e| e.code.clone())
                                    .unwrap_or_else(|| "inference-interrupted".into())
                            },
                        });
                    }
                    decoded = match prompt::decode_reply(self, text) {
                        Ok(reply) => reply,
                        Err(code) => return Ok(x::Next::Fail { code: code.into() }),
                    };
                    self.expression = decoded.1;
                    decoded.0.as_str()
                } else {
                    text
                };
                // A leading [Name](speak) is a narrative link, not a
                // bracketed header impersonating another selected speaker.
                let cleaned;
                let text = if let Some(config) = self.narrator_introductions() {
                    let (plain, proposals) = config.extract(text);
                    self.proposals = proposals;
                    cleaned = plain;
                    cleaned.as_str()
                } else {
                    text
                };
                let text = match prompt::response_text(
                    self,
                    text,
                    stop || result.status != x::Status::Completed,
                ) {
                    Ok(text) => text,
                    Err(code) => return Ok(x::Next::Fail { code: code.into() }),
                };
                let joined;
                let text = if let Some(prefix) = self.response_prefix.take() {
                    if text.trim().is_empty() || text == prefix {
                        return Ok(x::Next::Fail {
                            code: "empty-answer".into(),
                        });
                    }
                    joined = prompt::join_response(prefix, text);
                    joined.as_str()
                } else {
                    text
                };
                if serde_json::to_vec(text)
                    .map_err(|_| "invalid-answer")?
                    .len()
                    > 44 * 1024
                {
                    return Err("answer-too-large");
                }
                if text.trim().is_empty() {
                    return Ok(x::Next::Fail {
                        code: if stop {
                            "cancelled".into()
                        } else {
                            result
                                .error
                                .as_ref()
                                .map(|e| e.code.clone())
                                .unwrap_or_else(|| "empty-answer".into())
                        },
                    });
                }
                if self.classic() {
                    if let Err(code) = self.split_response(text) {
                        return Ok(x::Next::Fail { code: code.into() });
                    }
                    self.take_line()?;
                } else {
                    self.answer = Some(text.into());
                }
                self.interrupted = stop || result.status != x::Status::Completed;
                if self.interrupted && !stop {
                    self.failure = Some(
                        result
                            .error
                            .as_ref()
                            .map(|e| e.code.clone())
                            .unwrap_or_else(|| "inference-interrupted".into()),
                    );
                }
                if let Some(input) = self.encounter_review() {
                    let planned = call(
                        format!("step-{}", self.sequence),
                        &self.config.inference,
                        "generate",
                        INFERENCE_INPUT,
                        input,
                    );
                    self.sequence += 1;
                    self.stage = Stage::ReviewEncounter;
                    return Ok(x::Next::Calls {
                        calls: vec![planned],
                    });
                }
                self.stage = Stage::Revalidate;
            }
            Stage::ReviewEncounter => {
                let result = self.single(results)?;
                if result.output_schema != INFERENCE {
                    return Err("unsupported-schema");
                }
                if stop {
                    // Preserve the visible draft, just as when stopping its stream.
                    // A cancelled review must never initiate world effects.
                    self.interrupted = true;
                } else if result.status != x::Status::Completed
                    || self
                        .apply_review(result.value["text"].as_str().unwrap_or(""))
                        .is_err()
                {
                    self.omit("introductions", "review-unavailable");
                }
                self.stage = Stage::Revalidate;
            }
            Stage::Revalidate => {
                if self.planned_count == 0 || results.len() != self.planned_count {
                    return Err("invalid-policy-results");
                }
                for (i, result) in results.iter().enumerate() {
                    let expected_id = if i == 0 {
                        format!("step-{}", self.sequence - 1)
                    } else {
                        format!("step-{}-{i}", self.sequence - 1)
                    };
                    let schema = if self.context_cursor + i == 0 {
                        SOURCE
                    } else {
                        CONTEXT
                    };
                    if result.id != expected_id || result.output_schema != schema {
                        return Err("invalid-policy-results");
                    }
                    if result.status != x::Status::Completed {
                        return Ok(x::Next::Fail {
                            code: result
                                .error
                                .as_ref()
                                .map(|e| e.code.clone())
                                .unwrap_or_else(|| "required-call-failed".into()),
                        });
                    }
                    if result.value != json!({"valid":true}) || !result.receipt.is_null() {
                        return Err("stale-context");
                    }
                }
                self.context_cursor += self.planned_count;
                self.planned_count = 0;
                if self.context_cursor > self.required_captures.len() {
                    self.context_cursor = 0;
                    self.stage = if self.preflight {
                        self.preflight = false;
                        Stage::Inference
                    } else {
                        Stage::Publish
                    };
                }
            }
            Stage::Publish => {
                let result = self.single(results)?;
                let value = ok_result(result, OUTPUT)?;
                // The destination owner returns a NEW opaque capture only after its
                // guarded write commits. No refreshing of stale preconditions here.
                let next = value.get("capture").cloned();
                self.outputs += 1;
                if self.interrupted && !stop {
                    return Ok(x::Next::Fail {
                        code: self
                            .failure
                            .take()
                            .unwrap_or_else(|| "inference-interrupted".into()),
                    });
                }
                if stop || self.interrupted {
                    self.stage = Stage::Done;
                } else if self.classic() {
                    if self.pending_lines.is_empty() {
                        self.stage = Stage::Done;
                    } else {
                        self.capture.as_mut().unwrap().capture =
                            next.filter(|n| !n.is_null()).ok_or("invalid-capture")?;
                        self.take_line()?;
                        self.expression = None;
                        self.stage = Stage::Revalidate;
                    }
                } else if !self.proposals.is_empty() {
                    let binding = &self.config.introductions.as_ref().unwrap().binding;
                    let input = json!({"conversationId":value["conversationId"],"entryId":value["entryId"],
                        "messageId":value["messageId"],"proposals":self.proposals});
                    let planned = call(
                        format!("step-{}", self.sequence),
                        binding,
                        intro::OPERATION,
                        intro::INPUT,
                        input,
                    );
                    self.sequence += 1;
                    self.request = json!({"capture":next});
                    self.stage = Stage::Introduce;
                    return Ok(x::Next::Calls {
                        calls: vec![planned],
                    });
                } else {
                    let handoff = self.speakers.pop_front().is_some();
                    if let Some(target) = self.exchange_recipient() {
                        self.speakers.push_back(target);
                    }
                    let again = !self.speakers.is_empty()
                        || (!handoff
                            && self
                                .selection
                                .as_ref()
                                .is_some_and(|s| s.continue_after_reply));
                    if let Some(next) =
                        next.filter(|_| again && self.outputs < self.config.max_outputs)
                    {
                        self.request = json!({"capture":next});
                        self.recapture();
                    } else {
                        self.stage = Stage::Done;
                    }
                }
            }
            Stage::Introduce => {
                let result = self.single(results)?;
                let value = ok_result(result, intro::OUTPUT)?;
                self.resolve_speakers(parse(&value["speakers"])?)?;
                if let Some(error) = value["error"].as_str().filter(|e| x::identifier(e)) {
                    let binding = self.config.introductions.as_ref().unwrap().binding.clone();
                    self.omit(&binding, error);
                }
                self.proposals.clear();
                if (!self.speakers.is_empty()
                    || self
                        .selection
                        .as_ref()
                        .is_some_and(|s| s.continue_after_reply))
                    && self.outputs < self.config.max_outputs
                    && !self.request["capture"].is_null()
                {
                    self.recapture();
                } else {
                    self.stage = Stage::Done;
                }
            }
            Stage::Done => return Err("invalid-policy-results"),
        }
        self.plan()
    }
}
fn validate_page<T>(page: &Page<T>) -> Result<(), &'static str> {
    if page.items.len() > 32
        || page
            .next
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.len() > 256)
    {
        Err("invalid-source-page")
    } else {
        Ok(())
    }
}
fn merge_page<T: Serialize>(old: &mut Page<T>, new: Page<T>) -> Result<(), &'static str> {
    validate_page(&new)?;
    if new.next == old.next {
        return Err("source-budget-exhausted");
    }
    old.items.extend(new.items);
    old.next = new.next;
    Ok(())
}
mod session;
pub use session::Policy;
#[path = "../../narrative-direction/src/prompt.rs"]
mod direction_prompt;
mod preset;
mod prompt;

#[cfg(test)]
mod tests;
#[cfg(target_arch = "wasm32")]
mod wasm;
