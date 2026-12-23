import test from 'node:test';
import assert from 'node:assert/strict';
import {entries,readCatalog,matches} from '../src/hub.ts';

import {contracts,prepare,resolve} from '../src/dependencies.ts';

const row={id:'author/example',subject:'author.example',platform:'any',content:'rintawa.extension@1',
  file:{digest:'new',bytes:32},previews:[],card:{name:'Test',summary:'A story',tags:['roleplay'],version:'1.0.0'}};
const snapshot={platform:'linux-x86_64',rows:[row]};
const old={digest:'old',subject:row.subject,slot:null};
const local={...old,content:row.content,version:row.card.version};

test('only an exact receipt links a selected extension to Hub updates',()=>{
  const entry=(item,src=snapshot)=>entries(src,new Map([[item.digest,item]]),[old])[0];
  assert.equal(entry(local).update,false);
  assert.equal(entry({...local,hubId:'someone/else'}).update,false);
  const verified={...local,hubId:row.id};
  assert.equal(entry(verified).update,true);
  assert.equal(entries(snapshot,new Map([['old',verified]]),[{...old,local:true}])[0].update,false);
  assert.equal(entry(verified,{...snapshot,platform:'windows-x86_64',rows:[{...row,platform:'linux-x86_64'}]}).update,false);
  assert.equal(entry({...verified,digest:'new',version:'2.0.0'}).cached,null);
  assert.equal(entry({...verified,digest:'new',error:'invalid'}).cached,null);
  assert.equal(matches(entry(local),'AUTHOR Roleplay'),true);
  assert.equal(matches(entry(local),'test absent'),false);
});

test('custom data stays in the library and never picks an extension',()=>{
  const custom={...row,content:'example.story@1',subject:null};
  const library=new Map([['old',{...local,hubId:row.id,content:custom.content,subject:null}]]);
  const [item]=entries({...snapshot,rows:[custom]},library,[old]);
  assert.equal(item.installed,undefined);
  assert.equal(item.update,true);
  library.set('new',{...library.get('old'),digest:'new'});
  assert.equal(entries({...snapshot,rows:[custom]},library,[old])[0].update,false);
});

test('catalog pages are ordered and cyclic responses fail',async()=>{
  const page={...snapshot,next:row.id};
  const result=await readCatalog(async after=>after?{...page,rows:[{...row,id:'z/last'}],next:null}:page);
  assert.equal(result.rows.length,2);
  await assert.rejects(readCatalog(async()=>page),/invalid/);
});

test('a World update preserves the unique named copy and never guesses among multiple copies',()=>{
  const named={...old,slot:'cast'};
  const library=new Map([['old',{...local,hubId:row.id}]]);
  const [single]=entries(snapshot,library,[named]);
  assert.equal(single.installed,named);
  assert.equal(single.update,true);
  const [multiple]=entries(snapshot,library,[named,{...old,slot:'other'}]);
  assert.equal(multiple.ambiguous,true);
  assert.equal(multiple.update,false);
  assert.equal(entries(snapshot,library,[named,old])[0].installed,old);
});


const provider=(id,downloads,provides,requires=[])=>({
  ...row,id,subject:id.replace('/','.'),file:{...row.file,digest:id},downloads,contracts:{provides,requires},
});
const choice={artifact:{...local,digest:'root'}};
const required=async()=>contracts({requires:['actor@2']});
test('rank exact providers by requests, permit override and close transitive cycles once',async()=>{
  const options=[
    provider('team/old',1000,['actor@1']),
    provider('team/broken',500,['actor@2'],['missing@1']),
    provider('team/actor',1,['actor@2']),
    provider('team/fork',100,['actor@2'],['scene@1','chat@1']),
    provider('team/scenes',50,['scene@1','chat@1'],['actor@2']),
  ];
  const plan=await prepare([choice],[],new Map(),required,async()=>options);
  const selection=picks=>resolve(plan,new Map(picks)).map(s=>s.selected.artifact.subject);
  assert.deepEqual(selection([]),['team.fork','team.scenes']);
  assert.deepEqual(selection([['actor@2','team/actor']]),['team.actor']);
});
test('keep active providers, never override disabled copies and block unsatisfied contracts',async()=>{
  const installed={subject:'team.actor',digest:'selected',enabled:true,instanceId:'custom'};
  const read=async id=>id==='selected'?contracts({provides:['actor@2']}):required();
  assert.equal(await prepare([choice],[installed],new Map(),read,async()=>assert.fail()),null);
  const plan=await prepare([choice],[{...installed,enabled:false}],new Map(),read,async()=>[provider('team/actor',10,['actor@2'])]);
  assert.equal(resolve(plan,new Map())[0].selected,undefined);
  assert.throws(()=>contracts({requires:['actor@2','actor@2']}));
  assert.throws(()=>contracts({requires:['actor@01']}));
});
test('offline providers in the local library and other members of the same update satisfy requirements',async()=>{
  const artifact={...local,digest:'cached',subject:'team.actor'};
  const read=async id=>id==='cached'?contracts({provides:['actor@2']}):required();
  const plan=await prepare([choice],[],new Map([['cached',artifact]]),read,async()=>[]);
  assert.equal(resolve(plan,new Map())[0].selected.cached,true);
  assert.equal(await prepare([choice,{artifact}],[],new Map(),read,async()=>assert.fail()),null);
});

test('local edits and verified downloads share the manifest ID without sharing provenance',()=>{
  const download={...local,digest:'new',hubId:row.id};
  const fork={...local,digest:'fork',subject:'other.fork'};
  const library=new Map([local,download,fork].map(item=>[item.digest,item]));
  const [entry]=entries(snapshot,library,[old]);
  assert.deepEqual(entry.builds,[local,download]);
  assert.equal(entry.cached,download);
  assert.equal(entry.active,false);
  assert.equal(entry.update,false);
  assert.equal(matches(entry,row.subject),true);
  assert.equal(local.hubId,undefined);
});
