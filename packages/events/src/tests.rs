use super::*;
const ID: &str = "ac1c09a2-e9d4-45de-af86-aa8120dc7bc0";
const OTHER: &str = "af393b65-b530-411c-a59f-534faff4954f";
fn caller() -> x::Subject {
    x::Subject {
        instance_id: "garden".into(),
        component_id: "sensor".into(),
    }
}
fn call(inbox: &mut Inbox, v: Value, now: u64) -> Value {
    inbox
        .dispatch(&x::encode(&v).unwrap(), &caller(), |_| true, now)
        .unwrap()
}
fn subscription() -> Value {
    json!({"op":"subscribe","recipient":ID,"source":"garden","types":["plant.bloom"],"minImportance":0.5})
}
fn event() -> Value {
    json!({"op":"publish","event":{"source":"garden","type":"plant.bloom","actor":"rose","recipient":ID,"importance":0.8,"payload":{"color":"red"},"ttlMs":10000}})
}
fn projection() -> Value {
    json!({"subjects":[ID],"budgetBytes":4096})
}
fn subscribed() -> Inbox {
    let mut inbox = Inbox::default();
    call(&mut inbox, subscription(), 0);
    inbox
}
#[test]
fn permissions_and_source_are_independent() {
    let mut inbox = subscribed();
    for v in [
        event(),
        subscription(),
        json!({"op":"unsubscribe","recipient":ID,"source":"garden"}),
    ] {
        assert_eq!(
            inbox.dispatch(&x::encode(&v).unwrap(), &caller(), |_| false, 0),
            Err("access-denied")
        );
    }
    let mut spoof = event();
    spoof["event"]["source"] = json!("another");
    assert_eq!(
        inbox.dispatch(
            &x::encode(&spoof).unwrap(),
            &caller(),
            |op| op == "publish",
            0
        ),
        Err("access-denied")
    );
    assert!(inbox.pending.is_empty());
}
#[test]
fn filters_and_subject_isolation() {
    let mut inbox = subscribed();
    for (key, value) in [
        ("recipient", json!(OTHER)),
        ("importance", json!(0.4)),
        ("type", json!("plant.water")),
    ] {
        let mut v = event();
        v["event"][key] = value;
        assert_eq!(call(&mut inbox, v, 0)["status"], "filtered");
    }
    assert_eq!(call(&mut inbox, event(), 0)["status"], "accepted");
    for subjects in [json!([]), json!([OTHER])] {
        let result = inbox
            .context(
                "collect",
                json!({"subjects":subjects,"budgetBytes":4096}),
                1,
            )
            .unwrap();
        assert_eq!(result["contributions"], json!([]));
    }
    assert!(
        inbox
            .context(
                "collect",
                json!({"subjects":[ID,OTHER],"budgetBytes":4096}),
                1
            )
            .is_err()
    );
    let mut stricter = subscription();
    stricter["minImportance"] = json!(0.9);
    call(&mut inbox, stricter, 1);
    assert!(inbox.pending.is_empty());
    call(&mut inbox, subscription(), 2);
    call(&mut inbox, event(), 2);
    call(
        &mut inbox,
        json!({"op":"unsubscribe","source":"garden","recipient":ID}),
        3,
    );
    assert!(inbox.pending.is_empty());
    assert_eq!(call(&mut inbox, event(), 4)["status"], "filtered");
}
#[test]
fn repeat_window_and_fixed_expiry() {
    let mut inbox = subscribed();
    call(&mut inbox, event(), 0);
    assert_eq!(call(&mut inbox, event(), 4999)["count"], 2);
    assert_eq!(call(&mut inbox, event(), 5000)["status"], "accepted");
    let mut other = event();
    other["event"]["payload"]["color"] = json!("blue");
    assert_eq!(call(&mut inbox, other, 5000)["status"], "accepted");
    assert_eq!(inbox.pending.len(), 3);
    inbox.expire(10000);
    assert_eq!(inbox.pending.len(), 2);
    inbox.expire(15000);
    assert!(inbox.pending.is_empty());
}
#[test]
fn policy_facts_and_revalidation() {
    let mut inbox = subscribed();
    call(&mut inbox, event(), 0);
    let result = inbox.context("collect", projection(), 1).unwrap();
    let c = &result["contributions"][0];
    assert_eq!(c["schema"], "rintawa.context.facts@1");
    assert_eq!(c["value"]["sourceRefs"], json!([ID]));
    let text: Value = serde_json::from_str(c["value"]["text"].as_str().unwrap()).unwrap();
    assert_eq!(text["externalEvent"], event()["event"]);
    let check = json!({"projection":projection(),"captures":[{"id":c["id"],"revision":c["revision"],"provenance":c["provenance"]}]});
    assert_eq!(
        inbox.context("revalidate", check.clone(), 2).unwrap(),
        json!({"valid":true})
    );
    call(&mut inbox, event(), 3);
    assert_eq!(
        inbox.context("revalidate", check.clone(), 4),
        Err("stale-context")
    );
    assert_eq!(
        inbox.context("revalidate", check, 10000),
        Err("stale-context")
    );
}
#[test]
fn budget_prefers_important_facts() {
    let mut inbox = subscribed();
    call(&mut inbox, event(), 0);
    let mut v = event();
    v["event"]["importance"] = json!(0.5);
    call(&mut inbox, v, 1);
    let mut request = projection();
    request["budgetBytes"] = json!(700);
    let result = inbox.context("collect", request, 1).unwrap();
    assert!(x::encode(&result).unwrap().len() <= 700);
    assert_eq!(result["complete"], false);
    assert_eq!(result["contributions"].as_array().unwrap().len(), 1);
    assert!(
        result["contributions"][0]["value"]["text"]
            .as_str()
            .unwrap()
            .contains("0.8")
    );
}
#[test]
fn rejects_malformed_events_before_storage() {
    let mut inbox = subscribed();
    for (key, value) in [
        ("recipient", json!("bad")),
        ("importance", json!(1.1)),
        ("ttlMs", json!(0)),
        ("ttlMs", json!(3600001)),
        ("payload", json!({"data":"a".repeat(4096)})),
        ("actor", json!("")),
        ("unknown", json!(1)),
    ] {
        let mut v = event();
        v["event"][key] = value;
        assert!(
            inbox
                .dispatch(&x::encode(&v).unwrap(), &caller(), |_| true, 0)
                .is_err()
        );
    }
    assert!(inbox.pending.is_empty());
}
