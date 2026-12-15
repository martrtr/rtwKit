//! Bounded execution. Domain payloads are opaque; only configured bindings can run.
use rintawa_execution_contracts as x;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use uuid::Uuid;

/// Captured same-scope target, including its activation. Never persisted.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Target {
    pub binding: x::Binding,
    pub activation: u64,
}
impl Target {
    fn same_owner(&self, other: &Self) -> bool {
        self.activation == other.activation
            && self.binding.instance_id == other.binding.instance_id
            && self.binding.component_id == other.binding.component_id
    }
}
pub trait Port {
    fn now(&self) -> u64;
    fn profile_revision(&self, id: Uuid) -> Result<String, &'static str>;
    fn live(&self, target: &Target) -> bool;
    fn begin(&mut self, target: &Target, payload: &[u8]) -> Result<u64, &'static str>;
    fn poll(&mut self, target: &Target, handle: u64) -> Result<Option<Value>, &'static str>;
    fn close(&mut self, handle: u64);
}
#[derive(Clone, Copy)]
enum QueryKind {
    Describe,
    Invoke,
    Status,
    Cancel,
    Release,
}
// Count the same canonical JSON bytes without allocating a temporary Vec.
fn encoded_len<T: serde::Serialize>(value: &T) -> usize {
    struct Counter(usize);
    impl std::io::Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter(0);
    serde_json::to_writer(&mut counter, value).expect("retained value serializes");
    counter.0
}
fn fixed_run_bytes(
    profile: &x::Profile,
    policy: &Target,
    targets: &BTreeMap<String, Target>,
    input_schema: &str,
) -> usize {
    encoded_len(profile) + encoded_len(policy) + encoded_len(targets) + input_schema.len()
}
fn fixed_call_bytes(plan: &x::PlannedCall, binding: &x::CallBinding, target: &Target) -> usize {
    encoded_len(plan) + encoded_len(binding) + encoded_len(target)
}
struct Call {
    fixed_bytes: usize,
    plan: x::PlannedCall,
    binding: x::CallBinding,
    target: Target,
    query: Option<(u64, QueryKind)>,
    described: bool,
    check_only: bool,
    invoked: bool,
    token: Option<String>,
    cursor: Option<String>,
    cancel_sent: bool,
    cancel_cursor: Option<String>,
    terminal_at_stop: bool,
    cancel_recheck: bool,
    result: Option<x::CallResult>,
    released: bool,
    receipt_saved: bool,
}
pub struct Run {
    fixed_bytes: usize,
    id: Uuid,
    profile_id: Uuid,
    profile: x::Profile,
    policy: Target,
    targets: BTreeMap<String, Target>,
    // Each bit attests one configured operation, from a validated descriptor
    // on the exact immutable target of this run. Never caches admission.
    described_operations: Vec<u32>,
    input_schema: String,
    input: Value,
    continuation: Value,
    sequence: u32,
    query: Option<u64>,
    calls: Vec<Call>,
    results: Vec<x::CallResult>,
    used: BTreeSet<String>,
    receipts: Vec<Value>,
    progress: VecDeque<x::Progress>,
    progress_sequence: u64,
    progress_floor: u64,
    deadline: u64,
    stop_requested: bool,
    released: bool,
    uncertain: bool,
    terminal: Option<x::Report>,
    failure: Option<&'static str>,
    policy_touched: bool,
    policy_cleanup_done: bool,
    policy_cleanup_query: Option<u64>,
    policy_cleanup_deadline: Option<u64>,
}
impl Run {
    pub fn new(
        id: Uuid,
        profile_id: Uuid,
        profile: x::Profile,
        policy: Target,
        targets: BTreeMap<String, Target>,
        typed_input: (String, Value),
        now: u64,
    ) -> Result<Self, &'static str> {
        let (input_schema, input) = typed_input;
        profile.validate()?;
        if !x::schema(&input_schema) {
            return Err("unsupported-schema");
        }
        x::encode(&input)?;
        let deadline = now
            .checked_add(u64::from(profile.limits.deadline_millis))
            .ok_or("invalid-deadline")?;
        let run = Self {
            fixed_bytes: fixed_run_bytes(&profile, &policy, &targets, &input_schema),
            id,
            profile_id,
            described_operations: vec![0; profile.bindings.len()],
            profile,
            policy,
            targets,
            input_schema,
            input,
            continuation: Value::Null,
            sequence: 0,
            query: None,
            calls: vec![],
            results: vec![],
            used: BTreeSet::new(),
            receipts: vec![],
            progress: VecDeque::new(),
            progress_sequence: 0,
            progress_floor: 0,
            deadline,
            stop_requested: false,
            released: false,
            uncertain: false,
            terminal: None,
            failure: None,
            policy_touched: false,
            policy_cleanup_done: false,
            policy_cleanup_query: None,
            policy_cleanup_deadline: None,
        };
        if run.memory() > run.profile.limits.retained_bytes as usize {
            return Err("retained-budget-exhausted");
        }
        Ok(run)
    }
    pub fn cancel(&mut self) {
        if !self.stop_requested {
            for call in &mut self.calls {
                call.cancel_cursor = call.cursor.clone();
                call.terminal_at_stop = call.result.is_some();
            }
        }
        self.stop_requested = true;
    }
    pub fn release(&mut self) {
        self.released = true;
        self.cancel();
    }
    pub fn deadline_millis(&self) -> u32 {
        self.profile.limits.deadline_millis
    }
    pub fn finished(&self) -> bool {
        self.terminal.is_some() && (!self.policy_touched || self.policy_cleanup_done)
    }
    pub fn report(&self, after: Option<&str>) -> Result<x::Report, &'static str> {
        let after = after
            .map(|s| x::decimal(s).ok_or("invalid-cursor"))
            .transpose()?;
        if after.is_some_and(|n| {
            n > self.progress_sequence
                || n < self.progress_floor
                    && !self
                        .receipts
                        .iter()
                        .any(|r| r["sequence"].as_str().and_then(x::decimal) == Some(n))
        }) {
            return Err("cursor-expired");
        }
        let mut report = self.terminal.clone().unwrap_or(x::Report {
            status: x::Status::Pending,
            progress: vec![],
            next: None,
            result: Value::Null,
            error: None,
        });
        let mut rows: Vec<x::Progress> = self
            .progress
            .iter()
            .cloned()
            .chain(self.receipts.iter().map(|r| x::Progress {
                sequence: r["sequence"].as_str().unwrap().into(),
                call_id: r["callId"].as_str().unwrap().into(),
                kind: "receipt".into(),
                schema: "rintawa.execution.receipt@1".into(),
                value: r.clone(),
            }))
            .filter(|p| after.is_none_or(|n| x::decimal(&p.sequence).unwrap() > n))
            .collect();
        rows.sort_by_key(|r| x::decimal(&r.sequence).unwrap());
        for row in &rows {
            if report.progress.len() >= 32 {
                break;
            }
            report.progress.push(row.clone());
            report.next = Some(row.sequence.clone());
            if !fits_report(&report) {
                report.progress.pop();
                // Terminal results must not starve retained receipts. The caller
                // obtains the result on the final page (or an empty cursor page).
                if report.progress.is_empty() && !report.result.is_null() {
                    report.result = Value::Null;
                    report.progress.push(row.clone());
                    if !fits_report(&report) {
                        return Err("progress-record-too-large");
                    }
                } else if report.progress.is_empty() {
                    return Err("progress-record-too-large");
                }
                report.next = report.progress.last().map(|p| p.sequence.clone());
                break;
            }
        }
        if !fits_report(&report) {
            return Err("message-too-large");
        }
        Ok(report)
    }
    fn memory(&self) -> usize {
        // Profile, target map, policy and per-call plans are immutable after
        // admission. Only changing retained values need to be measured again.
        self.fixed_bytes
            + encoded_len(&self.input)
            + encoded_len(&self.continuation)
            + self
                .calls
                .iter()
                .map(|c| {
                    c.fixed_bytes
                        + c.result.as_ref().map_or(0, encoded_len)
                        + c.token.as_ref().map_or(0, String::len)
                        + c.cursor.as_ref().map_or(0, String::len)
                })
                .sum::<usize>()
            + self.described_operations.capacity() * std::mem::size_of::<u32>()
            + encoded_len(&self.used)
            + encoded_len(&self.receipts)
            + encoded_len(&self.results)
            + encoded_len(&self.progress)
    }
    #[cfg(test)]
    fn refresh_fixed_bytes(&mut self) {
        self.fixed_bytes = fixed_run_bytes(
            &self.profile,
            &self.policy,
            &self.targets,
            &self.input_schema,
        );
    }
    fn capture_receipts(&mut self) {
        for call in &mut self.calls {
            if !call.check_only
                && !call.receipt_saved
                && call.binding.effect == x::Effect::Effect
                && call
                    .result
                    .as_ref()
                    .is_some_and(|r| r.status == x::Status::Completed || !r.receipt.is_null())
            {
                call.receipt_saved = true;
                let receipt = json!({"callId":call.plan.id,"binding":call.plan.binding,"receipt":call.result.as_ref().unwrap().receipt});
                let serialized = receipt.to_string();
                if serialized.len() <= 24 * 1024 {
                    self.progress_sequence += 1;
                    let mut receipt = receipt;
                    receipt["sequence"] = json!(self.progress_sequence.to_string());
                    self.receipts.push(receipt);
                } else {
                    // Fragment the JSON bytes as text at UTF-8 character boundaries.
                    // Small pieces also bound JSON escaping in the status envelope.
                    let mut pieces = Vec::new();
                    let mut piece = String::new();
                    for ch in serialized.chars() {
                        if piece.len() + ch.len_utf8() > 2048 {
                            pieces.push(std::mem::take(&mut piece));
                        }
                        piece.push(ch);
                    }
                    if !piece.is_empty() {
                        pieces.push(piece)
                    }
                    let count = pieces.len();
                    for (part, text) in pieces.into_iter().enumerate() {
                        self.progress_sequence += 1;
                        self.receipts.push(json!({"sequence":self.progress_sequence.to_string(),"callId":call.plan.id,"binding":call.plan.binding,"part":part,"parts":count,"encoding":"json-utf8","text":text}));
                    }
                }
            }
        }
    }
    fn receipt_count(&self) -> usize {
        self.receipts
            .iter()
            .filter_map(|r| r["callId"].as_str())
            .collect::<BTreeSet<_>>()
            .len()
    }
    fn outcome(&self) -> x::Outcome {
        if self.uncertain {
            x::Outcome::Unknown
        } else if !self.receipts.is_empty() {
            x::Outcome::Partial
        } else {
            x::Outcome::NotStarted
        }
    }
    fn finish(&mut self, status: x::Status, result: Value, error: Option<x::Failure>) {
        let mut report = x::Report {
            status,
            progress: vec![],
            next: None,
            result,
            error,
        };
        if !fits_report(&report) {
            let outcome = self.outcome();
            report = x::Report {
                status: if outcome == x::Outcome::NotStarted {
                    x::Status::Failed
                } else {
                    x::Status::Partial
                },
                progress: vec![],
                next: None,
                result: json!({"receiptCount":self.receipt_count()}),
                error: Some(x::Failure {
                    code: "result-too-large".into(),
                    outcome,
                }),
            };
        }
        // Only status data survives completion. Do not retain policy and domain
        // inputs after the lifecycle has ended.
        self.input = Value::Null;
        self.continuation = Value::Null;
        self.results.clear();
        self.calls.clear();
        self.described_operations = Vec::new();
        while self.memory() + serde_json::to_vec(&report).unwrap().len()
            > self.profile.limits.retained_bytes as usize
        {
            let Some(old) = self.progress.pop_front() else {
                let outcome = self.outcome();
                report = x::Report {
                    status: if outcome == x::Outcome::Unknown {
                        x::Status::Unknown
                    } else if outcome == x::Outcome::Partial {
                        x::Status::Partial
                    } else {
                        x::Status::Failed
                    },
                    progress: vec![],
                    next: None,
                    result: json!({"receiptCount":self.receipt_count()}),
                    error: Some(x::Failure {
                        code: "retained-budget-exhausted".into(),
                        outcome,
                    }),
                };
                break;
            };
            self.progress_floor = x::decimal(&old.sequence).unwrap();
        }
        self.terminal = Some(report);
    }
    fn fail(&mut self, code: &str) {
        let outcome = self.outcome();
        let status = match outcome {
            x::Outcome::Unknown => x::Status::Unknown,
            x::Outcome::Partial => x::Status::Partial,
            _ => {
                if self.stop_requested {
                    x::Status::Cancelled
                } else {
                    x::Status::Failed
                }
            }
        };
        self.finish(
            status,
            json!({"receiptCount":self.receipt_count()}),
            Some(x::Failure {
                code: code.into(),
                outcome,
            }),
        );
    }
    fn push_progress(
        &mut self,
        call: &str,
        rows: Vec<x::ProviderProgress>,
    ) -> Result<(), &'static str> {
        for row in rows {
            self.progress_sequence = self
                .progress_sequence
                .checked_add(1)
                .ok_or("progress-exhausted")?;
            self.progress.push_back(x::Progress {
                sequence: self.progress_sequence.to_string(),
                call_id: call.into(),
                kind: row.kind,
                schema: row.schema,
                value: row.value,
            });
            while encoded_len(&self.progress) > self.profile.limits.progress_bytes as usize
                || self.memory() > self.profile.limits.retained_bytes as usize
            {
                if let Some(old) = self.progress.pop_front() {
                    self.progress_floor = x::decimal(&old.sequence).unwrap();
                } else {
                    break;
                }
            }
        }
        if self.memory() > self.profile.limits.retained_bytes as usize {
            return Err("retained-budget-exhausted");
        }
        Ok(())
    }
    pub fn cleanup(&mut self, port: &mut impl Port) {
        if let Some(handle) = self.policy_cleanup_query.take() {
            port.close(handle)
        }
        if let Some(h) = self.query.take() {
            port.close(h)
        }
        for call in &mut self.calls {
            if let Some((h, _)) = call.query.take() {
                port.close(h)
            }
        }
    }
    fn check_run(&mut self, port: &mut impl Port) -> bool {
        if port.now() >= self.deadline {
            self.capture_receipts();
            self.uncertain |= self
                .calls
                .iter()
                .any(|c| c.binding.effect == x::Effect::Effect && c.invoked && c.result.is_none());
            self.cleanup(port);
            self.fail("deadline-exhausted");
            return false;
        }
        // Reserve bounded time within the original deadline for cancellation and
        // token release. The deadline is never extended by cleanup.
        let grace = u64::from(self.profile.limits.deadline_millis / 4).min(10000);
        if port.now() >= self.deadline.saturating_sub(grace) {
            self.failure = Some("deadline-exhausted");
            self.stop_requested = true;
        }
        match port.profile_revision(self.profile_id) {
            Ok(revision) if revision != self.profile.revision => {
                self.failure = Some("profile-changed");
                self.stop_requested = true;
            }
            Err(_) => {
                self.failure = Some("profile-unavailable");
                self.stop_requested = true;
            }
            _ => {}
        }
        if self.memory() > self.profile.limits.retained_bytes as usize {
            self.failure = Some("retained-budget-exhausted");
            self.stop_requested = true;
        }
        true
    }
    pub fn tick(&mut self, port: &mut impl Port) {
        if self.terminal.is_some() {
            self.drain_policy(port);
            return;
        }
        if !self.check_run(port) {
            return;
        }
        // A newly admitted policy query is never polled in this callback. A
        // *ready* policy reply can prepare calls immediately.
        if self.calls.is_empty() {
            if !self.tick_policy(port) {
                return;
            }
            if !self.check_run(port) {
                return;
            }
        }
        for index in 0..self.calls.len() {
            // Core accounts incoming requests by activated component, not by
            // binding/point. Same-owner calls wait for the previous release.
            if self.calls[index].released
                || self.calls[..index].iter().any(|previous| {
                    !previous.released && previous.target.same_owner(&self.calls[index].target)
                })
            {
                continue;
            }
            // A prior call may have changed retained state or the live
            // profile. Check the boundary before another admission.
            if index > 0 && self.calls[index].query.is_none() && !self.check_run(port) {
                return;
            }
            // At most two local steps: consume a ready reply then make the
            // next admission (or retire locally). Never poll the newly
            // admitted handle or reattempt transient backpressure here.
            if self.tick_call(index, port) {
                self.capture_receipts();
                if !self.check_run(port) {
                    return;
                }
                self.tick_call(index, port);
            }
        }
        self.capture_receipts();
        if self.calls.iter().all(|c| c.result.is_some() && c.released) {
            self.results = self
                .calls
                .iter()
                .map(|c| c.result.clone().unwrap())
                .collect();
            self.calls.clear();
            // No pending owner operations remain. Submit the result to policy
            // now, without waiting an extra idle callback.
            if self.check_run(port) {
                self.tick_policy(port);
            }
        }
    }
    /// True only when a completed policy response prepared a batch.
    fn tick_policy(&mut self, port: &mut impl Port) -> bool {
        if self.released {
            self.cleanup(port);
            self.fail("released");
            return false;
        }
        if let Some(failure) = self.failure {
            self.cleanup(port);
            self.fail(failure);
            return false;
        }
        if !port.live(&self.policy) {
            self.cleanup(port);
            self.fail("policy-unavailable");
            return false;
        }
        if let Some(handle) = self.query {
            match port.poll(&self.policy, handle) {
                Ok(None) => {}
                Ok(Some(value)) => {
                    port.close(handle);
                    self.query = None;
                    let reply = x::decode::<x::PolicyReply>(&serde_json::to_vec(&value).unwrap());
                    match reply.and_then(|v| self.accept_policy(v)) {
                        Ok(()) => return !self.calls.is_empty(),
                        Err(code) => self.fail(code),
                    }
                }
                Err(code) => {
                    port.close(handle);
                    self.query = None;
                    self.fail(code)
                }
            }
        } else {
            if self.sequence >= self.profile.limits.steps {
                self.fail("step-budget-exhausted");
                return false;
            }
            let request = x::PolicyRequest {
                method: "step".into(),
                run_id: self.id,
                sequence: self.sequence.to_string(),
                input_schema: self.input_schema.clone(),
                input: if self.sequence == 0 {
                    self.input.clone()
                } else {
                    Value::Null
                },
                continuation: self.continuation.clone(),
                results: self.results.clone(),
                budget: x::Budget {
                    steps_left: self.profile.limits.steps - self.sequence,
                    batch_limit: self.profile.limits.batch,
                    retained_bytes_left: self
                        .profile
                        .limits
                        .retained_bytes
                        .saturating_sub(self.memory() as u32),
                    millis_left: self.deadline.saturating_sub(port.now()) as u32,
                },
                stop_requested: self.stop_requested,
            };
            match x::encode(&request).and_then(|bytes| port.begin(&self.policy, &bytes)) {
                Ok(h) => {
                    self.sequence += 1;
                    self.query = Some(h);
                    self.policy_touched = true;
                    self.input = Value::Null;
                    self.results.clear();
                }
                // Port::begin Err means no transport admission. Preserve the
                // exact input/sequence/results until this first admission succeeds.
                Err(code) if temporarily_unavailable(code) => {}
                Err(code) => self.fail(code),
            }
        }
        false
    }
    fn drain_policy(&mut self, port: &mut impl Port) {
        if self.policy_cleanup_done || !self.policy_touched {
            return;
        }
        let now = port.now();
        let deadline = *self
            .policy_cleanup_deadline
            .get_or_insert(self.deadline.min(now.saturating_add(3000)));
        if now >= deadline || !port.live(&self.policy) {
            if let Some(handle) = self.policy_cleanup_query.take() {
                port.close(handle)
            }
            self.policy_cleanup_done = true;
            return;
        }
        if let Some(handle) = self.policy_cleanup_query {
            if matches!(port.poll(&self.policy, handle), Ok(None)) {
                return;
            }
            port.close(handle);
            self.policy_cleanup_query = None;
            self.policy_cleanup_done = true;
            return;
        }
        // Reconciliation only: no remaining planning budget and no domain calls.
        // The exact original principal/run retires ephemeral policy state; a lost
        // cleanup is bounded by the provider's original deadline/TTL.
        let request = x::PolicyRequest {
            method: "step".into(),
            run_id: self.id,
            sequence: self.sequence.to_string(),
            input_schema: self.input_schema.clone(),
            input: Value::Null,
            continuation: Value::Null,
            results: vec![],
            budget: x::Budget {
                steps_left: 0,
                batch_limit: 0,
                retained_bytes_left: 0,
                millis_left: 0,
            },
            stop_requested: true,
        };
        match x::encode(&request).and_then(|bytes| port.begin(&self.policy, &bytes)) {
            Ok(handle) => self.policy_cleanup_query = Some(handle),
            Err(_) => self.policy_cleanup_done = true,
        }
    }
    fn accept_policy(&mut self, reply: x::PolicyReply) -> Result<(), &'static str> {
        if matches!(&reply.next, x::Next::Finish { .. } | x::Next::Fail { .. }) {
            self.policy_cleanup_done = true;
        }
        x::encode(&reply.continuation)?;
        self.continuation = reply.continuation;
        let (calls, check_only) = match reply.next {
            x::Next::Check { call } => {
                if !call.input.is_null() {
                    return Err("invalid-check");
                }
                (vec![call], true)
            }
            x::Next::Calls { calls } => (calls, false),
            x::Next::Finish { schema, value } => {
                if self.uncertain {
                    self.fail("unknown-effect");
                    return Ok(());
                }
                if !x::schema(&schema) {
                    return Err("unsupported-schema");
                }
                let result =
                    json!({"schema":schema,"value":value,"receiptCount":self.receipt_count()});
                x::encode(&result)?;
                let status = if self.stop_requested {
                    if self.receipts.is_empty() {
                        x::Status::Cancelled
                    } else {
                        x::Status::Partial
                    }
                } else {
                    x::Status::Completed
                };
                let error = if status == x::Status::Partial {
                    Some(x::Failure {
                        code: "cancelled".into(),
                        outcome: x::Outcome::Partial,
                    })
                } else {
                    None
                };
                self.finish(status, result, error);
                return Ok(());
            }
            x::Next::Fail { code } => {
                self.fail(&code);
                return Ok(());
            }
        };
        self.prepare_calls(calls, check_only)
    }
    fn prepare_calls(
        &mut self,
        calls: Vec<x::PlannedCall>,
        check_only: bool,
    ) -> Result<(), &'static str> {
        if calls.is_empty() || calls.len() > self.profile.limits.batch as usize {
            return Err("batch-budget-exhausted");
        }
        let mut seen = BTreeSet::new();
        let mut prepared = Vec::new();
        for plan in calls {
            if !x::identifier(&plan.id)
                || self.used.contains(&plan.id)
                || !seen.insert(plan.id.clone())
            {
                return Err("duplicate-call-id");
            }
            let (binding_index, binding) = self
                .profile
                .bindings
                .iter()
                .enumerate()
                .find(|(_, b)| b.key == plan.binding)
                .ok_or("unconfigured-binding")?;
            let binding = binding.clone();
            let operation_index = binding
                .operations
                .iter()
                .position(|op| op == &plan.operation)
                .ok_or("operation-not-permitted")?;
            let described = self.described_operations[binding_index] & (1 << operation_index) != 0;
            if binding.input_schema != plan.input_schema {
                return Err("unsupported-schema");
            }
            if binding.effect == x::Effect::Effect
                && (self.uncertain || self.stop_requested && plan.operation != "finalize")
            {
                return Err("cancelled");
            }
            let target = self
                .targets
                .get(&plan.binding)
                .ok_or("binding-unavailable")?
                .clone();
            prepared.push(Call {
                fixed_bytes: fixed_call_bytes(&plan, &binding, &target),
                plan,
                binding,
                target,
                query: None,
                described,
                check_only,
                invoked: false,
                token: None,
                cursor: None,
                cancel_sent: false,
                cancel_cursor: None,
                terminal_at_stop: false,
                cancel_recheck: false,
                result: None,
                released: false,
                receipt_saved: false,
            });
        }
        let previous = std::mem::replace(&mut self.calls, prepared);
        // Reserve response/progress plus retained effect receipt fragments
        // (including JSON escaping) before any owner sees a request.
        let reserve = self
            .calls
            .iter()
            .map(|c| {
                if c.binding.effect == x::Effect::Effect {
                    4
                } else {
                    2
                }
            })
            .sum::<usize>()
            * 64
            * 1024;
        if self.memory().saturating_add(reserve) > self.profile.limits.retained_bytes as usize {
            self.calls = previous;
            return Err("retained-budget-exhausted");
        }
        self.used.extend(seen);
        // Neutral observation metadata lets consumers associate opaque
        // provider progress with a configured binding without exposing inputs.
        let activity = self
            .calls
            .iter()
            .filter(|call| !call.check_only)
            .map(|call| {
                (
                    call.plan.id.clone(),
                    x::ProviderProgress {
                        kind: "call".into(),
                        schema: "rintawa.execution.call@1".into(),
                        value: json!({"binding":call.plan.binding,"operation":call.plan.operation}),
                    },
                )
            })
            .collect::<Vec<_>>();
        for (id, row) in activity {
            self.push_progress(&id, vec![row])?;
        }
        Ok(())
    }
    fn tick_call(&mut self, index: usize, port: &mut impl Port) -> bool {
        let call = &mut self.calls[index];
        if call.released {
            return false;
        }
        if !port.live(&call.target) {
            // Losing the cleanup target cannot undo an already attested result.
            if call.result.is_some() {
                if self.stop_requested
                    && !call.terminal_at_stop
                    && (call.cancel_recheck || !call.cancel_sent && call.token.is_some())
                {
                    call.result =
                        Some(cancellation_failure(call, "cancel-observation-unavailable"));
                    call.cancel_recheck = false;
                }
                call.released = true;
                if let Some((handle, _)) = call.query.take() {
                    port.close(handle)
                }
                return false;
            }
            self.uncertain |= call.invoked && call.binding.effect == x::Effect::Effect;
            call.result = Some(failure(
                call,
                "binding-unavailable",
                if call.invoked {
                    x::Outcome::Unknown
                } else {
                    x::Outcome::NotStarted
                },
            ));
            call.released = true;
            if let Some((h, _)) = call.query.take() {
                port.close(h)
            }
            return false;
        }
        if let Some((handle, kind)) = call.query {
            let response = match port.poll(&call.target, handle) {
                Ok(None) => return false,
                r => r,
            };
            port.close(handle);
            call.query = None;
            if matches!(
                kind,
                QueryKind::Describe | QueryKind::Status | QueryKind::Release
            ) && response
                .as_ref()
                .is_err_and(|code| temporarily_unavailable(code))
            {
                // Retrying observation/cleanup never repeats an owner invoke.
                return false;
            }
            match kind {
                QueryKind::Describe => {
                    let descriptor = response
                        .and_then(|v| v.ok_or("unavailable"))
                        .and_then(|v| x::decode::<x::Descriptor>(&serde_json::to_vec(&v).unwrap()))
                        .and_then(|d| {
                            d.validate()?;
                            Ok(d)
                        });
                    if let Ok(d) = descriptor
                        && descriptor_matches(&d, &call.binding, &call.plan.operation)
                    {
                        call.described = true;
                        // Reuse only actual metadata at the very same pinned
                        // target, even if other bindings alias its descriptor.
                        for (i, binding) in self.profile.bindings.iter().enumerate() {
                            if self.targets.get(&binding.key) != Some(&call.target) {
                                continue;
                            }
                            for (j, operation) in binding.operations.iter().enumerate() {
                                if descriptor_matches(&d, binding, operation) {
                                    self.described_operations[i] |= 1 << j;
                                }
                            }
                        }
                    } else {
                        call.result = Some(failure(
                            call,
                            "unsupported-operation",
                            x::Outcome::NotStarted,
                        ));
                        call.released = true
                    }
                }
                QueryKind::Cancel => {
                    call.cancel_sent = true;
                    if matches!(response, Ok(Some(_))) {
                        call.cancel_recheck = true;
                    } else {
                        let result = cancellation_failure(call, "cancel-outcome-unknown");
                        self.uncertain |= result
                            .error
                            .as_ref()
                            .is_some_and(|e| e.outcome == x::Outcome::Unknown);
                        call.result = Some(result);
                        call.cancel_recheck = false;
                    }
                }
                QueryKind::Release => call.released = true,
                QueryKind::Invoke | QueryKind::Status => {
                    let parsed = response
                        .and_then(|v| v.ok_or("unavailable"))
                        .and_then(|v| {
                            x::decode::<x::ProviderReply>(&serde_json::to_vec(&v).unwrap())
                        })
                        .and_then(|r| {
                            r.validate()?;
                            if r.output_schema != call.binding.output_schema {
                                return Err("unsupported-schema");
                            }
                            Ok(r)
                        });
                    match parsed {
                        Ok(reply) => {
                            if reply.status == x::Status::Pending {
                                if call
                                    .token
                                    .as_ref()
                                    .is_some_and(|t| Some(t) != reply.operation.as_ref())
                                {
                                    call.result = Some(failure(
                                        call,
                                        "invalid-operation",
                                        x::Outcome::Unknown,
                                    ));
                                    self.uncertain = true;
                                } else {
                                    call.token = reply.operation;
                                    if !self.stop_requested {
                                        call.cursor = reply.next;
                                    }
                                }
                            } else {
                                call.cancel_recheck = false;
                                self.uncertain |= reply.status == x::Status::Unknown
                                    || reply
                                        .error
                                        .as_ref()
                                        .is_some_and(|e| e.outcome == x::Outcome::Unknown);
                                call.result = Some(x::CallResult {
                                    id: call.plan.id.clone(),
                                    status: reply.status,
                                    output_schema: reply.output_schema,
                                    value: reply.value,
                                    error: reply.error,
                                    receipt: reply.receipt,
                                });
                            }
                            let id = call.plan.id.clone();
                            if let Err(code) = self.push_progress(&id, reply.progress) {
                                self.failure = Some(code);
                                self.stop_requested = true
                            }
                        }
                        Err(code) => {
                            let call = &mut self.calls[index];
                            if call.cancel_recheck {
                                let result = cancellation_failure(call, code);
                                self.uncertain |= result
                                    .error
                                    .as_ref()
                                    .is_some_and(|e| e.outcome == x::Outcome::Unknown);
                                call.result = Some(result);
                                call.cancel_recheck = false;
                                return true;
                            }
                            let outcome =
                                if call.invoked && call.binding.effect == x::Effect::Effect {
                                    x::Outcome::Unknown
                                } else {
                                    x::Outcome::NotStarted
                                };
                            self.uncertain |= outcome == x::Outcome::Unknown;
                            call.result = Some(failure(call, code, outcome));
                        }
                    }
                }
            }
            let call = &self.calls[index];
            return !call.released
                && (call.result.is_some() && !call.cancel_recheck
                    || matches!(kind, QueryKind::Describe) && call.described
                    || matches!(kind, QueryKind::Cancel) && call.cancel_recheck);
        }
        let (kind, request) = if self.stop_requested
            && call.binding.effect == x::Effect::Effect
            && call.plan.operation != "finalize"
            && !call.cancel_sent
            && !call.terminal_at_stop
            && call.token.is_some()
        {
            (
                QueryKind::Cancel,
                x::ProviderRequest::Cancel {
                    operation: call.token.clone().unwrap(),
                    after: call.cancel_cursor.clone(),
                },
            )
        } else if call.cancel_recheck {
            (
                QueryKind::Status,
                x::ProviderRequest::Status {
                    operation: call.token.clone().unwrap(),
                    after: call.cancel_cursor.clone(),
                },
            )
        } else if let Some(result) = &call.result {
            if let Some(token) = &call.token {
                (
                    QueryKind::Release,
                    x::ProviderRequest::Release {
                        operation: token.clone(),
                    },
                )
            } else {
                let _ = result;
                call.released = true;
                return false;
            }
        } else if let Some(token) = &call.token {
            (
                QueryKind::Status,
                x::ProviderRequest::Status {
                    operation: token.clone(),
                    after: call.cursor.clone(),
                },
            )
        } else if self.released
            || self.failure.is_some()
            || self.stop_requested
                && call.binding.effect == x::Effect::Effect
                && call.plan.operation != "finalize"
        {
            call.result = Some(failure(call, "cancelled", x::Outcome::NotStarted));
            call.released = true;
            return false;
        } else if !call.described {
            (QueryKind::Describe, x::ProviderRequest::Describe)
        } else if call.check_only {
            call.result = Some(x::CallResult {
                id: call.plan.id.clone(),
                status: x::Status::Completed,
                output_schema: call.binding.output_schema.clone(),
                value: Value::Null,
                error: None,
                receipt: Value::Null,
            });
            call.released = true;
            return false;
        } else {
            (
                QueryKind::Invoke,
                x::ProviderRequest::Invoke {
                    run_id: self.id,
                    call_id: call.plan.id.clone(),
                    operation: call.plan.operation.clone(),
                    input_schema: call.plan.input_schema.clone(),
                    input: call.plan.input.clone(),
                },
            )
        };
        let bytes = match x::encode(&request) {
            Ok(bytes) => bytes,
            Err(code) => {
                call.result = Some(failure(call, code, x::Outcome::NotStarted));
                call.released = true;
                return false;
            }
        };
        match port.begin(&call.target, &bytes) {
            Ok(h) => {
                call.query = Some((h, kind));
                if matches!(kind, QueryKind::Invoke) {
                    call.invoked = true
                }
            }
            Err(code) if temporarily_unavailable(code) => {}
            Err(code) => {
                if matches!(kind, QueryKind::Release) {
                    call.released = true
                } else if matches!(kind, QueryKind::Cancel) {
                    call.cancel_sent = true;
                    call.cancel_recheck = false;
                    let result = cancellation_failure(call, "cancel-not-admitted");
                    self.uncertain |= result
                        .error
                        .as_ref()
                        .is_some_and(|e| e.outcome == x::Outcome::Unknown);
                    call.result = Some(result);
                } else {
                    let outcome = if call.invoked && call.binding.effect == x::Effect::Effect {
                        x::Outcome::Unknown
                    } else {
                        x::Outcome::NotStarted
                    };
                    self.uncertain |= outcome == x::Outcome::Unknown;
                    call.result = Some(failure(call, code, outcome));
                    if call.token.is_none() {
                        call.released = true
                    }
                }
            }
        }
        false
    }
}
fn descriptor_matches(d: &x::Descriptor, binding: &x::CallBinding, operation: &str) -> bool {
    d.operations.iter().any(|o| {
        o.operation == operation
            && o.effect == binding.effect
            && o.input_schema == binding.input_schema
            && o.output_schema == binding.output_schema
    })
}
fn fits_report(report: &x::Report) -> bool {
    serde_json::to_vec(&json!({"ok":true,"value":report})).is_ok_and(|b| b.len() <= 64 * 1024)
}
fn cancellation_failure(call: &Call, code: &str) -> x::CallResult {
    let outcome = call
        .result
        .as_ref()
        .map(|r| {
            r.error.as_ref().map(|e| e.outcome).unwrap_or(
                if call.binding.effect == x::Effect::Effect {
                    x::Outcome::Partial
                } else {
                    x::Outcome::NotStarted
                },
            )
        })
        .unwrap_or(
            if call.invoked && call.binding.effect == x::Effect::Effect {
                x::Outcome::Unknown
            } else {
                x::Outcome::NotStarted
            },
        );
    let mut result = failure(call, code, outcome);
    if let Some(previous) = &call.result {
        result.receipt = previous.receipt.clone();
    }
    result
}
fn failure(call: &Call, code: &str, outcome: x::Outcome) -> x::CallResult {
    x::CallResult {
        id: call.plan.id.clone(),
        status: if outcome == x::Outcome::Unknown {
            x::Status::Unknown
        } else {
            x::Status::Failed
        },
        output_schema: call.binding.output_schema.clone(),
        value: Value::Null,
        error: Some(x::Failure {
            code: code.into(),
            outcome,
        }),
        receipt: Value::Null,
    }
}

fn temporarily_unavailable(code: &str) -> bool {
    matches!(code, "unavailable" | "queue-full" | "limit-exceeded")
}

#[cfg(test)]
mod tests;
