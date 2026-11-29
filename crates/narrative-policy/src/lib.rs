//! Dataflow policy over opaque captures and generic, owner-produced facts.
//! No domain API calls, domain DTOs, package identities, or persistent state.
use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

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
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum Phase {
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
    pub output: String,
    /// AI owner validates this opaque choice. Never an endpoint or API key.
    pub model_choice: Value,
    pub max_outputs: u32,
    /// Destination/UI chooses whether a response may have no selected subject.
    #[serde(default)]
    pub allow_unattributed: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub config: Config,
    pub request: Value,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Stage {
    Capture,
    PageSubjects,
    PageRefs,
    PageHistory,
    ReferencesContext,
    ReferencePage,
    DirectionContext,
    Direction,
    OutputContext,
    Inference,
    Revalidate,
    RevalidateContext,
    Publish,
    Done,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
struct ReferenceCursor {
    binding: String,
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
    config: Config,
    request: Value,
    capture: Option<Capture>,
    stage: Stage,
    sequence: u32,
    outputs: u32,
    context: Vec<ContextSource>,
    omitted: Vec<String>,
    selection: Option<Selection>,
    answer: Option<String>,
    interrupted: bool,
    failure: Option<String>,
    eligible: Option<Vec<uuid::Uuid>>,
    related_refs: Vec<uuid::Uuid>,
    reference_pages: Vec<ReferenceCursor>,
    context_cursor: usize,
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
        if x::encode(c)?.len() > 56 * 1024 {
            return Err("invalid-policy-config");
        }
        if c.max_outputs == 0
            || c.max_outputs > 4
            || c.context.len() > 64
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
            {
                return Err("invalid-policy-config");
            }
        }
        Ok(Self {
            config: input.config,
            request: input.request,
            capture: None,
            stage: Stage::Capture,
            sequence: 0,
            outputs: 0,
            context: vec![],
            omitted: vec![],
            selection: None,
            answer: None,
            interrupted: false,
            failure: None,
            eligible: None,
            related_refs: vec![],
            reference_pages: vec![],
            context_cursor: 0,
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
        for c in &collection.contributions {
            if !x::identifier(&c.id) || !ids.insert(&c.id) {
                return Err("invalid-contribution-id");
            }
            if x::decimal(&c.revision).is_none() {
                return Err("invalid-contribution-revision");
            }
            match c.schema.as_str() {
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
        if b.phase == Phase::References {
            self.reference_collection(b, &collection)?;
        }
        if x::encode(&self.related_refs)?.len() > 56 * 1024 {
            return Err("references-budget-exhausted");
        }

        let mut facts = collection
            .contributions
            .into_iter()
            .filter(|c| c.schema == "rintawa.context.facts@1")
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
    fn contexts(&mut self, phase: Phase, results: &[x::CallResult]) -> Result<(), &'static str> {
        let bindings = self
            .config
            .context
            .iter()
            .filter(|b| b.phase == phase)
            .skip(self.context_cursor)
            .take(1)
            .cloned()
            .collect::<Vec<_>>();
        if bindings.len() != results.len() {
            return Err("invalid-policy-results");
        }
        for (index, (b, result)) in bindings.iter().zip(results).enumerate() {
            if result.id != format!("step-{}-{index}", self.sequence - 1) {
                return Err("invalid-policy-results");
            }
            // The bounded state copy stages all structural/factual changes. A
            // later invalid record cannot leave an eligibility/ref/fact prefix.
            let accepted = (|| {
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
                    || ids
                        .iter()
                        .any(|id| !self.capture.as_ref().unwrap().subjects.items.contains(id))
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
        if c.schema != "rintawa.context.references@1"
            || c.provenance != cursor.provenance
            || c.id != cursor.local_id
            || c.revision != cursor.revision
        {
            return Err("invalid-reference-page");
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
        let subjects = if phase == Phase::Output {
            self.selection
                .as_ref()
                .and_then(|s| s.subject)
                .into_iter()
                .collect::<Vec<_>>()
        } else {
            self.eligible
                .clone()
                .unwrap_or_else(|| source.subjects.items.clone())
        };
        json!({"capture":if b.projection.capture{source.capture.clone()}else{Value::Null},
            "subjects":if b.projection.subjects{subjects}else{vec![]},
            "contextRefs":({let mut refs=if b.projection.context_refs{source.context_refs.items.clone()}else{vec![]};if b.projection.related_refs{for id in &self.related_refs{if !refs.contains(id){refs.push(*id)}}}refs}),
            "query":if b.projection.history{json!(source.history.items)}else{Value::Null},"budgetBytes":b.budget_bytes})
    }
    fn plan_context(&mut self, phase: Phase) -> Result<x::Next, &'static str> {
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
        let calls = self
            .config
            .context
            .iter()
            .filter(|b| b.phase == phase)
            .skip(self.context_cursor)
            .take(1)
            .enumerate()
            .map(|(i, b)| {
                call(
                    format!("step-{}-{i}", self.sequence),
                    &b.binding,
                    "collect",
                    CONTEXT_INPUT,
                    self.projected(b, phase),
                )
            })
            .collect::<Vec<_>>();
        if calls.is_empty() {
            self.context_cursor = 0;
            self.stage = match phase {
                Phase::References => {
                    if !self.reference_pages.is_empty() {
                        Stage::ReferencePage
                    } else {
                        return self.plan_context(Phase::Direction);
                    }
                }
                Phase::Direction => Stage::Direction,
                Phase::Output => Stage::Inference,
            };
            return self.plan();
        }
        self.stage = match phase {
            Phase::References => Stage::ReferencesContext,
            Phase::Direction => Stage::DirectionContext,
            Phase::Output => Stage::OutputContext,
        };
        self.sequence += 1;
        Ok(x::Next::Calls { calls })
    }
    fn plan(&mut self) -> Result<x::Next, &'static str> {
        let id = format!("step-{}", self.sequence);
        let planned = match self.stage {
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
                    json!({"provenance":page.provenance,"after":page.after}),
                )
            }
            Stage::Direction => {
                let input = prompt::direction(self)?;
                call(id, &self.config.direction, "choose", DIRECTION_INPUT, input)
            }
            Stage::Inference => {
                let messages = prompt::messages(self)?;
                call(
                    id,
                    &self.config.inference,
                    "generate",
                    INFERENCE_INPUT,
                    json!({"messages":messages,"modelChoice":self.config.model_choice}),
                )
            }
            Stage::Revalidate => call(
                id,
                &self.config.source,
                "revalidate",
                SOURCE_INPUT,
                json!({"capture":self.capture.as_ref().unwrap().capture}),
            ),
            Stage::RevalidateContext => {
                let (binding, projection, contributions) =
                    &self.required_captures[self.context_cursor];
                call(
                    id,
                    &binding.binding,
                    "revalidate",
                    CONTEXT_INPUT,
                    json!({"projection":projection,"captures":contributions.iter().map(|c|json!({"id":c.id,"provenance":c.provenance,"revision":c.revision})).collect::<Vec<_>>()}),
                )
            }
            Stage::Publish => call(
                id,
                &self.config.output,
                "finalize",
                OUTPUT_INPUT,
                json!({"capture":self.capture.as_ref().unwrap().capture,"subject":self.selection.as_ref().unwrap().subject,"attribution":self.selection.as_ref().unwrap().attribution,"text":self.answer,"interrupted":self.interrupted}),
            ),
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
    fn pages(&mut self) -> Result<x::Next, &'static str> {
        let c = self.capture.as_ref().unwrap();
        self.stage = if c.subjects.next.is_some() {
            Stage::PageSubjects
        } else if c.context_refs.next.is_some() {
            Stage::PageRefs
        } else if c.history.next.is_some() {
            Stage::PageHistory
        } else {
            return self.plan_context(Phase::References);
        };
        self.plan()
    }
    fn advance(&mut self, results: &[x::CallResult], stop: bool) -> Result<x::Next, &'static str> {
        if stop
            && !matches!(
                self.stage,
                Stage::Inference | Stage::Revalidate | Stage::RevalidateContext | Stage::Publish
            )
        {
            self.stage = Stage::Done;
            return self.plan();
        }
        if !matches!(
            self.stage,
            Stage::ReferencesContext
                | Stage::ReferencePage
                | Stage::DirectionContext
                | Stage::OutputContext
                | Stage::Inference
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
            Stage::Capture => {
                let c: Capture = parse(ok_result(self.single(results)?, SOURCE)?)?;
                validate_page(&c.subjects)?;
                validate_page(&c.context_refs)?;
                validate_page(&c.history)?;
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
                    _ => merge_page(&mut c.history, parse(value)?)?,
                }
                if x::encode(&self.capture)?.len() > 60 * 1024 {
                    return Err("source-budget-exhausted");
                }
                return self.pages();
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
                let s: Selection = parse(ok_result(self.single(results)?, DIRECTION)?)?;
                if s.finish || stop {
                    self.stage = Stage::Done
                } else {
                    if (!self.config.allow_unattributed && s.subject.is_none())
                        || s.instruction.len() > 2048
                        || s.subject.is_some_and(|id| {
                            !self
                                .eligible
                                .as_ref()
                                .unwrap_or(&self.capture.as_ref().unwrap().subjects.items)
                                .contains(&id)
                        })
                    {
                        return Err("invalid-selection");
                    }
                    self.selection = Some(s);
                    self.context
                        .retain(|source| source.binding.phase == Phase::References);
                    return self.plan_context(Phase::Output);
                }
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
                if text.len() > 16 * 1024 {
                    return Err("answer-too-large");
                }
                if text.trim().is_empty() {
                    return Err(if stop {
                        "cancelled"
                    } else {
                        "inference-failed"
                    });
                }
                self.answer = Some(text.into());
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
                self.stage = Stage::Revalidate;
            }
            Stage::Revalidate => {
                if ok_result(self.single(results)?, SOURCE)? != &json!({"valid":true}) {
                    return Err("stale-context");
                }
                self.context_cursor = 0;
                self.stage = if self.required_captures.is_empty() {
                    Stage::Publish
                } else {
                    Stage::RevalidateContext
                };
            }
            Stage::RevalidateContext => {
                if ok_result(self.single(results)?, CONTEXT)? != &json!({"valid":true}) {
                    return Err("stale-context");
                }
                self.context_cursor += 1;
                if self.context_cursor == self.required_captures.len() {
                    self.context_cursor = 0;
                    self.stage = Stage::Publish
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
                if let Some(next) = next.filter(|_| {
                    !stop && !self.interrupted && self.outputs < self.config.max_outputs
                }) {
                    self.capture = None;
                    self.context.clear();
                    self.eligible = None;
                    self.related_refs.clear();
                    self.reference_pages.clear();
                    self.required_captures.clear();
                    self.context_cursor = 0;
                    self.selection = None;
                    self.answer = None;
                    self.request = json!({"capture":next});
                    self.stage = Stage::Capture;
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
mod prompt;

#[cfg(test)]
mod tests;
#[cfg(target_arch = "wasm32")]
mod wasm;
