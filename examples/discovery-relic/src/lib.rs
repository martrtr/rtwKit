//! Independent test contributor. Does not import the stock discovery observer.
use base64::{Engine as _,engine::general_purpose::URL_SAFE_NO_PAD};
use rintawa_discovery_contracts as d;
use rintawa_domain_operations::{Caller,Operations,Outcome};
use rintawa_execution_contracts as x;
use serde_json::{Value,json};
use std::cell::RefCell;
use uuid::Uuid;
use rintawa_guest_sdk::domain::{exports, rintawa};
use rintawa::engine::{registration,runtime_tasks};
use rintawa_guest_sdk::{host,runtime_context,transport,world_data,world_registration,world_system_snapshot};
use rintawa_execution_contracts::guest_admission as admission;
use rintawa_domain_operations::guest_reply as replies;
const KEY:&str="example.relic.record@1";
const WRITE:&str="example.relic.create@1";
const OWNER:&str="example.relic";
struct Backend;
struct Pending{ticket:u64,id:Uuid}
impl Drop for Pending{fn drop(&mut self){let _=world_data::close(self.ticket);}}
#[derive(Default)]struct State{task:Option<u64>,declaration:Option<u64>,ops:Operations<Pending>,replies:replies::Replies}
thread_local!{static STATE:RefCell<State>=RefCell::new(State::default());}
fn data(raw:String)->Result<Value,&'static str>{Ok(x::decode::<Value>(raw.as_bytes())?["data"].clone())}
fn who(p:&runtime_context::Principal)->Caller{Caller{instance_id:p.instance_id.clone(),component_id:p.component_id.clone(),activation:p.activation}}
impl State{
 fn dispatch(&mut self,p:&runtime_context::Principal,bytes:&[u8])->Result<Value,&'static str>{
  use d::Request::*;
  match x::decode::<d::Request>(bytes)?{
    Describe=>Ok(json!(d::Descriptor{kind:"example.relic".into(),label:"Relic".into(),editor_label:"Relics".into(),guidance:"A named magical relic explicitly presented in the current story.".into(),attach_to_scene:true,setup:Some(d::Setup{guidance:"Individually named magical relics.".into(),fields:Default::default()})})),
    ListKnown{after}=>{
      let rows=world_data::find_properties(KEY,after.map(|id|id.to_string()).as_deref(),16).map_err(|_|"unavailable")?;
      let mut items=vec![];let mut next=Value::Null;
      for row in rows{let v=x::decode::<Value>(row.as_bytes())?;next=v["item"].clone();items.push(json!({"itemId":v["item"],"name":v["data"]["name"]}));}
      if items.len()<16{next=Value::Null}Ok(json!({"items":items,"next":next}))
    }
    GetDiscovered{item_id}=>{
      let raw=world_data::load_property(&item_id.to_string(),KEY).map_err(|_|"unavailable")?.ok_or("not-found")?;
      Ok(json!({"itemId":item_id,"name":data(raw)?["name"]}))
    }
    BeginEnsureDiscovered{item_id,name,description,fields}=>{
                if !fields.is_empty(){return Err("invalid-request")}
      if !admission::permits(OWNER,p,d::CREATE){return Err("access-denied")}
      if !d::valid_proposal(item_id,&name,&description)||self.ops.len()>=16{return Err("invalid-request")}
      let token=URL_SAFE_NO_PAD.encode(host::random_bytes(32).map_err(|_|"unavailable")?);
      let ticket=world_data::submit(WRITE,&json!({"itemId":item_id,"name":name,"description":description}).to_string()).map_err(|_|"unavailable")?;
      self.ops.admit(token.clone(),who(p),Pending{ticket,id:item_id}).map_err(|_|"limit-exceeded")?;
      Ok(json!({"status":"pending","operation":token,"itemIds":[item_id]}))
    }
    Status{operation}=>Ok(self.ops.status(&operation,&who(p)).map_err(|_|"invalid-operation")?.map(|o|json!(o)).unwrap_or_else(||json!({"status":"pending"}))),
    Release{operation}=>{self.ops.release(&operation,&who(p)).map_err(|_|"invalid-operation")?;Ok(Value::Null)}
  }
 }
}
impl exports::rintawa::engine::guest::Guest for Backend{
 fn register(){
  registration::define_contract(d::CONTRACT,1,registration::ResolutionPolicy::Multiple).unwrap();
  registration::provide_contract(d::CONTRACT,1,&[]).unwrap();
  admission::register(OWNER);
  for(id,kind)in [("example.relic.record",world_registration::SchemaKind::Property),("example.relic.create",world_registration::SchemaKind::Command)]{
   world_registration::register_world_schema(id,1,kind,world_registration::SchemaOwnership::Exclusive,"{\"type\":\"object\"}").unwrap();
  }
 }
 fn start(){STATE.with_borrow_mut(|s|{*s=State::default();s.task=Some(runtime_tasks::spawn_periodic(20).unwrap())});}
 fn stop(){STATE.with_borrow_mut(|s|*s=State::default());}
}
impl exports::rintawa::engine::world_system::Guest for Backend{
 fn evaluate(command:String)->Result<String,exports::rintawa::engine::world_system::Error>{
  let result=(||->Result<Value,&'static str>{
    let e=x::decode::<Value>(command.as_bytes())?;
    if let Some(tx)=admission::evaluate(OWNER,&e)?{return Ok(tx)}
    if e["schema"]!=WRITE{return Err("invalid-command")}
    let p=&e["payload"];let id:Uuid=serde_json::from_value(p["itemId"].clone()).map_err(|_|"invalid-command")?;
    let name=p["name"].as_str().ok_or("invalid-command")?;let description=p["description"].as_str().ok_or("invalid-command")?;
    if !d::valid_proposal(id,name,description){return Err("invalid-command")}
    let value=json!({"name":name,"description":description});
    if let Some(raw)=world_system_snapshot::load_property(&id.to_string(),KEY).map_err(|_|"snapshot-unavailable")?{
      if data(raw)?==value{return Ok(json!({"changes":[]}))}return Err("conflicting-initialization")
    }
    if world_system_snapshot::load_item(&id.to_string()).map_err(|_|"snapshot-unavailable")?.is_some(){return Err("item-exists")}
    Ok(json!({"changes":[{"operation":"create-object","id":id},{"operation":"set-property","item":id,"key":{"id":"example.relic.record","version":1},"data":value}]}))
  })();
  result.map(|v|v.to_string()).map_err(|e|exports::rintawa::engine::world_system::Error::Rejected(e.into()))
 }
}
impl exports::rintawa::engine::task_handler::Guest for Backend{
 fn on_task(task:u64){STATE.with_borrow_mut(|s|{
   if s.task!=Some(task){return}
   for token in s.ops.pending_ids(){let w=s.ops.work_mut(&token).unwrap();let id=w.id.to_string();let outcome=match world_data::poll(w.ticket){
    Ok(world_data::TicketStatus::Pending)=>continue,Ok(world_data::TicketStatus::Committed)=>Outcome::Committed{item_ids:vec![id]},Ok(world_data::TicketStatus::Failed(reason))=>Outcome::Failed{reason},Err(_)=>Outcome::Unknown{item_ids:vec![id]}};
    let _=s.ops.finish(&token,outcome);
   }
   let Some(declaration)=s.declaration else{s.declaration=transport::declare_polled(d::POINT).ok();return};
   for _ in 0..2{if !s.replies.flush(){break}let Ok(Some(q))=transport::next_query(declaration)else{break};
     let reply=match s.dispatch(&q.caller,&q.payload){Ok(v)=>json!({"ok":true,"value":v}),Err(code)=>json!({"ok":false,"error":{"code":code}})};
     if !s.replies.send(q.handle,Some(reply.to_string().as_bytes())){break}
   }
 });}
}
rintawa_guest_sdk::domain::export!(Backend with_types_in rintawa_guest_sdk::domain);
