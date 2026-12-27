import test from 'node:test';
import { Client, encodeBytes, decodeBytes } from '@rintawa/bridge';
import assert from 'node:assert/strict';
import { ExecutionClient, ExecutionAdmissionUnknown, DomainError } from '../src/index.ts';
const first={instanceId:'executor-a',componentId:'backend',activation:'7'};
const other={...first,instanceId:'executor-b',activation:'8'};
const execution=queryPeer=>new ExecutionClient({request:async()=>[first],queryPeer});
const token='x'.repeat(43),operation={operation:token,provider:first,deadlineMillis:120000};
const encoded=value=>[new TextEncoder().encode(JSON.stringify({ok:true,value}))];
const row=(sequence,kind='receipt')=>({sequence,callId:'call',kind,schema:'example@1',value:{committed:true}});
const status=(progress=[],result={done:true})=>({status:'completed',progress,next:progress.at(-1)?.sequence??null,result,error:null});
test('execution drains all terminal receipt pages before returning the final result',async()=>{
 const calls=[],seen=[];let n=0;
 const client=execution(async(point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);assert.equal(point,'rintawa/execution/v3');return encoded(++n===1?status([row('1')],null):n===2?status([row('2')],null):status());});
 assert.equal((await client.observe(operation,undefined,r=>seen.push(r.sequence))).status,'completed');assert.deepEqual(seen,['1','2']);assert.deepEqual(calls.map(c=>c.after),[null,'1','2']);assert.ok(calls.every(c=>c.method==='status'));
});
test('lost begin is recovered by exact read, never a second mutation',async()=>{
 const calls=[];const client=execution(async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);if(q.method==='begin')throw new DomainError('unavailable');return encoded({status:'pending',operation:q.operation,deadlineMillis:120000});});
 const admitted=await client.begin('profile','input@1',{});
 assert.deepEqual(calls.map(q=>q.method),['begin','recover']);assert.match(admitted.operation,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(calls[0].operation,calls[1].operation);assert.equal(admitted.operation,calls[0].operation);
});
test('unconfirmed exact identity is preserved; a known rejection does not recover or replay',async()=>{
 const calls=[];const client=execution(async(_point,bytes)=>{calls.push(JSON.parse(new TextDecoder().decode(bytes)));throw new DomainError('unavailable');});
 await assert.rejects(client.begin('profile','input@1',{}),e=>e instanceof ExecutionAdmissionUnknown&&e.operation===calls[0].operation);
 assert.deepEqual(calls.map(q=>q.method),['begin','recover']);assert.equal(calls[1].operation,calls[0].operation);
 let n=0;const rejected=execution(async()=>{n++;throw new DomainError('access-denied','not-started');});
 await assert.rejects(rejected.begin('profile','input@1',{}),e=>e.outcome==='not-started');assert.equal(n,1);
});
test('execution expired cursor rereads snapshots without duplicate effects or progress delivery',async()=>{
 let n=0;const seen=[];const client=execution(async()=>{n++;if(n===1)return encoded({...status([row('1')]),status:'pending'});if(n===2)return [new TextEncoder().encode('{"ok":false,"error":{"code":"cursor-expired"}}')];if(n===3)return encoded(status([row('1'),row('2')]));return encoded(status());});
 await client.observe(operation,undefined,r=>seen.push(r.sequence));assert.deepEqual(seen,['1','2']);assert.equal(n,4);
});
test('execution rejects malformed status cursor instead of guessing or restarting',async()=>{const client=execution(async()=>encoded({...status([row('2')]),next:'1'}));await assert.rejects(client.status(operation,null),e=>e.code==='execution-protocol-error');});
test('execution observation follows the admitted budget beyond the old 150 second cutoff',async t=>{
 let now=0,n=0;t.mock.method(performance,'now',()=>now);
 const client=execution(async()=>{if(++n===1){now=200000;return encoded({...status(),status:'pending'});}return encoded(status());});
 assert.equal((await client.observe({operation:token,provider:first,deadlineMillis:900000})).status,'completed');assert.equal(n,2);
});
test('execution admission validates the exact identity and authoritative deadline',async()=>{
 for(const budget of [undefined,0,900001,1.5,'900000']){
  const calls=[];const client=execution(async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);return encoded({status:'pending',operation:q.operation,deadlineMillis:budget});});
  await assert.rejects(client.begin('profile','input@1',{}),e=>e instanceof ExecutionAdmissionUnknown);
  assert.deepEqual(calls.map(q=>q.method),['begin','recover']);
 }
 let chosen;
 const client=execution(async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));chosen=q.operation;return encoded({status:'pending',operation:chosen,deadlineMillis:900000});});
 assert.deepEqual(await client.begin('profile','input@1',{}),{operation:chosen,provider:first,deadlineMillis:900000});
 const wrong=execution(async()=>encoded({status:'pending',operation:token,deadlineMillis:900000}));
 await assert.rejects(wrong.begin('profile','input@1',{}),e=>e instanceof ExecutionAdmissionUnknown);
});
test('maintenance busy is the only retried admission and uses the same exact token',async()=>{
 const calls=[];const client=execution(async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);if(calls.length===1)return [new TextEncoder().encode('{"ok":false,"error":{"code":"maintenance-busy"}}')];return encoded({status:'pending',operation:q.operation,deadlineMillis:900000});});
 const result=await client.begin('profile','input@1',{});
 assert.equal(calls.length,2);assert.equal(calls[0].operation,calls[1].operation);assert.equal(result.operation,calls[0].operation);
});
test('stopping while maintenance is busy does not admit a run',async()=>{
 let stopped=false,n=0;const client=execution(async()=>{n++;stopped=true;return [new TextEncoder().encode('{"ok":false,"error":{"code":"maintenance-busy"}}')];});
 await assert.rejects(client.begin('profile','input@1',{},()=>stopped),e=>e.code==='generation-stopped'&&e.outcome==='not-started');assert.equal(n,1);
});

