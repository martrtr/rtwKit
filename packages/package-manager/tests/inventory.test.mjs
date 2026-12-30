import test from 'node:test';
import assert from 'node:assert/strict';
import { readInventory, readTemplateUsage, readUsage, olderBuilds, templateSetup } from '../src/inventory.ts';
const build = n => ({digest: 'sha256:'+String(n).padStart(64,'0'), name: 'Package', content:'rintawa.extension@1', subject:'example.package', version:'1.0.0'});

test('template setup groups exact local builds and requires one enabled copy per digest',()=>{
  const first=build(1),second={...build(2),subject:'other.package'};
  const library=new Map([first,second].map(item=>[item.digest,item]));
  const required=[first,first,second].map(({digest},index)=>({artifact:digest,target:'target'+index,componentId:'backend'}));
  const setup=(...host)=>templateSetup(required,host,library);
  const copy={...first,enabled:true,slot:'named',instanceId:'one'};
  assert.deepEqual(setup().install,[first,second]);
  assert.deepEqual(setup(copy,{...copy,enabled:false,instanceId:'two'}).install,[second]);
  assert.deepEqual(setup(copy,{...second,enabled:true}).pending,[]);
  const duplicate=setup(copy,{...copy,instanceId:'two'});
  assert.deepEqual(duplicate.install,[]);
  assert.deepEqual(duplicate.pending[0].copies.map(s=>s.instanceId),['one','two']);
  assert.equal(setup({...copy,enabled:false}).pending[0].copies[0].slot,'named');
  assert.deepEqual(setup({...copy,enabled:false}).install,[]);
  assert.deepEqual(setup({...copy,digest:build(3).digest}).install,[],'same version, different build');
});

test('template setup never guesses between occupied slots or substitutes a missing archive',()=>{
  const required=[1,2].map(n=>({artifact:build(n).digest}));
  const library=new Map([1,2].map(n=>[build(n).digest,build(n)]));
  assert.deepEqual(templateSetup(required,[],library).install,[],'two builds for one default slot');
  library.delete(build(2).digest);
  const {pending,install}=templateSetup(required,[],library);
  assert.equal(pending[1].artifact,null);
  assert.deepEqual(install,[]);
  library.set(build(1).digest,{...build(1),error:'invalid'});
  assert.equal(templateSetup(required,[],library).pending[0].artifact,null);
});
test('all exact builds are loaded newest-first, including same-version and boundary duplicates', async () => {
  const calls = [];
  const expected = Array.from({length:33}, (_,i)=>build(33-i));
  const actual = await readInventory(async cursor => {
    calls.push(cursor);
    if (cursor===null) return {items:expected.slice(0,16),next:'opaque-1'};
    if (cursor==='opaque-1') return {items:[expected[15],...expected.slice(16,32)],next:'opaque-2'};
    return {items:expected.slice(32),next:null};
  });
  assert.deepEqual(calls,[null,'opaque-1','opaque-2']);
  assert.deepEqual(actual,expected);
});
test('a repeated cursor is rejected instead of looping or exposing a partial catalog', async () => {
  await assert.rejects(readInventory(async()=>({items:[build(1)],next:'same'})),/Invalid inventory cursor/);
});
test('abandoned observations stop between pages', async () => {
  const abort = new AbortController();
  let calls=0;
  await assert.rejects(readInventory(async()=>{calls++;abort.abort();return {items:[build(1)],next:'more'};},abort.signal),{name:'AbortError'});
  assert.equal(calls,1);
});
test('cleanup retains the newest build per subject and origin, selected builds and non-extensions',()=>{
  const remote=n=>({...build(n),hubId:'example'});
  const list=[{...build(9),error:'bad'},build(8),remote(7),build(6),build(5),
    {...remote(4),content:'rintawa.world-template@1'},remote(3),{...build(2),subject:'other'}, {...build(1),digest:'bad'},
    {...build(10),content:'rintawa.application@1'}];
  assert.deepEqual(olderBuilds(list,new Set([build(6).digest])),[build(5),remote(3)]);
});

