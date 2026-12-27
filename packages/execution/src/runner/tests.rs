use super::*;

struct Mock {
    now: u64,
    revision: String,
    policy: VecDeque<x::Next>,
    replies: BTreeMap<u64, Result<Value, &'static str>>,
    next: u64,
    effects: usize,
    drop_begin_reply: bool,
    active: bool,
    calls: Vec<Value>,
    pending: bool,
    cancelled: bool,
    cursor: Option<String>,
    complete_status: bool,
    reject_admission: Option<&'static str>,
    lose_status_reply: bool,
    descriptor: Option<Value>,
    deny_invoke: bool,
    reply_value: Option<Value>,
    reject_owner_overlap: bool,
    active_invokes: BTreeMap<u64, Target>,
    peak_invokes: usize,
    poll_counts: BTreeMap<u64, usize>,
    wait_handle: Option<u64>,
    poll_change: Option<(u64, &'static str)>,
}
impl Mock {
    fn new(next: x::Next) -> Self {
        Self {
            now: 0,
            revision: "1".into(),
            policy: VecDeque::from([next]),
            replies: BTreeMap::new(),
            next: 0,
            effects: 0,
            drop_begin_reply: false,
            active: true,
            calls: vec![],
            pending: false,
            cancelled: false,
            cursor: None,
            complete_status: false,
            reject_admission: None,
            lose_status_reply: false,
            descriptor: None,
            deny_invoke: false,
            reply_value: None,
            reject_owner_overlap: false,
            active_invokes: BTreeMap::new(),
            peak_invokes: 0,
            poll_counts: BTreeMap::new(),
            wait_handle: None,
            poll_change: None,
        }
    }
}
fn target(point: &str) -> Target {
    Target {
        binding: x::Binding {
            instance_id: point.into(),
            component_id: "worker".into(),
            point: point.into(),
            contract: x::Contract {
                id: "example.worker".into(),
                version: 1,
            },
        },
        activation: 1,
    }
}
fn plan(id: &str, operation: &str) -> x::PlannedCall {
    x::PlannedCall {
        id: id.into(),
        binding: "mechanics".into(),
        operation: operation.into(),
        input_schema: "example.action@1".into(),
        input: json!({"amount":1}),
    }
}
fn run(mock: &Mock) -> Run {
    let mechanic = target("mechanics");
    let policy = target("policy");
    let profile = x::Profile {
        revision: "1".into(),
        policy: policy.binding.clone(),
        bindings: vec![x::CallBinding {
            key: "mechanics".into(),
            target: mechanic.binding.clone(),
            operations: vec!["increment".into(), "finalize".into()],
            effect: x::Effect::Effect,
            input_schema: "example.action@1".into(),
            output_schema: "example.result@1".into(),
        }],
        limits: x::Limits::default(),
    };
    Run::new(
        Uuid::from_u128(1),
        Uuid::from_u128(2),
        profile,
        policy,
        BTreeMap::from([("mechanics".into(), mechanic)]),
        ("example.input@1".into(), json!({"task":"one increment"})),
        mock.now,
    )
    .unwrap()
}
impl Port for Mock {
    fn now(&self) -> u64 {
        self.now
    }
    fn profile_revision(&self, _: Uuid) -> Result<String, &'static str> {
        Ok(self.revision.clone())
    }
    fn live(&self, _: &Target) -> bool {
        self.active
    }
    fn begin(&mut self, target: &Target, bytes: &[u8]) -> Result<u64, &'static str> {
        let request: Value = x::decode(bytes)?;
        self.calls.push(request.clone());
        if self
            .reject_admission
            .is_some_and(|method| request["method"] == method)
        {
            self.reject_admission = None;
            return Err("unavailable");
        }

