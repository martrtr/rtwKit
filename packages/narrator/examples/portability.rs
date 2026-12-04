fn main() {
    let mut properties=rintawa_narrator::model::schemas().into_iter().map(|(key,schema)|serde_json::json!({"key":key,"componentId":"backend","schema":schema,"assetRefs":"browser-v1","portable":true})).collect::<Vec<_>>();
    properties.push(serde_json::json!({"key":"rintawa.narrator.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"browser-v1","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]}));
    println!(
        "{}",
        serde_json::json!({"format":1,"properties":properties})
    );
}
