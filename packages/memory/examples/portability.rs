use rintawa_memory::model::{self, RECORD, SUBSCRIPTION};
use serde_json::json;
fn main() {
    let mut properties = [(rintawa_memory::enrollment::POLICY,rintawa_memory::enrollment::policy_schema()),(rintawa_memory::cognition::STATE,rintawa_memory::cognition::state_schema()),(rintawa_memory::extraction::STATE,rintawa_memory::extraction::state_schema()),(rintawa_memory::extraction::RECORD,rintawa_memory::extraction::record_schema()),(rintawa_memory::automatic::POLICY,rintawa_memory::automatic::policy_schema()),(rintawa_memory::automatic::STATE,rintawa_memory::automatic::schema()),(rintawa_memory::cycles::STATE,rintawa_memory::cycles::state_schema()),(rintawa_memory::affect::STATE,rintawa_memory::affect::state_schema()),(rintawa_memory::affect::APPRAISAL,rintawa_memory::affect::appraisal_schema()),(model::NARRATION,model::narration_schema()),(SUBSCRIPTION,model::subscription_schema()),(RECORD,model::record_schema())].map(|(key,schema)| json!({"key":key,"componentId":"backend","schema":schema,"assetRefs":"native","portable":true})).to_vec();
    properties.push(json!({"key":"rintawa.memory.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]}));
    println!("{}", json!({"format":1,"properties":properties}));
}
