import test from 'node:test';
import assert from 'node:assert/strict';
import {contracts,currentSelection,prepare,requirements,resolve} from '../src/dependencies.ts';
import {sharedReplacements} from '../src/extension-updates.ts';

const build=(subject,digest=subject)=>({subject,digest,name:subject,content:'rintawa.extension@1',version:'1.0.0'});
const active=(subject,slot=null)=>({...build(subject),instanceId:subject+'/'+slot,slot,enabled:true});
const root={artifact:build('app')};
const library=(...items)=>new Map(items.map(item=>[item.digest,item]));
const read=rows=>async digest=>contracts(rows[digest]??{});
const offline=async()=>[];
const old=active('provider','one'),consumer=active('reader');
const upgrade={artifact:build('provider','v2'),replacing:old};
const metadata=read({
  provider:{provides:['actor@1']},v2:{provides:['actor@2']},
  reader:{requires:['actor@1','preexisting@1']},other:{provides:['actor@1']},
});

test('an upgrade protects retained consumers without repairing unrelated gaps or changing other scopes',async()=>{
  const local=library(build('other'));
  const plan=await prepare([upgrade],[old,consumer],local,metadata,offline);
  assert.deepEqual(resolve(plan,new Map()).map(s=>s.selected?.artifact.digest),['other']);
  for(const installed of [[old],[old,consumer,active('provider','two')],[old,{...consumer,enabled:false}]]){
    assert.equal(await prepare([upgrade],installed,local,metadata,assert.fail),null);
  }
  assert.equal(await prepare([upgrade,{artifact:build('reader','v2-reader'),replacing:consumer}],
    [old,consumer],local,metadata,assert.fail),null);
});

test('a named unchanged copy stays available in a batch, a disabled one cannot satisfy a requirement',async()=>{
  const another=active('provider','two');
  const run=enabled=>prepare([upgrade,{artifact:build('provider'),replacing:{...another,enabled}}],
    [old,consumer,{...another,enabled}],new Map(),metadata,offline);
  assert.equal(await run(true),null);
  assert.equal(resolve(await run(false),new Map())[0].selected,undefined);
});

test('named World copies leave the default slot available for an implicit provider',async()=>{
  const named={...active('provider','cast'),scopeId:'world:one',digest:'old'};
  const available=build('provider','new');
  const readBuild=read({app:{requires:['actor@1']},old:{provides:['legacy@1']},new:{provides:['actor@1']}});
  for(const enabled of [true,false]){
    const plan=await prepare([root],[{...named,enabled}],library(available),readBuild,offline);
    assert.deepEqual(resolve(plan,new Map()).map(s=>s.selected?.artifact.digest),['new']);
  }
  const defaultCopy={...named,slot:null,enabled:false};
  const blocked=await prepare([root],[defaultCopy],library(available),readBuild,offline);
  assert.equal(resolve(blocked,new Map())[0].problem,'missing');
});

test('a named replacement can use its subject in an empty default slot, while a default root reserves it',async()=>{
  const named={...active('provider','cast'),scopeId:'world:one',digest:'old'};
  const replacement=build('provider','upgraded'),fallback=build('provider','default');
  const readBuild=read({upgraded:{requires:['actor@1']},default:{provides:['actor@1']}});
  const choices=[{artifact:replacement,replacing:named}];
  const plan=await prepare(choices,[named],library(fallback),readBuild,offline);
  assert.deepEqual(resolve(plan,new Map()).map(s=>s.selected?.artifact.digest),['default']);
  const defaultRoot=await prepare([{artifact:replacement}],[],library(fallback),readBuild,offline);
  assert.equal(resolve(defaultRoot,new Map())[0].problem,'missing');
});

test('a shared upgrade checks each World against its own providers, including stopped Worlds',async()=>{
  const general=[active('provider'),active('other')];
  const inspect=async installed=>{
    const changes=sharedReplacements(general,installed,[upgrade.artifact],{});
    return (await requirements(changes,installed,metadata)).missing;
  };
  assert.equal((await inspect([old,consumer,active('other')])).size,0);
  assert.deepEqual([...(await inspect([old,consumer])).keys()],['actor@1']);
  assert.equal((await inspect([{...old,local:true},consumer])).size,0);
});

test('separately reviewed providers must work before and after a coordinated General update',async()=>{
  const local=library(build('a'),build('b'),build('c'));
  const readBuild=read({
    provider:{provides:['old@1']},
    v2:{provides:['new@1'],requires:['dependency@1']},
    a:{provides:['dependency@1'],requires:['new@1']},
    b:{provides:['dependency@1'],requires:['old@1']},
    c:{provides:['dependency@1']},
  });
  const combined=await prepare([upgrade],[old],local,readBuild,offline);
  assert.equal(resolve(combined,new Map())[0].selected.artifact.subject,'a');
  const separate=await prepare([upgrade],[old],local,readBuild,offline,true);
  const steps=resolve({...separate,roots:Array(64).fill(upgrade)},new Map());
  assert.deepEqual(steps.map(s=>s.selected?.artifact.subject),['c']);
  const additions=steps.map(s=>({artifact:s.selected.artifact}));
  assert.equal((await requirements(additions,[old],readBuild)).missing.size,0);
  assert.equal((await requirements([upgrade],[old,active('c')],readBuild)).missing.size,0);
});