        let invoke = request["method"] == "invoke";
        let overlaps = self.reject_owner_overlap
            && invoke
            && self.active_invokes.values().any(|prior| {
                prior.binding.instance_id == target.binding.instance_id
                    && prior.binding.component_id == target.binding.component_id
                    && prior.activation == target.activation
            });
        let response = if overlaps {
            // Model an admitted transport query rejected asynchronously when
            // the target already has a checked-out request.
            Err("unavailable")
        } else if request["method"] == "status" && self.lose_status_reply {
            self.lose_status_reply = false;
            Err("unavailable")
        } else if target.binding.point == "policy" {
            let next = self.policy.pop_front().unwrap_or(x::Next::Finish {
                schema: "example.result@1".into(),
                value: json!({"done":true}),
            });
            Ok(serde_json::to_value(x::PolicyReply {
                continuation: Value::Null,
                next,
            })
            .unwrap())
        } else if request["method"] == "describe" {
            Ok(self.descriptor.clone().unwrap_or_else(|| json!({"contract":"rintawa.execution-call@1","display":"Example","operations":[
                {"operation":"increment","help":"Future hint","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"effect","examples":[],"preconditions":[],"limits":{}},
                {"operation":"finalize","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"effect","examples":[],"preconditions":[],"limits":{}}
            ]})))
        } else {
            if request["method"] == "invoke" && self.deny_invoke {
                return Err("access-denied");
            }
            if request["method"] == "invoke" {
                self.effects += 1;
            }
            if request["method"] == "cancel" {
                self.cancelled = true;
            }
            if self.drop_begin_reply {
                Err("unavailable")
            } else if self.pending
                && request["method"] != "cancel"
                && request["method"] != "release"
            {
                if self.cancelled {
                    Ok(
                        json!({"status":"cancelled","operation":null,"outputSchema":"example.result@1","value":null,"error":{"code":"cancelled","outcome":if self.complete_status{"partial"}else{"not-started"}},"receipt":if self.complete_status{json!({"receipt":self.effects})}else{Value::Null},"progress":[],"next":null}),
                    )
                } else if self.complete_status && request["method"] == "status" {
                    Ok(serde_json::to_value(x::ProviderReply::completed(
                        "example.result@1",
                        json!({"counter":self.effects}),
                        json!({"receipt":self.effects}),
                    ))
                    .unwrap())
                } else {
                    Ok(
                        json!({"status":"pending","operation":"owned-token","outputSchema":"example.result@1","value":null,"error":null,"receipt":null,"progress":[],"next":self.cursor}),
                    )
                }
            } else {
                Ok(serde_json::to_value(x::ProviderReply::completed(
                    "example.result@1",
                    self.reply_value
                        .clone()
                        .unwrap_or_else(|| json!({"counter":self.effects})),
                    json!({"receipt":self.effects}),
                ))
                .unwrap())
            }
        };
        self.next += 1;
        self.replies.insert(self.next, response);
        if invoke {
            self.active_invokes.insert(self.next, target.clone());
            self.peak_invokes = self.peak_invokes.max(self.active_invokes.len());
        }
        Ok(self.next)
    }
    fn poll(&mut self, _: &Target, id: u64) -> Result<Option<Value>, &'static str> {
        *self.poll_counts.entry(id).or_default() += 1;
        if self.wait_handle == Some(id) {
            return Ok(None);
        }
        if let Some((handle, reason)) = self.poll_change
            && handle == id
        {
            match reason {
                "profile" => self.revision = "2".into(),
                "activation" => self.active = false,
                "deadline" => self.now = u64::MAX,
                _ => unreachable!(),
            }
            self.poll_change = None;
        }
        self.active_invokes.remove(&id);
        self.replies.remove(&id).unwrap().map(Some)
    }
    fn close(&mut self, id: u64) {
        self.active_invokes.remove(&id);
        self.replies.remove(&id);
    }
}
fn finish(run: &mut Run, mock: &mut Mock) {
    for _ in 0..200 {
        if run.finished() {
            return;
        }
        run.tick(mock);
    }
    panic!("run never terminated")
}

#[test]
fn deterministic_composition_needs_no_narrative_packages() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    let mut run = run(&mock);
    finish(&mut run, &mut mock);
    let report = run.report(None).unwrap();
    assert_eq!(report.status, x::Status::Completed);
    assert_eq!(mock.effects, 1);
    assert_eq!(report.result["receiptCount"], 1);
    assert!(report.progress.iter().any(|r| r.kind == "receipt"));
}
#[test]
fn entire_batch_is_validated_before_any_dispatch() {
    let mut forbidden = plan("bad", "delete-everything");
    forbidden.binding = "unconfigured".into();
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment"), forbidden],
    });
    let mut run = run(&mock);
    finish(&mut run, &mut mock);
    assert_eq!(mock.effects, 0);
    assert_eq!(
        run.report(None).unwrap().error.unwrap().code,
        "unconfigured-binding"
    );
    assert!(mock.calls.iter().all(|c| c["method"] == "step"));
}
#[test]
fn unknown_effect_is_not_replayed_or_overruled_by_policy_success() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    mock.drop_begin_reply = true;
    let mut run = run(&mock);
    finish(&mut run, &mut mock);
    assert_eq!(mock.effects, 1);
    assert_eq!(run.report(None).unwrap().status, x::Status::Unknown);
}
#[test]
fn profile_change_and_cancel_block_new_effects() {
    for cancel in [true, false] {
        let mut mock = Mock::new(x::Next::Calls {
            calls: vec![plan("a", "increment")],
        });
        let mut run = run(&mock);
        run.tick(&mut mock);
        run.tick(&mut mock);
        if cancel {
            run.cancel()
        } else {
            mock.revision = "2".into()
        };
        finish(&mut run, &mut mock);
        assert_eq!(mock.effects, 0);
        assert_ne!(run.report(None).unwrap().status, x::Status::Completed);
    }
}
#[test]
fn release_drains_without_issuing_new_calls() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    let mut run = run(&mock);
    run.tick(&mut mock);
    run.release();
    finish(&mut run, &mut mock);
    assert_eq!(mock.effects, 0);
    assert!(mock.replies.is_empty());
}
#[test]
fn progress_eviction_has_an_explicit_cursor_error() {
    let mock = Mock::new(x::Next::Finish {
        schema: "example.result@1".into(),
        value: Value::Null,
    });
    let mut run = run(&mock);
    run.profile.limits.progress_bytes = 256;
    run.refresh_fixed_bytes();
    for _ in 0..10 {
        run.push_progress(
            "a",
            vec![x::ProviderProgress {
                kind: "text".into(),
                schema: "example.text@1".into(),
                value: json!("x".repeat(90)),
            }],
        )
        .unwrap()
    }
    assert_eq!(run.report(Some("1")).unwrap_err(), "cursor-expired");
    assert!(run.report(None).is_ok());
}

