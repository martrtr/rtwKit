import test from 'node:test';
import assert from 'node:assert/strict';
import {contracts,currentSelection,hasDeclaredProvider,prepare,requirements,resolve} from '../src/dependencies.ts';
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

test('a library install sends one complete local chain directly to review, keeping alternatives editable',async()=>{
  const inspect=read({app:{requires:['actor@1']},actor:{provides:['actor@1'],requires:['scene@2']},
    scene:{provides:['scene@2']},alternate:{provides:['scene@2']}});
  let reads=0;
  const catalog=async()=>{reads++;return [{id:'hub/scene',subject:'remote',content:root.artifact.content,
    file:{digest:'remote'},card:{name:'Remote scene',version:'1'},downloads:100,contracts:{provides:['scene@2']}}];};
  const plan=(...names)=>prepare([root],[],library(...names.map(name=>build(name))),inspect,catalog,'local');
  const local=await plan('actor','scene');
  assert.deepEqual(local.automatic.map(p=>p.artifact.digest),['actor','scene']);
  const alternatives=await plan('actor','scene','alternate');
  assert.equal(alternatives.automatic,undefined);
  assert.equal(resolve(alternatives,new Map()).at(-1).options.length,2);
  assert.equal(reads,0);
  const mixed=await plan('actor');
  assert.equal(reads,1);
  assert.equal(mixed.automatic,undefined);
  assert.deepEqual(resolve(mixed,new Map()).map(step=>step.selected.cached),[true,false]);
});

test('a partial local chain prefers cached alternatives but retains remote fallback and explicit picks',async()=>{
  const inspect=read({
    app:{requires:['actor@1','scene@2']},
    localActor:{provides:['actor@1']},
    blockedActor:{provides:['actor@1'],requires:['unavailable@1']},
  });
  const listing=(name,contract,downloads)=>({
    id:'hub/'+name,subject:name,content:root.artifact.content,
    file:{digest:name},card:{name,version:'1'},downloads,contracts:{provides:[contract]},
  });
  const catalog=async()=>[
    listing('popularActor','actor@1',1000),listing('remoteScene','scene@2',10),
  ];
  const cached=library(build('localActor'),build('blockedActor'));
  const local=await prepare([root],[],cached,inspect,catalog,'local');
  const suggested=resolve(local,new Map());
  assert.deepEqual(suggested.map(step=>step.selected.artifact.digest),['localActor','remoteScene']);
  assert.deepEqual(suggested[0].options.map(option=>option.artifact.digest),
    ['blockedActor','localActor','popularActor']);
  assert.deepEqual(resolve(local,new Map([['actor@1','popularActor']]))
    .map(step=>step.selected.artifact.digest),['popularActor','remoteScene']);
  const fallback=await prepare([root],[],library(build('blockedActor')),inspect,catalog,'local');
  assert.deepEqual(resolve(fallback,new Map()).map(step=>step.selected.artifact.digest),
    ['popularActor','remoteScene']);
  const hub=await prepare([root],[],cached,inspect,catalog,'install');
  assert.deepEqual(resolve(hub,new Map()).map(step=>step.selected.artifact.digest),
    ['popularActor','remoteScene']);
  const preview=await prepare([root],[],cached,inspect,catalog,'preview');
  assert.deepEqual(resolve(preview,new Map()).map(step=>step.selected.artifact.digest),
    ['popularActor','remoteScene']);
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
  assert.equal(resolve(blocked,new Map())[0].problem,'conflict');
  assert.equal(blocked.occupied.get('actor@1'),'provider');
  const unavailable=await prepare([root],[defaultCopy],library(available),readBuild,async()=>null);
  assert.equal(resolve(unavailable,new Map())[0].problem,'offline');
  assert.equal(unavailable.occupied.get('actor@1'),'provider');
});

test('a named replacement can use its subject in an empty default slot, while a default root reserves it',async()=>{
  const named={...active('provider','cast'),scopeId:'world:one',digest:'old'};
  const replacement=build('provider','upgraded'),fallback=build('provider','default');
  const readBuild=read({upgraded:{requires:['actor@1']},default:{provides:['actor@1']}});
  const choices=[{artifact:replacement,replacing:named}];
  const plan=await prepare(choices,[named],library(fallback),readBuild,offline);
  assert.deepEqual(resolve(plan,new Map()).map(s=>s.selected?.artifact.digest),['default']);
  const defaultRoot=await prepare([{artifact:replacement}],[],library(fallback),readBuild,offline);
  assert.equal(resolve(defaultRoot,new Map())[0].problem,'conflict');
});

