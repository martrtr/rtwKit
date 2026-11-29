fn main() {
    let properties = vec![
        serde_json::json!({"key":"rintawa.execution.profile@1","componentId":"backend","schema":rintawa_execution_contracts::profile_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/policy/instanceId","/bindings/*/target/instanceId"]}),
        serde_json::json!({"key":"rintawa.execution.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]}),
    ];
    println!(
        "{}",
        serde_json::json!({"format":1,"properties":properties})
    );
}
