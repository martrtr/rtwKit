import test from 'node:test';
import assert from 'node:assert/strict';
import { extensionChanges } from '../src/extension-updates.ts';

const build = {version:'0.1.0', digest:'new', bytes:123};
const kit = {commit:'dev', packages:{example:build}};
const installed = {subject:'example', version:'0.1.0', digest:'old', enabled:false, slot:'copy'};

test('only changed installed identities are offered, including disabled and same version builds', () => {
  const {rows,digests,bytes} = extensionChanges(kit,[
    installed, {...installed,slot:'other'}, {...installed,digest:'new'},
    {...installed,subject:'third-party'}, {...installed,subject:'constructor'},
  ],new Map());
  assert.deepEqual(rows.map(r=>r.selection.slot),['copy','other']);
  assert.deepEqual(digests,['new']);
  assert.equal(bytes,123);
});

test('review already cached matching extensions and reject malformed or unrelated library rows', () => {
  const cached = {...build, content:'rintawa.extension@1', subject:'example'};
  const changes = item => extensionChanges(kit,[installed],new Map([['new',item]]));
  assert.equal(changes(cached).rows[0].cached,cached);
  assert.equal(changes(cached).bytes,0);
  for (const wrong of [{content:'unknown'},{error:'invalid'},{subject:'other'},{version:'0.0.1'}]) {
    assert.equal(changes({...cached,...wrong}).rows[0].cached,null);
  }
  assert.equal(extensionChanges(null,[installed],new Map()).rows.length,0);
});