#[test]
fn deadline_during_release_cannot_reclassify_a_committed_effect_as_not_started() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    // Return an owned token so a real release remains pending after
    // observing the completed result (local retirement is now immediate).
    mock.pending = true;
    mock.complete_status = true;
    let mut run = run(&mock);
    for _ in 0..100 {
        run.tick(&mut mock);
        if run.calls.iter().any(|c| {
            c.result
                .as_ref()
                .is_some_and(|r| r.status == x::Status::Completed)
        }) {
            break;
        }
    }
    assert!(matches!(run.calls[0].query, Some((_, QueryKind::Release))));
    assert_eq!(mock.effects, 1);
    mock.now = run.deadline;
    run.tick(&mut mock);
    let report = run.report(None).unwrap();
    assert_eq!(report.status, x::Status::Partial);
    assert_eq!(report.error.unwrap().outcome, x::Outcome::Partial);
    assert!(report.progress.iter().any(|r| r.kind == "receipt"));
}
#[test]
fn terminal_receipts_are_pageable_without_filling_the_status_envelope() {
    let mock = Mock::new(x::Next::Finish {
        schema: "example.result@1".into(),
        value: Value::Null,
    });
    let mut run = run(&mock);
    for sequence in 1..=80 {
        run.receipts.push(json!({"sequence":sequence.to_string(),"callId":format!("call-{sequence}"),"receipt":{"text":"r".repeat(1000)}}));
    }
    run.progress_sequence = 80;
    run.finish(x::Status::Completed, json!({"receiptCount":80}), None);
    let mut after = None;
    let mut count = 0;
    loop {
        let report = run.report(after.as_deref()).unwrap();
        assert!(x::encode(&report).is_ok());
        if report.progress.is_empty() {
            break;
        }
        count += report.progress.len();
        after = report.next;
    }
    assert_eq!(count, 80);
}