test('cleanup keeps exact Host requirements even without a selected copy',async()=>{
  const worlds=[{worldId:'a',title:'Stopped',active:false},{worldId:'b',title:'Running',active:true}];
  const used=await readUsage(worlds,'General',async(method,{scopeId})=>{
    if(method==='selections')return scopeId==='host'?[{...build(4),enabled:false}]:[];
    assert.equal(method,'execution-requirements');
    assert.notEqual(scopeId,'host');
    return [{artifact:build(2).digest,target:'a'},{artifact:build(2).digest,target:'b'}];
  });
  assert.deepEqual(used.get(build(2).digest),{selected:[],required:['Stopped','Running']});
  assert.deepEqual(used.get(build(4).digest),{selected:['General'],required:[]});
  assert.deepEqual(olderBuilds([5,4,3,2].map(build),new Set(used.keys())),[build(3)]);
});

test('a failed World requirement read cannot produce a partial cleanup plan',async()=>{
  await assert.rejects(readUsage([{worldId:'a',title:'Stopped'}],'General',async method=>{
    if(method==='selections')return [];
    throw Error('unavailable');
  }),/unavailable/);
});

test('same-titled Worlds are distinct and named copies count once per World',async()=>{
  const worlds=['world-123456','world-654321'].map(worldId=>({worldId,title:'Story'}));
  const used=await readUsage(worlds,'General',async(method,{scopeId})=>{
    if(scopeId==='host')return [];
    return method==='selections'?[build(1),{...build(1),slot:'other'}]:[{artifact:build(2).digest}];
  });
  const titles=['Story · 123456','Story · 654321'];
  assert.deepEqual(used.get(build(1).digest).selected,titles);
  assert.deepEqual(used.get(build(2).digest).required,titles);
});

const template=id=>({...build(1),digest:'sha256:'+id.repeat(64),content:'rintawa.world-template@1'});
const descriptor={
  name:'Story',
  components:[{artifact:build(4).digest,enabled:false,slot:'other'}],
  hostRequirements:[{artifact:build(3).digest}],
  artifacts:[{digest:build(4).digest},{digest:build(2).digest}],
};
test('templates retain exact component, Host and embedded builds once per template',async()=>{
  const items=[...[5,4,3,2,1].map(build),template('a'),{...template('b'),error:'metadata exceeds inventory limit'}];
  const calls=[];
  const used=await readTemplateUsage(items,async digest=>{
    calls.push(digest);
    return digest===template('a').digest?descriptor:{...descriptor,components:[],artifacts:[]};
  });
  assert.deepEqual(calls,[template('a').digest,template('b').digest]);
  assert.deepEqual(used.get(build(4).digest),['Story · aaaaaaaa']);
  assert.deepEqual(used.get(build(3).digest),['Story · aaaaaaaa','Story · bbbbbbbb']);
  assert.deepEqual(used.get(build(2).digest),['Story · aaaaaaaa']);
  assert.deepEqual(olderBuilds(items,new Set(used.keys())),[build(1)]);
  const refreshed=await readTemplateUsage([template('a')],async()=>descriptor);
  assert.deepEqual(refreshed.get(build(3).digest),['Story']);
});

test('incomplete template scans never report a partial set of references',async()=>{
  const items=[template('a'),template('b')];
  await assert.rejects(readTemplateUsage(items,async digest=>{
    if(digest===items[1].digest)throw Error('unavailable');
    return descriptor;
  }),/unavailable/);
  await assert.rejects(readTemplateUsage([{...items[0],content:null,error:'unreadable'}],assert.fail),/unreadable/);
  const controller=new AbortController();
  let calls=0;
  await assert.rejects(readTemplateUsage(items,async()=>{
    calls++;
    controller.abort();
    return descriptor;
  },controller.signal),{name:'AbortError'});
  assert.equal(calls,1);
});
