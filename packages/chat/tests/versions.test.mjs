import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitTrash, groupChats, messageVersions, restoreSelection } from '../src/versions.ts';

function row(id, action, parent, target, alternative) {
  const version = action && { root: 'a', parent, target, alternative, action };
  return { id, conversation: { title: 'Story', revision: alternative ? '2' : '1', version } };
}

test('explicit forks are separate even with identical titles and empty versions remain recoverable', () => {
  const rows = [row('a'), row('b', 'delete', 'a', 'm1', null), row('c'),
    row('d', 'truncate', 'b', 'm2', null), row('e', 'resume', 'd', 'm3', null)];
  const groups = groupChats(rows, 'd');
  assert.deepEqual([...groups.keys()], ['a', 'c']);
  assert.deepEqual(groups.get('a').map(r => r.id), ['a', 'b', 'd']);
  assert.equal(groupChats(rows, 'e').get('a').length, 4);
  assert.equal(messageVersions(groups.get('a')).size, 0);
});

test('nested edits, regeneration and continuation link the matching immutable message only', () => {
  const versions = messageVersions([row('a'), row('b', 'edit', 'a', 'm1', 'm2'),
    row('c', 'edit', 'b', 'm2', 'm3'), row('d', 'regenerate', 'a', 'm4', 'm5'),
    row('e', 'resume', 'd', 'm5', 'm6'), row('f', 'edit', 'a', 'm1', 'm7')]);
  assert.deepEqual(versions.get('m3').map(v => v.chat), ['a', 'b', 'c', 'f']);
  assert.equal(versions.get('m1'), versions.get('m7'));
  assert.deepEqual(versions.get('m5').map(v => v.message), ['m4', 'm5', 'm6']);
});

test('trash hides all implicit variants regardless of row order and leaves explicit forks live',()=>{
  const root=row('a'), version=row('b','edit','a','m1','m2'), fork=row('c');
  const rows=[version,fork,root];
  root.conversation.trash={trashed:true,revision:'1'};
  const hidden=splitTrash(rows,'b');
  assert.deepEqual([...hidden.groups.keys()],['c']);
  assert.deepEqual(hidden.trash,[root]);
  root.conversation.trash={trashed:false,revision:'2'};
  const restored=splitTrash(rows,'c');
  assert.equal(restored.trash.length,0);
  assert.deepEqual(restored.groups.get('a'),[version,root]);
});

test('startup restores the exact version and skips unavailable or trashed conversations', () => {
  const root = row('a');
  const alternative = row('b', 'edit', 'a', 'm1', 'm2');
  const other = row('c');
  assert.equal(restoreSelection([root, alternative, other], [undefined, 'b', 'a']), 'b');
  assert.equal(restoreSelection([root, alternative, other], ['c', 'b', 'a']), 'c');
  assert.equal(restoreSelection([root, other], ['b', 'a']), 'a');
  root.conversation.trash = { trashed: true, revision: '1' };
  assert.equal(restoreSelection([root, alternative, other], ['b', 'a', 'c']), 'c');
  assert.equal(restoreSelection([alternative], ['b']), null);
});