#[test]
fn memory_is_reserved_before_any_effect_is_dispatched() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    let mut run = run(&mock);
    run.profile.limits.retained_bytes = 128 * 1024;
    run.profile.limits.progress_bytes = 64 * 1024;
    run.refresh_fixed_bytes();
    finish(&mut run, &mut mock);
    assert_eq!(mock.effects, 0);
    assert_eq!(
        run.report(None).unwrap().error.unwrap().code,
        "retained-budget-exhausted"
    );
}
#[test]
fn large_committed_receipt_is_fragmented_without_losing_original_bytes() {
    let mock = Mock::new(x::Next::Finish {
        schema: "example.result@1".into(),
        value: Value::Null,
    });
    let mut run = run(&mock);
    let binding = run.profile.bindings[0].clone();
    let target = run.targets["mechanics"].clone();
    let receipt = json!({"proof":"☃\"".repeat(12000)});
    let planned = plan("a", "increment");
    run.calls.push(Call {
        check_only: false,
        fixed_bytes: fixed_call_bytes(&planned, &binding, &target),
        plan: planned,
        binding,
        target,
        query: None,
        described: true,
        invoked: true,
        token: None,
        cursor: None,
        cancel_sent: false,
        cancel_cursor: None,
        terminal_at_stop: false,
        cancel_recheck: false,
        result: Some(x::CallResult {
            id: "a".into(),
            status: x::Status::Completed,
            output_schema: "example.result@1".into(),
            value: Value::Null,
            error: None,
            receipt: receipt.clone(),
        }),
        released: true,
        receipt_saved: false,
    });
    run.capture_receipts();
    assert!(run.receipts.len() > 1);
    assert_eq!(run.receipt_count(), 1);
    run.finish(x::Status::Completed, json!({"receiptCount":1}), None);
    let mut after = None;
    let mut restored = String::new();
    let mut parts = 0;
    loop {
        let report = run.report(after.as_deref()).unwrap();
        assert!(
            serde_json::to_vec(&json!({"ok":true,"value":report}))
                .unwrap()
                .len()
                <= 65536
        );
        if report.progress.is_empty() {
            break;
        }
        for row in &report.progress {
            assert_eq!(row.value["part"], parts);
            parts += 1;
            restored.push_str(row.value["text"].as_str().unwrap());
        }
        after = report.next;
    }
    assert_eq!(
        serde_json::from_str::<Value>(&restored).unwrap()["receipt"],
        receipt
    );
}
#[test]
fn terminal_result_does_not_starve_a_retained_receipt() {
    let mock = Mock::new(x::Next::Finish {
        schema: "example.result@1".into(),
        value: Value::Null,
    });
    let mut run = run(&mock);
    run.receipts
        .push(json!({"sequence":"1","callId":"a","receipt":"r".repeat(24000)}));
    run.progress_sequence = 1;
    run.finish(
        x::Status::Completed,
        json!({"text":"t".repeat(50000)}),
        None,
    );
    let page = run.report(None).unwrap();
    assert_eq!(page.progress.len(), 1);
    assert!(page.result.is_null());
    let end = run.report(page.next.as_deref()).unwrap();
    assert_eq!(end.result["text"].as_str().unwrap().len(), 50000);
}
#[test]
fn deadline_starts_cancel_and_release_inside_the_original_deadline() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    mock.pending = true;
    let mut run = run(&mock);
    for _ in 0..30 {
        run.tick(&mut mock);
        if run.calls.iter().any(|c| c.token.is_some()) {
            break;
        }
    }
    assert!(run.calls.iter().any(|c| c.token.is_some()));
    mock.now = run.deadline - 3000;
    finish(&mut run, &mut mock);
    assert!(mock.calls.iter().any(|r| r["method"] == "cancel"));
    assert!(mock.calls.iter().any(|r| r["method"] == "release"));
    assert_eq!(mock.effects, 1);
    assert_eq!(
        run.report(None).unwrap().error.unwrap().code,
        "deadline-exhausted"
    );
    assert!(mock.replies.is_empty());
}

#[test]
fn stopped_provider_does_not_erase_a_known_committed_result() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    // Return an owned token so a real release remains pending after
    // observing the completed result (local retirement is now immediate).
    mock.pending = true;
    mock.complete_status = true;
    let mut run = run(&mock);
    for _ in 0..100 {
        run.tick(&mut mock);
        if run.calls.iter().any(|c| {
            c.result
                .as_ref()
                .is_some_and(|r| r.status == x::Status::Completed)
        }) {
            break;
        }
    }
    assert!(matches!(run.calls[0].query, Some((_, QueryKind::Release))));
    assert_eq!(mock.effects, 1);
    mock.active = false;
    finish(&mut run, &mut mock);
    let report = run.report(None).unwrap();
    assert_eq!(report.status, x::Status::Partial);
    assert_eq!(report.error.unwrap().outcome, x::Outcome::Partial);
    assert!(report.progress.iter().any(|r| r.kind == "receipt"));
}

#[test]
fn cancel_after_freezes_the_last_observed_cursor_across_an_inflight_status() {
    for completed in [false, true] {
        let mut mock = Mock::new(x::Next::Calls {
            calls: vec![plan("a", "increment")],
        });
        mock.pending = true;
        mock.cursor = Some("7".into());
        let mut run = run(&mock);
        for _ in 0..100 {
            run.tick(&mut mock);
            if run
                .calls
                .iter()
                .any(|c| c.token.is_some() && c.query.is_none())
            {
                break;
            }
        }
        assert_eq!(run.calls[0].cursor.as_deref(), Some("7"));
        mock.cursor = Some("99".into());
        mock.complete_status = completed;
        run.tick(&mut mock);
        assert!(matches!(run.calls[0].query, Some((_, QueryKind::Status))));
        run.cancel();
        finish(&mut run, &mut mock);
        let cancel = mock
            .calls
            .iter()
            .find(|r| r["method"] == "cancel")
            .expect("cancel reconciles crossing completion");
        assert_eq!(cancel["after"], "7");
        assert_eq!(mock.effects, 1);
        assert!(mock.replies.is_empty());
        if completed {
            let report = run.report(None).unwrap();
            assert_eq!(report.status, x::Status::Partial);
            assert!(report.progress.iter().any(|p| p.kind == "receipt"));
        }
    }
}

