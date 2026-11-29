import test from 'node:test';
import assert from 'node:assert/strict';
import { ExecutionClient, DomainError } from '../src/index.ts';
const token='x'.repeat(43),operation={operation:token};
const encoded=value=>[new TextEncoder().encode(JSON.stringify({ok:true,value}))];
const row=(sequence,kind='receipt')=>({sequence,callId:'call',kind,schema:'example@1',value:{committed:true}});
const status=(progress=[],result={done:true})=>({status:'completed',progress,next:progress.at(-1)?.sequence??null,result,error:null});
test('execution drains all terminal receipt pages before returning the final result',async()=>{
 const calls=[],seen=[];let n=0;
 const client=new ExecutionClient({query:async(point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q);assert.equal(point,'rintawa/execution/v1');return encoded(++n===1?status([row('1')],null):n===2?status([row('2')],null):status());}});
 assert.equal((await client.wait(operation,undefined,r=>seen.push(r.sequence))).status,'completed');assert.deepEqual(seen,['1','2']);assert.deepEqual(calls.map(c=>c.after),[null,'1','2']);assert.ok(calls.every(c=>c.method==='status'));
});
test('execution lost begin remains unknown and is never replayed',async()=>{let n=0;const client=new ExecutionClient({query:async()=>{n++;throw new DomainError('unavailable');}});await assert.rejects(client.begin('profile','input@1',{}));assert.equal(n,1);});
test('execution expired cursor rereads snapshots without duplicate effects or progress delivery',async()=>{
 let n=0;const seen=[];const client=new ExecutionClient({query:async()=>{n++;if(n===1)return encoded({...status([row('1')]),status:'pending'});if(n===2)return [new TextEncoder().encode('{"ok":false,"error":{"code":"cursor-expired"}}')];if(n===3)return encoded(status([row('1'),row('2')]));return encoded(status());}});
 await client.wait(operation,undefined,r=>seen.push(r.sequence));assert.deepEqual(seen,['1','2']);assert.equal(n,4);
});
test('execution rejects malformed status cursor instead of guessing or restarting',async()=>{const client=new ExecutionClient({query:async()=>encoded({...status([row('2')]),next:'1'})});await assert.rejects(client.status(operation,null),e=>e.code==='execution-protocol-error');});
