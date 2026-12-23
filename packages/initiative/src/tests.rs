use super::*;
fn plan() -> Plan {
    Plan {
        conversation_id: Uuid::from_u128(1),
        recipient: Uuid::from_u128(2),
        max_runs: 2,
        cooldown_ms: 10000,
        timer: Some(Timer {
            min_ms: 5000,
            max_ms: 8000,
        }),
        event: None,
    }
}
fn event_plan() -> Plan {
    Plan {
        event: Some(Filter {
            source: "adapter".into(),
            types: vec!["player.return".into()],
            min_importance: 0.5,
        }),
        timer: None,
        ..plan()
    }
}
fn start(r: &mut Rule, now: u64) {
    assert_eq!(r.phase, Configuration);
    r.receive(json!({"inputSchema":"rintawa.narrative.request@1","profileId":"profile","config":{"maxOutputs":3,"modelChoice":"fixture"}}),now,0).unwrap();
    r.receive(
        json!({"conversation":{"revision":"9","lastEntryId":null}}),
        now,
        0,
    )
    .unwrap();
    let call = r.request(|| Ok("token".into())).unwrap();
    assert_eq!(call["input"]["requestedSubject"], json!(r.plan.recipient));
    assert_eq!(
        call["input"]["config"],
        json!({"maxOutputs":1,"modelChoice":"fixture"})
    );
    assert_eq!(
        call["input"]["request"]["trigger"],
        json!({"kind":"continue","expectedRevision":"9","expectedHead":null})
    );
    r.receive(json!({"operation":"token","deadlineMillis":20000}), now, 0)
        .unwrap();
    assert_eq!(r.phase, Running);
}
fn complete(r: &mut Rule, now: u64) {
    r.receive(json!({"status":"completed"}), now, 0).unwrap();
    assert_eq!(r.phase, Release);
    r.receive(json!({}), now, 0).unwrap();
}
#[test]
fn random_bounds_cooldown_and_finite_attempt_budget() {
    let mut r = Rule::new(plan(), 0, u32::MAX).unwrap();
    assert!(!r.ready(7999));
    assert!(r.ready(8000));
    start(&mut r, 8000);
    complete(&mut r, 9000);
    assert_eq!(r.due, Some(14000));
    assert!(!r.ready(18999));
    assert!(r.ready(19000));
    start(&mut r, 19000);
    complete(&mut r, 20000);
    assert_eq!(r.phase, Stopped);
    assert_eq!(r.completed, 2);
    assert!(!r.ready(u64::MAX));
}
#[test]
fn event_page_triggers_one_turn_and_cursor_advances() {
    let mut r = Rule::new(event_plan(), 0, 0).unwrap();
    assert_eq!(r.phase, Subscribe);
    r.receive(json!({"cursor":"1"}), 0, 0).unwrap();
    assert!(r.ready(1000));
    assert_eq!(r.request(|| unreachable!()).unwrap()["after"], "1");
    r.receive(json!({"cursor":"3","items":[{},{}]}), 1000, 0)
        .unwrap();
    start(&mut r, 1000);
    complete(&mut r, 2000);
    assert!(!r.ready(11999));
    assert!(r.ready(12000));
    assert_eq!(r.request(|| unreachable!()).unwrap()["after"], "3");
    r.receive(json!({"cursor":"3","items":[]}), 12000, 0)
        .unwrap();
    assert_eq!(r.phase, Waiting);
    r.stop();
    assert_eq!(r.phase, Unsubscribe);
    r.receive(json!({}), 12000, 0).unwrap();
    assert_eq!(r.phase, Stopped);
}
#[test]
fn uncertain_start_is_never_resubmitted() {
    let mut r = Rule::new(plan(), 0, 0).unwrap();
    r.phase = Begin;
    r.request(|| Ok("unknown".into())).unwrap();
    r.fail("owner-timeout");
    assert_eq!(
        r.request(|| unreachable!()).unwrap(),
        json!({"method":"release","operation":"unknown"})
    );
    r.receive(json!({}), 10000, 0).unwrap();
    assert_eq!(r.phase, Stopped);
    assert_eq!(r.status()["error"], "owner-timeout");
}
#[test]
fn disarm_during_execution_observes_and_releases_without_rearming() {
    let mut r = Rule::new(plan(), 0, 0).unwrap();
    assert!(r.ready(9000));
    start(&mut r, 9000);
    r.stop();
    assert_eq!(r.phase, Running);
    complete(&mut r, 10000);
    assert_eq!(r.phase, Stopped);
}
#[test]
fn invalid_or_unbounded_plans_are_rejected() {
    for p in [
        Plan {
            timer: None,
            ..plan()
        },
        Plan {
            cooldown_ms: 0,
            ..plan()
        },
        Plan {
            max_runs: 25,
            ..plan()
        },
        Plan {
            timer: Some(Timer {
                min_ms: 6000,
                max_ms: 5000,
            }),
            ..plan()
        },
    ] {
        assert!(Rule::new(p, 0, 0).is_err());
    }
}
#[test]
fn simultaneous_timer_and_event_advance_one_cursor_for_one_turn() {
    let mut r = Rule::new(
        Plan {
            timer: plan().timer,
            ..event_plan()
        },
        0,
        0,
    )
    .unwrap();
    r.receive(json!({"cursor":"1"}), 0, 0).unwrap();
    assert!(r.ready(5000));
    assert_eq!(r.phase, Read);
    r.receive(json!({"cursor":"2","items":[{}]}), 5000, 0)
        .unwrap();
    start(&mut r, 5000);
    complete(&mut r, 6000);
    assert_eq!(r.completed, 1);
    assert!(r.ready(16000));
    assert_eq!(r.request(|| unreachable!()).unwrap()["after"], "2");
    r.receive(json!({"cursor":"2","items":[]}), 16000, 0)
        .unwrap();
    assert_eq!(r.phase, Configuration);
}
#[test]
fn stalled_execution_has_a_bounded_observation_window() {
    let mut r = Rule::new(plan(), 0, 0).unwrap();
    assert!(r.ready(5000));
    start(&mut r, 5000);
    assert_eq!(
        r.receive(json!({"status":"pending"}), 35000, 0),
        Err("execution-timeout")
    );
}
