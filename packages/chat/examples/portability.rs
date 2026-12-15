use rintawa_chat::model;
use serde_json::json;

fn main() {
    let mut properties = model::property_schemas()
        .into_iter()
        .chain(rintawa_chat::attribution::property_schemas())
        .map(|(key, version, schema)| {
            json!({
                "key": format!("{key}@{version}"),
                "componentId": "backend",
                "schema": schema,
                "assetRefs": "browser-v1",
                "portable": true
            })
        })
        .collect::<Vec<_>>();
    properties.push(json!({"key":rintawa_chat::execution::EXPRESSION,"componentId":"backend","schema":rintawa_character_expression::schema(),"assetRefs":"native","portable":true}));
    properties.push(json!({"key":rintawa_chat::opening::KEY,"componentId":"backend","schema":rintawa_chat::opening::property_schema(),"assetRefs":"native","portable":true}));
    properties.push(json!({"key":"rintawa.chat.admission@1","componentId":"backend","schema":rintawa_execution_contracts::acl_schema(),"assetRefs":"native","portable":true,"instanceRefs":["/entries/*/subject/instanceId"]}));
    properties.push(json!({"key":rintawa_chat::configuration::KEY,"componentId":"backend","schema":rintawa_chat::configuration::schema(),"assetRefs":"native","portable":true}));
    println!("{}", json!({"format": 1, "properties": properties}));
}
