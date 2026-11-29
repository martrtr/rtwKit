fn main() {
    let mut properties=rintawa_scenes::model::property_schemas().into_iter().map(|(key,schema)|serde_json::json!({"key":key,"componentId":"backend","schema":schema,"assetRefs":"native","portable":true})).collect::<Vec<_>>();
    properties.push(serde_json::json!({"key":"rintawa.scenes.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]}));
    properties.push(serde_json::json!({"key":rintawa_scenes::selection::KEY,"componentId":"backend","schema":rintawa_scenes::selection::property_schema(),"assetRefs":"native","portable":true}));
    println!(
        "{}",
        serde_json::json!({"format":1,"properties":properties})
    );
}
