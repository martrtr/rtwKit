import test from 'node:test';
import assert from 'node:assert/strict';
import { readInventory, olderBuilds } from '../src/inventory.ts';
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
    {...remote(4),content:'rintawa.world-template@1'},remote(3),{...build(2),subject:'other'}, {...build(1),digest:'bad'}];
  assert.deepEqual(olderBuilds(list,new Set([build(6).digest])),[build(5),remote(3)]);
});