test('invalid optional candidates cannot veto local installation, invalid roots still fail',async()=>{
  const broken=async id=>{
    if(id==='bad')throw Error('invalid-contracts');
    return metadata(id);
  };
  const local=library(build('other'),build('bad'));
  const plan=await prepare([upgrade],[old,consumer,active('bad')],local,broken,offline);
  assert.equal(resolve(plan,new Map())[0].selected.artifact.digest,'other');
  await assert.rejects(prepare([{artifact:build('bad')}],[],local,broken,offline),/invalid-contracts/);
});

test('removal reports only affected active readers and cannot reuse a stale selection',async()=>{
  const copy=active('reader','two'),disabled={...active('reader','off'),enabled:false};
  const installed=[old,consumer,copy,disabled];
  const {missing}=await requirements([{replacing:old}],installed,metadata);
  assert.deepEqual([...missing.keys()],['actor@1']);
  assert.deepEqual([...missing.get('actor@1')],['reader','reader · two']);
  assert.equal(currentSelection(old,installed),old);
  for(const change of [{digest:'v2'},{slot:'other'},{enabled:false},{scopeId:'world:other'},{instanceId:'new'}]){
    assert.equal(currentSelection(old,[{...old,...change}]),undefined);
  }
  const enabled=await requirements([{artifact:build('reader')}],installed,metadata);
  assert.deepEqual([...enabled.missing.keys()],['preexisting@1']);
});

test('a failed Hub read preserves a local solution and leaves an unresolved search inconclusive',async()=>{
  const unavailable=async()=>{throw Error('catalog replaced');};
  const plan=await prepare([upgrade],[old,consumer],library(build('other')),metadata,unavailable);
  assert.equal(resolve(plan,new Map())[0].selected.artifact.subject,'other');
  for(const [lookup,reason] of [[unavailable,'offline'],[offline,'missing']]){
    const partial=await prepare([upgrade],[old,consumer],new Map(),metadata,lookup);
    assert.equal(resolve(partial,new Map())[0].problem,reason);
  }
});

test('a collision in an offline library does not rule out an independent Hub provider',async()=>{
  const local=library(build('actor','one'),build('actor','two'));
  const readBuild=read({app:{requires:['actor@1','actor@2']},one:{provides:['actor@1']},two:{provides:['actor@2']}});
  const missing=await prepare([root],[],local,readBuild,async()=>null);
  assert.equal(resolve(missing,new Map()).at(-1).problem,'offline');
  const alternative={id:'team/other',subject:'other',content:root.artifact.content,
    card:{name:'Alternative',version:'1.0.0'},file:{digest:'other'},contracts:{provides:['actor@2']}};
  const ready=await prepare([root],[],local,readBuild,async()=>[alternative]);
  assert.deepEqual(resolve(ready,new Map()).map(s=>s.selected.artifact.digest),['one','other']);
});

test('a different build of one subject cannot strand a later exact major or transitive dependency',async()=>{
  const local=library(build('actors','a'),build('actors','b'),build('independent','c'));
  for(const direct of [true,false]){
    const plan=await prepare([root],[],local,read({
      app:{requires:direct?['actor@1','actor@2']:['actor@1']},
      a:{provides:['actor@1'],requires:direct?[]:['actor@2']},
      b:{provides:['actor@2']},c:{provides:['actor@1']},
    }),offline);
    assert.deepEqual(resolve(plan,new Map()).map(s=>s.selected?.artifact.digest),direct?['c','b']:['c']);
    const forced=resolve(plan,new Map([['actor@1','a']]));
    assert.equal(forced[0].selected.artifact.digest,'a');
    assert.equal(forced[1].problem,'conflict');
  }
});

test('search exhaustion allows an explicit choice and never approves a partial group',async()=>{
  const providers=Array.from({length:4100},(_,i)=>build(String(i).padStart(4,'0')));
  const chosen=providers.at(-1).digest;
  const declaration=async id=>contracts(id==='app'?{requires:['actor@1']}:
    {provides:['actor@1'],requires:id===chosen?[]:['absent@1']});
  const plan=await prepare([root],[],library(...providers),declaration,offline);
  const limited=resolve(plan,new Map());
  assert.equal(limited.at(-1).problem,'limit');
  assert.ok(limited[0].options.some(p=>p.artifact.digest===chosen));
  const pick=new Map([['actor@1',chosen]]);
  assert.equal(resolve(plan,pick)[0].selected.artifact.digest,chosen);
  assert.equal(resolve({...plan,roots:Array(64).fill(root)},pick)[0].problem,'size');
});