#[test]
fn known_zero_admission_backpressure_preserves_policy_input_and_never_replays_an_effect() {
    for method in ["step", "describe", "invoke"] {
        let mut mock = Mock::new(x::Next::Calls {
            calls: vec![plan("one", "increment")],
        });
        mock.reject_admission = Some(method);
        let mut run = run(&mock);
        finish(&mut run, &mut mock);
        assert_eq!(run.report(None).unwrap().status, x::Status::Completed);
        assert_eq!(mock.effects, 1);
        if method == "step" {
            let requests = mock
                .calls
                .iter()
                .filter(|r| r["method"] == "step")
                .collect::<Vec<_>>();
            assert_eq!(requests[0], requests[1]);
        }
    }
}
#[test]
fn pending_observation_can_recover_a_lost_status_without_repeating_begin() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("one", "increment")],
    });
    mock.pending = true;
    mock.complete_status = true;
    mock.reject_admission = Some("status");
    mock.lose_status_reply = true;
    let mut run = run(&mock);
    finish(&mut run, &mut mock);
    assert_eq!(run.report(None).unwrap().status, x::Status::Completed);
    assert_eq!(mock.effects, 1);
    assert_eq!(
        mock.calls
            .iter()
            .filter(|r| r["method"] == "invoke")
            .count(),
        1
    );
}

#[test]
fn call_activity_identifies_the_binding_before_provider_text_without_exposing_input() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    let mut run = run(&mock);
    finish(&mut run, &mut mock);
    let report = run.report(None).unwrap();
    let call = report.progress.iter().find(|r| r.kind == "call").unwrap();
    assert_eq!(call.call_id, "a");
    assert_eq!(call.schema, "rintawa.execution.call@1");
    assert_eq!(
        call.value,
        json!({"binding":"mechanics","operation":"increment"})
    );
}

#[test]
fn stop_preserves_guard_reads_and_final_publication_instead_of_cancelling_them() {
    for (effect, operation) in [
        (x::Effect::Read, "increment"),
        (x::Effect::Effect, "finalize"),
    ] {
        let mut mock = Mock::new(x::Next::Finish {
            schema: "example.result@1".into(),
            value: Value::Null,
        });
        mock.pending = true;
        let mut run = run(&mock);
        run.profile.bindings[0].effect = effect;
        run.refresh_fixed_bytes();
        run.accept_policy(x::PolicyReply {
            continuation: Value::Null,
            next: x::Next::Calls {
                calls: vec![plan("guard-or-publish", operation)],
            },
        })
        .unwrap();
        run.calls[0].described = true;
        for _ in 0..10 {
            run.tick_call(0, &mut mock);
            if run.calls[0].token.is_some() {
                break;
            }
        }
        assert!(run.calls[0].token.is_some());
        run.cancel();
        mock.complete_status = true;
        for _ in 0..20 {
            run.tick_call(0, &mut mock);
            if run.calls[0].released {
                break;
            }
        }
        assert!(!mock.calls.iter().any(|r| r["method"] == "cancel"));
        assert_eq!(
            run.calls[0].result.as_ref().unwrap().status,
            x::Status::Completed
        );
    }
}

fn with_publication_alias(mock: &Mock, run: &mut Run) {
    // Construct a separate immutable configured alias to the exact target.
    let mut profile = run.profile.clone();
    let mut targets = run.targets.clone();
    let mut binding = profile.bindings[0].clone();
    binding.key = "publication".into();
    binding.operations = vec!["finalize".into()];
    profile.bindings.push(binding);
    targets.insert("publication".into(), targets["mechanics"].clone());
    *run = Run::new(
        run.id,
        run.profile_id,
        profile,
        run.policy.clone(),
        targets,
        (run.input_schema.clone(), run.input.clone()),
        mock.now,
    )
    .unwrap();
}
fn count_method(mock: &Mock, method: &str) -> usize {
    mock.calls.iter().filter(|c| c["method"] == method).count()
}

#[test]
fn positive_descriptor_memo_reuses_actual_declared_operations_across_aliases_only_within_run() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("one", "increment")],
    });
    let mut next = plan("two", "finalize");
    next.binding = "publication".into();
    mock.policy.push_back(x::Next::Calls { calls: vec![next] });
    let mut run = run(&mock);
    with_publication_alias(&mock, &mut run);
    finish(&mut run, &mut mock);
    assert_eq!(run.report(None).unwrap().status, x::Status::Completed);
    assert_eq!(count_method(&mock, "describe"), 1);
    assert_eq!(mock.effects, 2);
    assert!(run.described_operations.is_empty());
    let first = mock.calls.iter().find(|c| c["method"] == "step").unwrap();
    assert_eq!(first["budget"]["batchLimit"], run.profile.limits.batch);
}

