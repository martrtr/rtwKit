use rintawa_world_discovery::journal::*;
use serde_json::json;
fn main() {
    println!(
        "{}",
        json!({"format":1,"properties":[
            {"key":"rintawa.discovery.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"browser-v1","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]},
            {"key":POLICY,"componentId":"backend","schema":policy_schema(),"assetRefs":"browser-v1","portable":true},
            {"key":JOURNAL,"componentId":"backend","schema":journal_schema(),"assetRefs":"browser-v1","portable":true},
            {"key":PROVENANCE,"componentId":"backend","schema":provenance_schema(),"assetRefs":"browser-v1","portable":true}
        ]})
    );
}
