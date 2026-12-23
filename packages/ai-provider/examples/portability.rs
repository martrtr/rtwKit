use serde_json::json;
fn main() {
    println!(
        "{}",
        json!({"format":1,"properties":[
            {"key":"rintawa.ai-provider.admission@2","componentId":"backend","schema":rintawa_inference_provider::policy_schema::admission_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/entries/*/target/instanceId","/entries/*/subject/instanceId"]},
            {"key":"rintawa.ai-provider.defaults@1","componentId":"backend","schema":rintawa_inference_provider::policy_schema::defaults_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/entries/*/target/instanceId"]}
        ]})
    );
}
