import test from 'node:test';
import assert from 'node:assert/strict';
import { ExecutionClient, ExecutionAdmissionUnknown, DomainError } from '../src/index.ts';
const token='x'.repeat(43),operation={operation:token,deadlineMillis:120000};
const encoded=value=>[new TextEncoder().encode(JSON.stringify({ok:true,value}))];
const row=(sequence,kind='receipt')=>({sequence,callId:'call',kind,schema:'example@1',value:{committed:true}});
const status=(progress=[],result={done:true})=>({status:'completed',progress,next:progress.at(-1)?.sequence??null,result,error:null});
test('execution drains all terminal receipt pages before returning the final result',async()=>{
 const calls=[],seen=[];let n=0;
 const client=new ExecutionClient({query:async(point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);assert.equal(point,'rintawa/execution/v3');return encoded(++n===1?status([row('1')],null):n===2?status([row('2')],null):status());}});
 assert.equal((await client.observe(operation,undefined,r=>seen.push(r.sequence))).status,'completed');assert.deepEqual(seen,['1','2']);assert.deepEqual(calls.map(c=>c.after),[null,'1','2']);assert.ok(calls.every(c=>c.method==='status'));
});
test('lost begin is recovered by exact read, never a second mutation',async()=>{
 const calls=[];const client=new ExecutionClient({query:async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);if(q.method==='begin')throw new DomainError('unavailable');return encoded({status:'pending',operation:q.operation,deadlineMillis:120000});}});
 const admitted=await client.begin('profile','input@1',{});
 assert.deepEqual(calls.map(q=>q.method),['begin','recover']);assert.match(admitted.operation,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(calls[0].operation,calls[1].operation);assert.equal(admitted.operation,calls[0].operation);
});
test('unconfirmed exact identity is preserved; a known rejection does not recover or replay',async()=>{
 const calls=[];const client=new ExecutionClient({query:async(_point,bytes)=>{calls.push(JSON.parse(new TextDecoder().decode(bytes)));throw new DomainError('unavailable');}});
 await assert.rejects(client.begin('profile','input@1',{}),e=>e instanceof ExecutionAdmissionUnknown&&e.operation===calls[0].operation);
 assert.deepEqual(calls.map(q=>q.method),['begin','recover']);assert.equal(calls[1].operation,calls[0].operation);
 let n=0;const rejected=new ExecutionClient({query:async()=>{n++;throw new DomainError('access-denied','not-started');}});
 await assert.rejects(rejected.begin('profile','input@1',{}),e=>e.outcome==='not-started');assert.equal(n,1);
});
test('execution expired cursor rereads snapshots without duplicate effects or progress delivery',async()=>{
 let n=0;const seen=[];const client=new ExecutionClient({query:async()=>{n++;if(n===1)return encoded({...status([row('1')]),status:'pending'});if(n===2)return [new TextEncoder().encode('{"ok":false,"error":{"code":"cursor-expired"}}')];if(n===3)return encoded(status([row('1'),row('2')]));return encoded(status());}});
 await client.observe(operation,undefined,r=>seen.push(r.sequence));assert.deepEqual(seen,['1','2']);assert.equal(n,4);
});
test('execution rejects malformed status cursor instead of guessing or restarting',async()=>{const client=new ExecutionClient({query:async()=>encoded({...status([row('2')]),next:'1'})});await assert.rejects(client.status(operation,null),e=>e.code==='execution-protocol-error');});
test('execution observation follows the admitted budget beyond the old 150 second cutoff',async t=>{
 let now=0,n=0;t.mock.method(performance,'now',()=>now);
 const client=new ExecutionClient({query:async()=>{if(++n===1){now=200000;return encoded({...status(),status:'pending'});}return encoded(status());}});
 assert.equal((await client.observe({operation:token,deadlineMillis:900000})).status,'completed');assert.equal(n,2);
});
test('execution admission validates the exact identity and authoritative deadline',async()=>{
 for(const budget of [undefined,0,900001,1.5,'900000']){
  const calls=[];const client=new ExecutionClient({query:async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);return encoded({status:'pending',operation:q.operation,deadlineMillis:budget});}});
  await assert.rejects(client.begin('profile','input@1',{}),e=>e instanceof ExecutionAdmissionUnknown);
  assert.deepEqual(calls.map(q=>q.method),['begin','recover']);
 }
 let chosen;
 const client=new ExecutionClient({query:async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));chosen=q.operation;return encoded({status:'pending',operation:chosen,deadlineMillis:900000});}});
 assert.deepEqual(await client.begin('profile','input@1',{}),{operation:chosen,deadlineMillis:900000});
 const wrong=new ExecutionClient({query:async()=>encoded({status:'pending',operation:token,deadlineMillis:900000})});
 await assert.rejects(wrong.begin('profile','input@1',{}),e=>e instanceof ExecutionAdmissionUnknown);
});
test('maintenance busy is the only retried admission and uses the same exact token',async()=>{
 const calls=[];const client=new ExecutionClient({query:async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);if(calls.length===1)return [new TextEncoder().encode('{"ok":false,"error":{"code":"maintenance-busy"}}')];return encoded({status:'pending',operation:q.operation,deadlineMillis:900000});}});
 const result=await client.begin('profile','input@1',{});
 assert.equal(calls.length,2);assert.equal(calls[0].operation,calls[1].operation);assert.equal(result.operation,calls[0].operation);
});
test('stopping while maintenance is busy does not admit a run',async()=>{
 let stopped=false,n=0;const client=new ExecutionClient({query:async()=>{n++;stopped=true;return [new TextEncoder().encode('{"ok":false,"error":{"code":"maintenance-busy"}}')];}});
 await assert.rejects(client.begin('profile','input@1',{},()=>stopped),e=>e.code==='generation-stopped'&&e.outcome==='not-started');assert.equal(n,1);
});

test('observation projects known progress fields, preserves opaque values and never coerces statuses',async()=>{
 const progress={...row('1'),schema:'example.weather@2',value:{pressure:985},color:'blue'};
 const read=data=>new ExecutionClient({query:async()=>encoded(data)}).status(operation,null);
 const {color,...expected}=progress;
 assert.deepEqual(await read({...status([progress]),traceId:'extra'}),status([expected]));
 for(const bad of [{status:['completed']},{error:{code:'x',outcome:['partial']}},{progress:[{...progress,sequence:'01'}]}])
   await assert.rejects(read({...status([progress]),...bad}),e=>e.code==='execution-protocol-error');
});
