import assert from 'node:assert/strict';
import test from 'node:test';
import {loadPersonas} from '../src/persona-catalog.ts';

test('empty and partial pages preserve results and merge identical profiles across Worlds', async () => {
  const row = (id, world, digest) => ({id, world, profile: {name:'Morgan', portrait:{digest}}});
  const pages = new Map([
    [null, {items:[row('1','Bay','a')], next:'1', partial:false}],
    ['1', {items:[], next:'2', partial:true}],
    ['2', {items:[row('3','Acre','a'),row('4','Bay','a'),row('5','Dale','b')], next:null, partial:false}],
  ]);
  const previews = [];
  const {personas, partial} = await loadPersonas(async after => pages.get(after), rows => previews.push(rows));
  assert.equal(previews.length, 1);
  assert.deepEqual(previews[0].map(p=>p.worlds), [['Bay']]);
  assert.equal(partial, true);
  assert.deepEqual(personas.map(p=>p.worlds), [['Acre','Bay'],['Dale']]);
  assert.equal(personas[0].profile.portrait.digest, 'a');
});

test('a stalled cursor or lost reader access stops the scan', async () => {
  await assert.rejects(loadPersonas(async () => ({items:[], next:'1', partial:false})), /invalid-cursor/);
  await assert.rejects(loadPersonas(async after => {
    if (after) throw Error('access-denied');
    return {items:[], next:'1', partial:false};
  }), /access-denied/);
});
