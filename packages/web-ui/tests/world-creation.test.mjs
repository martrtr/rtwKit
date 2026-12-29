import test from 'node:test';
import assert from 'node:assert/strict';
import {BridgeError} from '@rintawa/bridge';
import {claimTemplateOutcome,createWorldOnce,findCreatedWorld,templateCatalogReader,templateChoices} from '../src/world-creation.ts';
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

test('only one matching completion can read the Core catalog for a download',()=>{
  const request={source:'hub',digest:'exact',reading:false};
  assert.equal(claimTemplateOutcome(request,'other','exact','installed'),false);
  assert.equal(claimTemplateOutcome(request,'hub','previous','failed'),false);
  assert.equal(claimTemplateOutcome(request,'hub','exact','item'),false);
  assert.equal(claimTemplateOutcome(request,'hub','exact','failed'),true);
  assert.equal(claimTemplateOutcome(request,'hub','exact','installed'),false);
});

test('a download result supersedes the initial read and retry replaces an invalid local copy',async()=>{
  const requests=[];
  const reader=templateCatalogReader(signal=>{
    const {promise,resolve,reject}=Promise.withResolvers();
    requests.push({signal,resolve,reject});
    return promise;
  });
  const blocked={name:'Story',digest:'exact',description:'',invalidReason:'missing runtime'};
  const older={...blocked,digest:'older'};
  const alternative={...blocked,digest:'alternate',invalidReason:null};
  const offer={...blocked,invalidReason:null,download:()=>assert.fail('duplicate remote download')};
  let catalog=[alternative];
  const apply=rows=>{catalog=rows;};
  const initial=reader.refresh(apply,assert.fail);
  const afterDownload=reader.refresh(apply,assert.fail);
  assert.equal(requests[0].signal.aborted,true);
  requests[1].resolve([older,blocked,alternative]);
  await afterDownload;
  requests[0].resolve([alternative]);
  await initial;
  const {options,duplicates}=templateChoices(catalog,[offer],blocked.digest);
  assert.deepEqual(options,[alternative,blocked]);
  assert.ok(duplicates.has(blocked.name));

  const retry=reader.refresh(apply,assert.fail);
  const ready={...blocked,invalidReason:null};
  requests[2].resolve([ready,alternative]);
  await retry;
  assert.deepEqual(templateChoices(catalog,[offer],blocked.digest).options,[ready,alternative]);

  const closing=reader.refresh(apply,assert.fail);
  reader.cancel();
  assert.equal(requests[3].signal.aborted,true);
  requests[3].reject(Error('late failure'));
  await closing;
  assert.deepEqual(catalog,[ready,alternative]);
});