#[test]
fn positive_memo_does_not_infer_missing_or_mismatched_operation_metadata() {
    for mismatch in ["missing", "schema", "effect", "invalid"] {
        let mut mock = Mock::new(x::Next::Calls {
            calls: vec![plan("one", "increment")],
        });
        mock.policy.push_back(x::Next::Calls {
            calls: vec![plan("two", "finalize")],
        });
        let mut descriptor = json!({"contract":"rintawa.execution-call@1","operations":[
            {"operation":"increment","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"effect","examples":[],"preconditions":[],"limits":{}}
        ]});
        if mismatch != "missing" {
            let mut second = descriptor["operations"][0].clone();
            second["operation"] = json!("finalize");
            match mismatch {
                "schema" => second["outputSchema"] = json!("example.other@1"),
                "effect" => second["effect"] = json!("read"),
                "invalid" => second["operation"] = json!("increment"),
                _ => unreachable!(),
            }
            descriptor["operations"]
                .as_array_mut()
                .unwrap()
                .push(second);
        }
        mock.descriptor = Some(descriptor);
        let mut run = run(&mock);
        finish(&mut run, &mut mock);
        assert_eq!(count_method(&mock, "describe"), 2, "{mismatch}");
        assert_eq!(
            mock.effects,
            usize::from(mismatch != "invalid"),
            "{mismatch}"
        );
        assert!(
            mock.calls
                .iter()
                .filter(|c| c["method"] == "step")
                .any(|c| c["results"][0]["error"]["code"] == "unsupported-operation")
        );
    }
}

#[test]
fn cached_operation_cannot_bypass_live_profile_stop_or_new_owner_admission() {
    for reason in ["activation", "profile", "stop", "acl"] {
        let mut mock = Mock::new(x::Next::Calls {
            calls: vec![plan("one", "increment")],
        });
        mock.policy.push_back(x::Next::Calls {
            calls: vec![plan("two", "increment")],
        });
        let mut run = run(&mock);
        for _ in 0..100 {
            run.tick(&mut mock);
            // The next policy reply has not been consumed yet. Once ready,
            // cached metadata can admit the second call in that same tick.
            if run.sequence == 2 && run.query.is_some() {
                break;
            }
        }
        assert_ne!(run.described_operations[0] & 1, 0);
        assert!(run.calls.is_empty());
        assert_eq!(mock.effects, 1);
        match reason {
            "activation" => mock.active = false,
            "profile" => mock.revision = "2".into(),
            "stop" => run.cancel(),
            "acl" => mock.deny_invoke = true,
            _ => unreachable!(),
        }
        finish(&mut run, &mut mock);
        assert_eq!(mock.effects, 1, "{reason}");
        assert_eq!(count_method(&mock, "describe"), 1, "{reason}");
        assert_eq!(
            count_method(&mock, "invoke"),
            if reason == "acl" { 2 } else { 1 }
        );
    }
}

#[test]
fn memo_is_scoped_to_exact_activation_and_target() {
    for alias in ["activation", "point"] {
        let mut mock = Mock::new(x::Next::Calls {
            calls: vec![plan("one", "increment")],
        });
        let mut next = plan("two", "finalize");
        next.binding = "publication".into();
        mock.policy.push_back(x::Next::Calls { calls: vec![next] });
        let mut run = run(&mock);
        with_publication_alias(&mock, &mut run);
        // Different pinned target; mock port deliberately reports both live.
        if alias == "activation" {
            run.targets.get_mut("publication").unwrap().activation += 1;
        } else {
            run.targets.get_mut("publication").unwrap().binding.point = "different".into();
            run.profile.bindings[1].target.point = "different".into();
        }
        run.refresh_fixed_bytes();
        finish(&mut run, &mut mock);
        assert_eq!(mock.effects, 2);
        assert_eq!(count_method(&mock, "describe"), 2);
    }
}

#[test]
fn aggregate_result_that_exceeds_policy_wire_fails_closed() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment"), plan("b", "increment")],
    });
    mock.policy.push_back(x::Next::Calls {
        calls: vec![plan("never-scheduled", "finalize")],
    });
    mock.descriptor = Some(json!({"contract":"rintawa.execution-call@1","operations":[
        {"operation":"increment","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"read","examples":[],"preconditions":[],"limits":{}}
    ]}));
    // Individually valid ProviderReply, but too large as an aggregate result.
    mock.reply_value = Some(json!("z".repeat(40_000)));
    let mut run = run(&mock);
    run.profile.bindings[0].effect = x::Effect::Read;
    run.refresh_fixed_bytes();
    finish(&mut run, &mut mock);
    assert_eq!(count_method(&mock, "invoke"), 2);
    assert!(mock.calls.iter().all(|c| c["operation"] != "finalize"));
    assert_eq!(
        run.report(None).unwrap().error.unwrap().code,
        "message-too-large"
    );
}

