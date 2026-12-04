use rintawa_character::model;
use serde_json::json;
fn main() {
    println!(
        "{}",
        json!({"format":1,"properties":[
            {"key":"rintawa.character.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"browser-v1","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]},
            {"key":model::PROFILE,"componentId":"backend","schema":model::profile_schema(),"assetRefs":"browser-v1","portable":true}
        ]})
    );
}
