import test from 'node:test';
import assert from 'node:assert/strict';
import {BridgeError} from '@rintawa/bridge';
import {creationAccess} from '../src/creation-access.ts';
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

test('one creation review binds local access and profile inspection to the approved General artifact',async()=>{
  const component={slot:'library',artifact:'template',enabled:true,defaultSlot:true,version:'1.0',packageId:'example'};
  const info={
    components:[component,{...component,slot:'disabled',enabled:false,artifact:'general'}],
    requestedGrants:[{slot:'library',componentId:'backend',permission:'shared-credential-read'}],
    sharedBuilds:[{slot:'library',name:'Library',artifact:'general'},{slot:'disabled',name:'Disabled',artifact:'another'}],
  };
  const origin='http://localhost:5000';
  const bridge={client:{
    querySourced:async()=>[{
      provider:{componentId:'backend',instanceId:'owner',activation:'1'},
      payload:new TextEncoder().encode(JSON.stringify({componentId:'backend',label:'Library',httpOrigins:[origin],secretRead:[]})),
    }],
    request:async()=>({target:{artifact:'general',activation:'1'},reusable:{httpOrigins:[]}}),
  }};
  const {review,permissions}=await creationAccess(bridge,info);
  assert.deepEqual(review.replacements,[{slot:'library',name:'Library'}]);
  assert.deepEqual(review.unavailable,[]);
  assert.equal(review.components[0].artifact,'general');
  assert.equal(component.artifact,'template');
  assert.deepEqual(permissions,[{slot:'library',artifact:'general',componentId:'backend',label:'Library',httpOrigins:[origin],secretRead:[]}]);
  bridge.client.request=async()=>({target:{artifact:'general',activation:'1'},reusable:{httpOrigins:[origin]}});
  assert.deepEqual((await creationAccess(bridge,info)).permissions,[]);
  const legacy={...info,sharedBuilds:undefined,components:review.components};
  assert.deepEqual((await creationAccess(bridge,legacy)).review.unavailable,[]);
  legacy.requestedGrants=[{slot:'library',componentId:'sibling',permission:'published-preference-read'}];
  assert.deepEqual((await creationAccess(bridge,legacy)).review.unavailable,['library']);
  bridge.client.request=async()=>({target:{artifact:'general',activation:'2'},reusable:{httpOrigins:[]}});
  await assert.rejects(creationAccess(bridge,info),/provider changed/);
});

test('missing and incompatible builds retain the template and never inherit another build’s access',async()=>{
  const bridge={client:{querySourced:async()=>[]}};
  const info={components:[{slot:'reader',enabled:true,artifact:'original'},{slot:'peer',enabled:true,artifact:'other'}],
    requestedGrants:[{slot:'reader',permission:'shared-credential-read'},{slot:'peer',permission:'published-preference-read'},{slot:'peer',permission:'world-session-read'}]};
  for(const [sharedBuilds,warning] of [
    [undefined,['reader']],
    [[{slot:'reader',name:'Library',artifact:null}],['Library']],
    [[{slot:'reader',name:'Library',artifact:'original'}],[]],
  ]){
    const {review,permissions}=await creationAccess(bridge,{...info,sharedBuilds});
    assert.deepEqual(review,{components:info.components,unavailable:warning,replacements:[]});
    assert.deepEqual(permissions,[]);
  }
});
