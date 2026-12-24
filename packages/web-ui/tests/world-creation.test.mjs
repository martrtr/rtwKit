import test from 'node:test';
import assert from 'node:assert/strict';
import {BridgeError} from '@rintawa/bridge';
import {createWorldOnce,findCreatedWorld,templateChoices} from '../src/world-creation.ts';
const intended={worldId:'intended',title:'Story'};
test('lost acknowledgement is recovered by exact ID without replay or name matching',async()=>{
 let calls=0;
 const result=await createWorldOnce('intended',async()=>{calls++;throw new BridgeError('unavailable','unknown');},async()=>[{worldId:'other',title:'Story'},intended]);
 assert.equal(result,intended);assert.equal(calls,1);
});
test('unobserved creation stays unknown; same name never matches',async()=>{
 let calls=0;
 assert.equal(await createWorldOnce('intended',async()=>{calls++;throw new BridgeError('unavailable');},async()=>[{worldId:'other',title:'Story'}]),null);
 assert.equal(calls,1);
 assert.equal(await findCreatedWorld('intended',async()=>[]),null);
});
test('known unstarted rejection is not reconciled or retried',async()=>{
 await assert.rejects(createWorldOnce('intended',async()=>{throw new BridgeError('rejected','not-started');},async()=>{assert.fail('read should not run');}),{code:'rejected'});
});

test('both creation flows prefer verified local copies and offer the new build over an incompatible one',()=>{
  const old={name:'Text Roleplay',digest:'old',invalidReason:'missing runtime'};
  const local={...old,digest:'current',invalidReason:null};
  const offer={...local,download:()=>{}};
  assert.deepEqual(templateChoices([old],[offer,offer]).options,[offer]);
  assert.deepEqual(templateChoices([old,local],[offer]).options,[local]);
  assert.deepEqual(templateChoices([old],[{...offer,digest:'old'}]).options,[old]);
  const other={...offer,digest:'another'};
  const {options,duplicates}=templateChoices([local],[other]);
  assert.deepEqual(options,[local,other]);
  assert.ok(duplicates.has(local.name));
});