test('observation projects known progress fields, preserves opaque values and never coerces statuses',async()=>{
 const progress={...row('1'),schema:'example.weather@2',value:{pressure:985},color:'blue'};
 const read=data=>execution(async()=>encoded(data)).status(operation,null);
 const {color,...expected}=progress;
 assert.deepEqual(await read({...status([progress]),traceId:'extra'}),status([expected]));
 for(const bad of [{status:['completed']},{error:{code:'x',outcome:['partial']}},{progress:[{...progress,sequence:'01'}]}])
   await assert.rejects(read({...status([progress]),...bad}),e=>e.code==='execution-protocol-error');
});

function runners(selected, answer) {
  const calls=[];
  const client=new ExecutionClient({
    async request(method,args) {
      assert.equal(method,'runtime-context.selected-providers');
      assert.deepEqual(args,{id:'rintawa.execution',version:3});
      return selected();
    },
    async queryPeer(point,bytes,owner) {
      assert.equal(point,'rintawa/execution/v3');
      const request=JSON.parse(new TextDecoder().decode(bytes));
      assert.equal('provider' in request,false);
      calls.push({owner,request});
      return answer(request,owner);
    },
    async query() { assert.fail('execution must never use a shared query'); }
  });
  return {client,calls};
}
const admitted=q=>encoded({status:'pending',operation:q.operation,deadlineMillis:120000});

test('a missing or ambiguous execution owner receives no run input',async()=>{
  for(const owners of [[],[first,other]]) {
    const {client,calls}=runners(()=>owners,()=>assert.fail('unexpected dispatch'));
    await assert.rejects(client.begin('profile','input@1',{}),{
      code:owners.length?'ambiguous-owner':'unavailable',outcome:'not-started'
    });
    assert.deepEqual(calls,[]);
  }
});

test('two overlapping runs keep separate owners across selection and activation changes',async()=>{
  let selected={...first};
  const {client,calls}=runners(()=>[selected],q=>q.method==='begin'?admitted(q):encoded(status()));
  const a=await client.begin('profile','input@1',{});
  selected.activation='9';
  await client.describe();
  selected=other;
  const b=await client.begin('profile','input@1',{});
  await client.cancel(a);
  await client.observe(b);
  await client.status(a,null);
  await client.release(b);
  await client.release(a);
  assert.deepEqual(calls.map(({owner,request:q})=>[owner,q.method,q.operation]),[
    [first,'begin',a.operation],[{...first,activation:'9'},'describe',undefined],
    [other,'begin',b.operation],[first,'cancel',a.operation],[other,'status',b.operation],
    [first,'status',a.operation],[other,'release',b.operation],[first,'release',a.operation]
  ]);
});

test('maintenance retry, lost admission and manual recovery stay on the original activation',async()=>{
  let selected=first,step=0;
  const {client,calls}=runners(()=>[selected],q=>{
    selected={...first,activation:'9'};
    if(++step===1)throw new DomainError('maintenance-busy','not-started');
    if(step<=3)throw new DomainError('unavailable');
    return admitted(q);
  });
  let pending;
  await assert.rejects(client.begin('profile','input@1',{}),error=>{
    pending=error;
    return error instanceof ExecutionAdmissionUnknown;
  });
  const result=await client.recover(pending);
  assert.deepEqual(calls.map(c=>c.request.method),['begin','begin','recover','recover']);
  for(const {owner,request} of calls) {
    assert.deepEqual(owner,first);
    assert.equal(request.operation,result.operation);
  }
  await assert.rejects(client.recover(result.operation),{code:'invalid-operation'});
  assert.equal(calls.length,4);
});

test('a retired activation ends observation as unknown without polling its successor',async()=>{
  let selected=first;
  const {client,calls}=runners(()=>[selected],q=>{
    if(q.method==='begin')return admitted(q);
    if(q.method==='status' || q.method==='recover')throw new DomainError('unavailable');
    return encoded(null);
  });
  const run=await client.begin('profile','input@1',{});
  selected={...first,activation:'10'};
  const lost={code:'execution-provider-changed',outcome:'unknown'};
  await assert.rejects(client.observe(run,AbortSignal.timeout(500)),lost);
  await assert.rejects(client.recover(run),lost);
  await client.release(run);
  assert.deepEqual(calls.map(c=>c.request.method),['begin','status','recover','release']);
  assert.ok(calls.every(c=>c.owner.activation===first.activation));
});

test('the bridge refuses a successor reply with the same operation token',async t=>{
  const replacement={...first,activation:'12'};
  let selected=first,request;
  const targets=[];
  const bridge=new Client(async(method,args)=>{
    if(method==='runtime-context.selected-providers')return [selected];
    if(method==='transport.begin-query-peer'){
      request=JSON.parse(new TextDecoder().decode(decodeBytes(args.payload)));
      targets.push(args.expected);
      return '17';
    }
    if(method==='transport.poll-query-sourced'){
      const bytes=request.method==='begin'?admitted(request):encoded({...status(),operation:request.operation});
      return [{provider:selected,payload:encodeBytes(bytes[0])}];
    }
    if(method!=='transport.close-query')assert.fail(method);
  });
  t.after(()=>bridge.dispose());
  const client=new ExecutionClient(bridge);
  const run=await client.begin('profile','input@1',{});
  selected=replacement;
  await assert.rejects(client.status(run,null),{code:'execution-provider-changed',outcome:'unknown'});
  assert.deepEqual(targets,[first,first]);
});
