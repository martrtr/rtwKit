import test from 'node:test';
import assert from 'node:assert/strict';
import {alternativeContracts,entries,readCatalog,matches} from '../src/hub.ts';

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

test('other platforms remain discoverable even for a cached build',()=>{
  const foreign={...row,platform:'windows-x86_64'};
  const current={...row,id:'author/current',platform:snapshot.platform};
  const cached={...local,digest:foreign.file.digest,hubId:foreign.id};
  const installed={...local,hubId:foreign.id};
  const result=entries({...snapshot,rows:[foreign,current]},new Map([[cached.digest,cached],[installed.digest,installed]]),[old]);
  assert.equal(result.length,2);
  assert.equal(result[0].cached,cached);
  assert.equal(result[0].compatible,false);
  assert.equal(result[0].update,false);
  assert.deepEqual(result[0].platformMismatch,{required:'windows-x86_64',current:'linux-x86_64'});
  assert.equal(matches(result[0],'test'),true);
  assert.equal(result[1].compatible,true);
  assert.equal(result[1].platformMismatch,null);
  assert.equal(entries(snapshot,new Map(),[])[0].compatible,true);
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

test('template history uses exact local receipts, preserving order even without version labels',()=>{
  const template={...row,subject:null,content:'rintawa.world-template@1'};
  const copy={digest:'first',subject:null,content:template.content,name:row.card.name,version:null,hubId:row.id};
  const from=(...files)=>entries({...snapshot,rows:[template]},new Map(files.map(f=>[f.digest,f])),[])[0];
  const unrelated=[
    {...copy,digest:'local',hubId:null},
    {...copy,digest:'another',hubId:'author/another'},
    {...copy,digest:'story',content:'example.story@1'},
    {...copy,digest:'broken',error:'invalid'},
    {...local,hubId:row.id},
  ];
  assert.deepEqual(from(...unrelated).builds,[]);
  assert.equal(from(...unrelated).update,false);
  const second={...copy,digest:'second'};
  const history=from(second,...unrelated,copy);
  assert.deepEqual(history.builds,[second,copy]);
  assert.equal(history.update,true);
  const current={...copy,digest:row.file.digest};
  assert.equal(from(current,second,copy).update,false);
  assert.equal(from(current,second,copy).cached,current);
});

const release=(hex,version=row.card.version)=>({version,file:{digest:'sha256:'+hex.repeat(64),file:hex.repeat(64)+'.rtw',bytes:32}});

test('previous releases use distinct digests, preserve equal versions and leave the current build independent',()=>{
  const previous=release('a'),older=release('b');
  const listing={...row,history:[previous,older]};
  const saved={...local,digest:older.file.digest,hubId:listing.id};
  const library=new Map([[saved.digest,saved]]);
  const [entry]=entries({...snapshot,rows:[listing]},library,[]);
  assert.deepEqual(entry.history,[{...previous,cached:null},{...older,cached:saved}]);
  assert.equal(entry.cached,null);
  assert.equal(entry.update,false);
  assert.equal(entry.row.file,row.file);
  const [template]=entries({...snapshot,rows:[{...listing,content:'rintawa.world-template@1',subject:null}]},
    new Map([[saved.digest,{...saved,version:null,content:'rintawa.world-template@1',subject:null}]]),[]);
  assert.equal(template.history[1].cached.digest,saved.digest);
  const [unavailable]=entries({...snapshot,rows:[{...listing,platform:'windows-x86_64'}]},library,[]);
  assert.deepEqual(unavailable.history,[]);
});

test('invalid history hides previous releases without hiding the current listing',()=>{
  const current=release('0').file,previous=release('a');
  const capped=['a','b','c','d','e'].map(hex=>release(hex));
  const entry=history=>entries({...snapshot,rows:[{...row,file:current,history}]},new Map(),[])[0];
  assert.equal(entry(capped).history.length,5);
  for(const history of [undefined,{},[...capped,release('f')],[previous,previous],[release('0')],
    [{...previous,version:''}],[{...previous,file:{...previous.file,bytes:0}}],
    [{...previous,file:{...previous.file,file:'wrong.rtw'}}],[null]]){
    const item=entry(history);
    assert.deepEqual(item.history,[]);
    assert.equal(item.row.file,current);
  }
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

test('contract search matches exact declarations in the selected direction',()=>{
  const rows=[
    provider('team/actor',1,['actor@2']),
    provider('team/fork',null,['actor@2']),
    provider('team/next',5,['actor@20']),
    {...provider('team/consumer',0,[],['actor@2']),platform:'windows-x86_64'},
    provider('team/empty',null,[]),
    row,
  ];
  const result=entries({...snapshot,rows},new Map(),[]);
  const find=(query,direction)=>result.filter(item=>matches(item,query,direction)).map(item=>item.row.id);
  assert.deepEqual(find(' actor@2 ','provides'),['team/actor','team/fork']);
  assert.deepEqual(find('actor@2','requires'),['team/consumer']);
  assert.deepEqual(find('Actor@2','provides'),[]);
  assert.deepEqual(find('actor','provides'),[]);
  assert.deepEqual(find('','provides'),['team/actor','team/fork','team/next']);
  assert.deepEqual(find('','requires'),['team/consumer']);
});

test('comparison requires another extension with a valid exact declaration',()=>{
  const current=provider('team/actor',0,['actor@2','scene@1','weather@1']);
  const rows=[current,
    {...provider('team/actor-windows',0,['scene@1']),subject:current.subject,platform:'windows-x86_64'},
    provider('team/fork',0,['actor@2']),
    {...provider('team/foreign',0,['weather@1']),platform:'windows-x86_64'},
    provider('team/next',0,['actor@20']),
    provider('team/broken',0,['scene@1','unversioned']),
    provider('team/consumer',0,[],['scene@1']),
    {...provider('team/template',0,['scene@1']),content:'rintawa.world-template@1',subject:null},
  ];
  const items=entries({...snapshot,rows},new Map(),[]);
  assert.deepEqual([...alternativeContracts(items[0],items)],['actor@2','weather@1']);
  assert.equal(alternativeContracts(items[4],items).size,0);
  assert.deepEqual(items.filter(item=>matches(item,'scene@1','provides')).map(item=>item.row.id),
    ['team/actor','team/actor-windows']);
  const foreign=items.find(item=>item.row.id==='team/foreign');
  assert.equal(matches(foreign,'weather@1','provides'),true);
  assert.equal(foreign.platformMismatch.required,'windows-x86_64');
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
  const installed={subject:'team.actor',digest:'selected',enabled:true,instanceId:'custom',slot:null};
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
