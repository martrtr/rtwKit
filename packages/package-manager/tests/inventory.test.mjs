import test from 'node:test';
import assert from 'node:assert/strict';
import { readInventory, readUsage, olderBuilds } from '../src/inventory.ts';
const build = n => ({digest: 'sha256:'+String(n).padStart(64,'0'), name: 'Package', content:'rintawa.extension@1', subject:'example.package', version:'1.0.0'});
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