#[test]
fn aliased_owner_calls_do_not_collide_but_other_owners_can_progress_concurrently() {
    let mut alias = plan("alias", "increment");
    alias.binding = "alias".into();
    let mut independent = plan("independent", "increment");
    independent.binding = "independent".into();
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("first", "increment"), alias, independent],
    });
    mock.reject_owner_overlap = true;
    mock.descriptor = Some(json!({"contract":"rintawa.execution-call@1","operations":[
        {"operation":"increment","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"read","examples":[],"preconditions":[],"limits":{}}
    ]}));
    let original = run(&mock);
    let mut profile = original.profile.clone();
    let mut targets = original.targets.clone();
    profile.bindings[0].effect = x::Effect::Read;
    let mut alias = profile.bindings[0].clone();
    alias.key = "alias".into();
    // Same component activation, different point. The Host checks incoming
    // capacity and expiration by owner principal, not declaration point.
    alias.target.point = "other-point".into();
    targets.insert(
        "alias".into(),
        Target {
            binding: alias.target.clone(),
            activation: 1,
        },
    );
    profile.bindings.push(alias);
    let mut independent = profile.bindings[0].clone();
    independent.key = "independent".into();
    let independent_target = target("independent");
    independent.target = independent_target.binding.clone();
    targets.insert("independent".into(), independent_target);
    profile.bindings.push(independent);
    let mut run = Run::new(
        original.id,
        original.profile_id,
        profile,
        original.policy,
        targets,
        (original.input_schema, original.input),
        mock.now,
    )
    .unwrap();
    finish(&mut run, &mut mock);
    let step = mock
        .calls
        .iter()
        .find(|c| c["method"] == "step" && c["sequence"] == "1")
        .unwrap();
    let results = step["results"].as_array().unwrap();
    assert_eq!(results.len(), 3);
    assert!(
        results.iter().all(|r| r["status"] == "completed"),
        "{results:?}"
    );
    assert_eq!(mock.effects, 3);
    assert_eq!(mock.peak_invokes, 2);
    assert_eq!(count_method(&mock, "invoke"), 3);
}

#[test]
fn ready_policy_and_read_transitions_admit_next_query_without_idle_tick() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("read", "increment")],
    });
    mock.descriptor = Some(json!({"contract":"rintawa.execution-call@1","operations":[
        {"operation":"increment","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"read","examples":[],"preconditions":[],"limits":{}}
    ]}));
    let mut run = run(&mock);
    run.profile.bindings[0].effect = x::Effect::Read;
    run.refresh_fixed_bytes();

    run.tick(&mut mock); // admit policy request
    let policy = run.query.unwrap();
    assert!(!mock.poll_counts.contains_key(&policy));

    run.tick(&mut mock); // consume policy; admit Describe
    assert_eq!(count_method(&mock, "describe"), 1);
    let (describe, _) = run.calls[0].query.unwrap();
    assert!(!mock.poll_counts.contains_key(&describe));

    run.tick(&mut mock); // consume Describe; admit Invoke
    assert_eq!(count_method(&mock, "invoke"), 1);
    let (invoke, _) = run.calls[0].query.unwrap();
    assert!(!mock.poll_counts.contains_key(&invoke));

    run.tick(&mut mock); // consume read; local release; submit next policy step
    assert!(run.calls.is_empty());
    assert_eq!(run.sequence, 2);
    assert_eq!(
        mock.calls.last().unwrap()["results"][0]["status"],
        "completed"
    );
    assert!(!mock.poll_counts.contains_key(&run.query.unwrap()));
    assert!(mock.poll_counts.values().all(|n| *n == 1));
    run.tick(&mut mock);
    assert!(run.finished());
}

#[test]
fn transitions_recheck_profile_activation_and_deadline_after_describe_before_invoke() {
    for reason in ["profile", "activation", "deadline"] {
        let mut mock = Mock::new(x::Next::Calls {
            calls: vec![plan("a", "increment")],
        });
        let mut run = run(&mock);
        run.tick(&mut mock);
        run.tick(&mut mock);
        let (handle, kind) = run.calls[0].query.unwrap();
        assert!(matches!(kind, QueryKind::Describe));
        mock.poll_change = Some((handle, reason));
        run.tick(&mut mock);
        assert_eq!(count_method(&mock, "invoke"), 0, "{reason}");
        finish(&mut run, &mut mock);
        assert_eq!(mock.effects, 0, "{reason}");
    }
}

