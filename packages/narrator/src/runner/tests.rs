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

        let response = if request["method"] == "status" && self.lose_status_reply {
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
            Ok(json!({"contract":"rintawa.execution-call@1","operations":[
                {"operation":"increment","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"effect","examples":[],"preconditions":[],"limits":{}},
                {"operation":"finalize","inputSchema":"example.action@1","outputSchema":"example.result@1","effect":"effect","examples":[],"preconditions":[],"limits":{}}
            ]}))
        } else {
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
                    json!({"counter":self.effects}),
                    json!({"receipt":self.effects}),
                ))
                .unwrap())
            }
        };
        self.next += 1;
        self.replies.insert(self.next, response);
        Ok(self.next)
    }
    fn poll(&mut self, _: &Target, id: u64) -> Result<Option<Value>, &'static str> {
        self.replies.remove(&id).unwrap().map(Some)
    }
    fn close(&mut self, id: u64) {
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
    run.calls.push(Call {
        plan: plan("a", "increment"),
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
