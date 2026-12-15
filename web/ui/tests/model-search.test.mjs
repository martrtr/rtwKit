import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchModels } from '../src/model-search.ts';

const models = [
  {id:'vendor/alpha', name:'Alpha Chat', ownedBy:'Example Lab', contextLength:128000},
  {id:'provider/beta', name:'Beta Alpha', ownedBy:'Other Lab'},
  {id:'manual-like'}
];
const ids = (query) => searchModels(models, query).map(model => model.id);
test('model search matches ID, title, owner, and context, retaining exact IDs', () => {
  assert.deepEqual(ids('example alpha'), ['vendor/alpha']);
  assert.deepEqual(ids('BETA'), ['provider/beta']);
  assert.deepEqual(ids('128k'), ['vendor/alpha']);
  assert.deepEqual(ids('manual-like'), ['manual-like']);
  assert.deepEqual(ids('custom unlisted'), []);
  assert.deepEqual(ids(''), models.map(model => model.id));
});
test('search reaches all of a large catalog without a render limit', () => {
  const inventory = Array.from({length:700}, (_, i) => ({id:'provider/model-'+i}));
  assert.deepEqual(searchModels(inventory,'model-699'), [inventory.at(-1)]);
  assert.equal(searchModels(inventory,'').length,700);
});