#[test]
fn nonready_query_and_transient_admission_wait_instead_of_spinning() {
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    let mut run = run(&mock);
    run.tick(&mut mock);
    let policy = run.query.unwrap();
    mock.wait_handle = Some(policy);
    for expected in 1..=3 {
        run.tick(&mut mock);
        assert_eq!(mock.poll_counts[&policy], expected);
        assert_eq!(mock.calls.len(), 1);
    }
    mock.wait_handle = None;
    run.tick(&mut mock); // ready policy, Describe admitted
    let (describe, _) = run.calls[0].query.unwrap();
    mock.wait_handle = Some(describe);
    for expected in 1..=3 {
        run.tick(&mut mock);
        assert_eq!(mock.poll_counts[&describe], expected);
        assert_eq!(count_method(&mock, "invoke"), 0);
    }
    mock.wait_handle = None;
    mock.reject_admission = Some("invoke");
    run.tick(&mut mock); // ready Describe, Invoke tries admission once
    assert_eq!(count_method(&mock, "invoke"), 1);
    assert_eq!(mock.effects, 0);
    assert!(run.calls[0].query.is_none());
    finish(&mut run, &mut mock);
    assert_eq!(count_method(&mock, "invoke"), 2);
    assert_eq!(mock.effects, 1);
}

#[test]
fn cached_retained_accounting_matches_original_exact_serialization_across_lifecycle() {
    fn reference(run: &Run) -> usize {
        [&run.input, &run.continuation]
            .into_iter()
            .map(|v| v.to_string().len())
            .sum::<usize>()
            + run
                .calls
                .iter()
                .map(|c| {
                    serde_json::to_vec(&c.plan).unwrap().len()
                        + c.result
                            .as_ref()
                            .map_or(0, |r| serde_json::to_vec(r).unwrap().len())
                })
                .sum::<usize>()
            + run.described_operations.capacity() * std::mem::size_of::<u32>()
            + serde_json::to_vec(&run.targets).unwrap().len()
            + serde_json::to_vec(&run.policy).unwrap().len()
            + serde_json::to_vec(&run.used).unwrap().len()
            + run.input_schema.len()
            + run
                .calls
                .iter()
                .map(|c| {
                    serde_json::to_vec(&c.binding).unwrap().len()
                        + serde_json::to_vec(&c.target).unwrap().len()
                        + c.token.as_ref().map_or(0, String::len)
                        + c.cursor.as_ref().map_or(0, String::len)
                })
                .sum::<usize>()
            + serde_json::to_vec(&run.profile).unwrap().len()
            + serde_json::to_vec(&run.receipts).unwrap().len()
            + serde_json::to_vec(&run.results).unwrap().len()
            + serde_json::to_vec(&run.progress).unwrap().len()
    }
    let mut mock = Mock::new(x::Next::Calls {
        calls: vec![plan("a", "increment")],
    });
    mock.reply_value = Some(json!({"text":"☃\\".repeat(512)}));
    let mut run = run(&mock);
    for _ in 0..100 {
        assert_eq!(run.memory(), reference(&run));
        run.tick(&mut mock);
        if run.terminal.is_some() {
            break;
        }
    }
    assert!(run.terminal.is_some());
    assert_eq!(run.memory(), reference(&run));
}

#[test]
fn check_validates_the_pinned_descriptor_without_invocation_or_receipt() {
    for supported in [true, false] {
        let mut call = plan("check", "increment");
        call.input = Value::Null;
        let mut mock = Mock::new(x::Next::Check { call });
        if !supported {
            mock.descriptor = Some(json!({"contract":"rintawa.execution-call@1","operations":[
                {"operation":"increment","inputSchema":"example.other@1","outputSchema":"example.result@1","effect":"effect","examples":[],"preconditions":[],"limits":{}}
            ]}));
        }
        let mut run = run(&mock);
        finish(&mut run, &mut mock);
        assert_eq!(count_method(&mock, "describe"), 1);
        assert_eq!(count_method(&mock, "invoke"), 0);
        assert!(run.report(None).unwrap().progress.is_empty());
        let reply = &mock
            .calls
            .iter()
            .filter(|c| c["method"] == "step")
            .nth(1)
            .unwrap()["results"][0];
        assert_eq!(
            reply["status"],
            if supported { "completed" } else { "failed" }
        );
        assert!(reply["receipt"].is_null());
        if !supported {
            assert_eq!(reply["error"]["code"], "unsupported-operation");
        }
    }
}
