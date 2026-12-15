use serde_json::json;
fn main() {
    println!(
        "{}",
        json!({"format":1,"properties":[
        {"key":"rintawa.initiative.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]}
        ]})
    );
}
