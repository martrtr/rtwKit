use rintawa_world_atlas::{
    lore,
    model::{self, LOCATION},
};
use serde_json::json;
fn main() {
    let mut properties = [(LOCATION, model::record_schema()), (lore::KEY,lore::schema())].map(|(key, schema)| json!({"key":key,"componentId":"backend","schema":schema,"assetRefs":"browser-v1","portable":true})).to_vec();
    properties.push(json!({"key":"rintawa.world-atlas.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"browser-v1","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]}));
    println!("{}", json!({"format":1,"properties":properties}));
}