test('an occupied slot explains only an exact declaration and never hides a free alternative',async()=>{
  const installed=[{...active('provider'),enabled:false}];
  const listing={id:'author/provider',subject:'provider',content:root.artifact.content,
    card:{name:'Provider',version:'2'},file:{digest:'new'},contracts:{provides:['actor@1']}};
  const readBuild=async digest=>{
    if(digest==='broken')throw Error('unavailable');
    return contracts(digest==='app'?{requires:['actor@1']}:{provides:['actor@1']});
  };
  const broken=build('provider','broken');
  const run=(offers,...local)=>prepare([root],installed,library(broken,...local),readBuild,async()=>offers);
  const plan=await run([listing]);
  assert.equal(plan.occupied.get('actor@1'),'provider');
  assert.equal(resolve(plan,new Map())[0].problem,'conflict');
  for(const provides of [['actor@2'],['actor@01']]){
    const other=await run([{...listing,contracts:{provides}}]);
    assert.equal(resolve(other,new Map())[0].problem,'missing');
  }
  const alternative=await run([listing],build('other'));
  assert.equal(resolve(alternative,new Map())[0].selected.artifact.subject,'other');
});

test('occupied-slot diagnostics skip covered needs and bound optional reads across old builds',async()=>{
  const history=Array.from({length:100},(_,i)=>build('actor',String(i)));
  const installed=[{...active('actor'),enabled:false}];
  let reads=0;
  const readBuild=async digest=>{
    if(digest==='app')return contracts({requires:['story@1']});
    if(digest==='story')return contracts({provides:['story@1'],requires:['actor@1']});
    if(digest==='alternative')return contracts({provides:['actor@1']});
    reads++;
    throw Error('unavailable');
  };
  const run=(...items)=>prepare([root],installed,library(build('story'),...items,...history),readBuild,offline);
  assert.equal(resolve(await run(build('alternative')),new Map()).at(-1).selected.artifact.subject,'alternative');
  assert.equal(reads,0);
  assert.equal(resolve(await run(),new Map()).at(-1).problem,'missing');
  assert.equal(reads,32);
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
  const separate=await prepare([upgrade],[old],local,readBuild,offline,'separate');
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

test('a disabled replacement validates the new declaration without changing active contracts',async()=>{
  const disabled={...old,enabled:false};
  const replacement={artifact:upgrade.artifact,replacing:disabled};
  const installed=[disabled,consumer];
  const checked=[];
  const readBuild=async digest=>{
    checked.push(digest);
    assert.equal(digest,'v2');
    return contracts({provides:['actor@2'],requires:['absent@1']});
  };
  const {provided,missing}=await requirements([replacement],installed,readBuild);
  assert.deepEqual(checked,['v2']);
  assert.deepEqual([...provided],[]);
  assert.deepEqual([...missing],[]);
  await assert.rejects(prepare([replacement],installed,new Map(),async()=>{
    return contracts({requires:['unversioned']});
  },assert.fail),/invalid-contracts/);
  assert.equal((await requirements([{replacing:disabled}],installed,assert.fail)).missing.size,0);
});

test('disabled providers are excluded from optional provider discovery',async()=>{
  const contract='rintawa.development@1';
  const studio={...active('studio'),enabled:false};
  assert.equal(await hasDeclaredProvider([studio],assert.fail,contract),false);
});

test('optional provider discovery skips malformed declarations and propagates other read failures',async()=>{
  const contract='rintawa.development@1';
  const bad=active('bad'),studio=active('studio');
  const readBuild=read({bad:{provides:['unversioned']},studio:{provides:[contract]}});
  assert.equal(await hasDeclaredProvider([bad],readBuild,contract),false);
  assert.equal(await hasDeclaredProvider([bad,studio],readBuild,contract),true);
  const failure=Error('unavailable');
  await assert.rejects(hasDeclaredProvider([studio],async()=>{throw failure;},contract),error=>error===failure);
});

test('invalid Hub declarations cannot veto valid providers or explain occupied slots',async()=>{
  const listing=(subject,digest,provides)=>({id:'team/'+subject,subject,content:root.artifact.content,
    card:{name:subject,version:'1'},file:{digest},contracts:{provides}});
  const invalid=listing('broken','bad',['actor@1','invalid']);
  const remote=listing('remote','remote',['actor@1']);
  const local=build('local');
  const readBuild=read({app:{requires:['actor@1']},local:{provides:['actor@1']}});
  const plan=await prepare([root],[],library(local),readBuild,async()=>[invalid,remote]);
  assert.deepEqual(plan.providers.map(p=>p.artifact.digest),['local','remote']);
  assert.deepEqual(resolve(plan,new Map()).flatMap(step=>step.options.map(p=>p.artifact.digest)),['local','remote']);
  const sameDigest=await prepare([root],[],library(local),readBuild,
    async()=>[listing('local','local',['actor@1','invalid'])]);
  assert.equal(resolve(sameDigest,new Map())[0].selected.artifact.digest,'local');
  assert.equal(sameDigest.providers[0].listing,undefined);
  const occupied=await prepare([root],[{...active('broken'),enabled:false}],new Map(),readBuild,
    async()=>[invalid]);
  assert.equal(occupied.occupied.size,0);
  assert.equal(resolve(occupied,new Map())[0].problem,'missing');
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
