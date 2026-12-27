import test from 'node:test';
import assert from 'node:assert/strict';
import { messageActions,invokeMessageAction } from '../src/actions.ts';
const provider={instanceId:'owner',componentId:'backend',activation:'7'};
const descriptor={actionPoint:'owner/action/v1',actions:[{id:'inspect',label:'Inspect',order:0}]};
const reply=(value,source=provider)=>({provider:source,payload:new TextEncoder().encode(JSON.stringify(value))});
const envelope=value=>[new TextEncoder().encode(JSON.stringify({ok:true,value}))];
const context={conversationId:'00000000-0000-7000-8000-000000000001',messageId:'00000000-0000-7000-8000-000000000002',expectedRevision:'1',entryId:'00000000-0000-7000-8000-000000000003',conversationRevision:'1',sourceFormat:'rintawa.chat.source@4',sourceHeadEntryId:'00000000-0000-7000-8000-000000000003'};
test('backend actions retain only Native source and reject duplicate/malformed descriptors as a whole',async()=>{
 let value=await messageActions({querySourced:async()=>[reply(descriptor)]});assert.deepEqual(value.items[0].provider,provider);assert.equal(value.items[0].point,descriptor.actionPoint);
 for(const replies of [[reply(descriptor),reply(descriptor)],[reply({...descriptor,instanceId:'forged'})],[reply({...descriptor,actionPoint:'other/**'})],[reply({...descriptor,actions:[descriptor.actions[0],descriptor.actions[0]]})],[reply({...descriptor,actions:[{id:'x',label:'x',order:Infinity}]})]]){value=await messageActions({querySourced:async()=>replies});assert.deepEqual(value.items,[]);assert.ok(value.rejected);}
});
test('invocation is directed to discovered principal and inert captured context without fanout',async()=>{
 const action=(await messageActions({querySourced:async()=>[reply(descriptor)]})).items[0];const calls=[];
 const client={queryPeer:async(point,payload,expected)=>{calls.push({point,call:JSON.parse(new TextDecoder().decode(payload)),expected});return envelope({status:'completed',message:'Done'});},query:()=>assert.fail('fanout')};
 assert.equal(await invokeMessageAction(client,action,context,new AbortController().signal),'Done');assert.deepEqual(calls,[{point:descriptor.actionPoint,call:{method:'invoke',actionId:'inspect',context},expected:provider}]);
});
test('unknown invocation never retries; released pending result stays tied to original operation',async()=>{
 const action=(await messageActions({querySourced:async()=>[reply(descriptor)]})).items[0];let begins=0;
 await assert.rejects(invokeMessageAction({queryPeer:async()=>{begins++;throw Error('lost');}},action,context,new AbortController().signal),/lost/);assert.equal(begins,1);
 const calls=[],operation='x'.repeat(43);const controller=new AbortController();
 const client={queryPeer:async(_p,bytes)=>{const call=JSON.parse(new TextDecoder().decode(bytes));calls.push(call);if(call.method==='invoke'){controller.abort();return envelope({status:'pending',operation});}return envelope(null);}};
 await assert.rejects(invokeMessageAction(client,action,context,controller.signal),e=>e.name==='AbortError');await new Promise(r=>setTimeout(r,0));assert.deepEqual(calls.map(c=>c.method),['invoke','release']);assert.equal(calls[1].operation,operation);
});

test('supplemental action labels are inert and cannot assert a target',async()=>{
 const read=data=>messageActions({querySourced:async()=>[reply(data)]});
 const action={...descriptor.actions[0],translations:{fr:'Voir'}};
 const {items}=await read({...descriptor,category:'tools',actions:[action]});
 assert.equal(items[0].label,'Inspect');
 assert.deepEqual(items[0].provider,provider);
 assert.equal('translations' in items[0],false);
 for(const invalid of [{provider},{activation:'1'},{shareText:true}])
   assert.equal((await read({...descriptor,actions:[{...action,...invalid}]})).rejected,1);
});

test('actions reject terminal handle substitution and release the initial handle once',async()=>{
  const action=(await messageActions({querySourced:async()=>[reply(descriptor)]})).items[0];
  const token='x'.repeat(43), calls=[];
  const client={queryPeer:async(_,bytes,peer)=>{
    assert.deepEqual(peer,provider);
    const call=JSON.parse(new TextDecoder().decode(bytes)); calls.push(call);
    if(call.method==='invoke')return envelope({status:'pending',operation:token});
    if(call.method==='status')return envelope({status:'completed',message:'Wrong job',operation:'y'.repeat(43)});
    return envelope(null);
  }};
  await assert.rejects(invokeMessageAction(client,action,context,new AbortController().signal),{code:'protocol-error'});
  assert.deepEqual(calls.map(c=>c.method),['invoke','status','release']);
  assert.deepEqual(calls.slice(1).map(c=>c.operation),[token,token]);
});

test('unconfirmed action failures preserve uncertainty, even on peer rejection',async()=>{
  const action=(await messageActions({querySourced:async()=>[reply(descriptor)]})).items[0];
  for(const outcome of [undefined,'unknown','partial','not-started']){
    const client={queryPeer:async()=>[reply({ok:false,error:{code:'rejected',outcome}}).payload]};
    await assert.rejects(invokeMessageAction(client,action,context,new AbortController().signal),{code:'rejected',outcome:outcome??'unknown'});
  }
});
