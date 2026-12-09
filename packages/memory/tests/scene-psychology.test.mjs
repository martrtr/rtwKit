import test from 'node:test';
import assert from 'node:assert/strict';
import { enableScenePsychology } from '../src/scene-psychology.ts';

const id = (suffix) => '00000000-0000-7000-8000-' + String(suffix).padStart(12, '0');
const chat = id(10), player = id(11), actorA = id(12), actorB = id(13), lore = id(14), narrator=id(15);
const existing = id(21), fresh = id(22);
function fixture(unknownAt = '') {
  const calls = [], progress = [], states = new Map([[existing, {
    id: existing, revision: '5', observerId: actorA, conversationId: chat,
    lastEntryId: id(99), enabled: false, narrationEnabled: false, automaticEnabled: false,
  }]]), cognition = new Map([[actorA, { revision: '3', enabled: false }]]);
  const deps = {
    read: async (owner, method, args = {}) => {
      if (owner === 'scenes' && method === 'get-scene') return { id: chat, scene: { revision: '1' } };
      if (owner === 'scenes' && method === 'list-members') {
        assert.equal(args.expectedRevision, '1');
        return { sceneId: chat, revision: '1', items: (args.after ? [actorB, lore] : [player, narrator, actorA]).map(itemId => ({ itemId })), next: args.after ? null : actorA };
      }
      if (owner === 'roleplay' && method === 'get-roles') return { playerId: player, narratorId:narrator, revision: '2' };
      if (owner === 'characters' && method === 'get') {
        assert.notEqual(args.itemId, player);assert.notEqual(args.itemId,narrator);
        if (args.itemId === lore) throw Error('not-found');
        return { id: args.itemId, profile: { name: 'Same name' } };
      }
      if (owner === 'memory' && method === 'list-subscriptions') return { items: [...states.values()], next: null };
      if (owner === 'memory' && method === 'get-subscription') return { ...states.get(args.subscriptionId) };
      if (owner === 'memory' && method === 'get-cognition') return { state: cognition.get(args.characterId) ?? null };
      throw Error(`unexpected ${owner}/${method}`);
    },
    allocate: async () => fresh,
    mutate: async (method, args, capture) => {
      calls.push({ method, args, capture });
      const { subscriptionId: sid } = args;
      if (method === unknownAt) return false;
      if (method === 'begin-create-subscription') {
        states.set(sid, { id: sid, revision: '1', observerId: args.observerId, conversationId: args.conversationId, enabled: true, lastEntryId: null });
        return true;
      }
      if (method === 'begin-configure-cognition') {
        assert.equal(args.expectedStateRevision,cognition.get(args.characterId)?.revision??null);
        assert.equal(capture.kind,'character');
        cognition.set(args.characterId,{revision:'6',enabled:args.enabled});
        return true;
      }
      const sub=states.get(sid);
      assert.equal(args.expectedRevision,sub.revision);
      assert.equal(capture.expectedRevision,sub.revision);
      if (method === 'begin-set-narration') sub.narrationEnabled = args.enabled;
      if (method === 'begin-set-automatic') sub.automaticEnabled = args.enabled;
      if (method === 'begin-set-enabled') sub.enabled = args.enabled;
      sub.revision = String(Number(sub.revision) + 1);
      return true;
    },
    isNotFound: e => e.message === 'not-found',
    isDuplicate: e => e.message === 'duplicate-subscription',
    progress: value => progress.push(value),
  };
  return { deps, calls, progress, states };
}
test('scene setup uses exact member identities, reuses pairs and preserves existing cadence', async () => {
  const { deps, calls, progress, states } = fixture();
  assert.deepEqual(await enableScenePsychology(chat, deps), [actorA, actorB]);
  const policy = calls.filter(c => c.method === 'begin-set-automatic-policy');
  assert.equal(policy.length, 1);
  assert.equal(policy[0].args.subscriptionId, fresh);
  assert.equal(policy[0].args.targetMessages, 8);
  const extraction=calls.filter(c=>c.method==='begin-configure-extraction');
  assert.equal(extraction.length,1);assert.equal(extraction[0].args.subscriptionId,fresh);assert.equal(extraction[0].args.settings.enabled,true);
  assert.equal(calls.filter(c => c.method === 'begin-create-subscription').length, 1);
  assert.deepEqual(states.get(existing).lastEntryId, id(99));
  for (const sub of states.values()) {
    assert.equal(sub.enabled, true);
    assert.equal(sub.automaticEnabled, true);
    assert.equal(sub.narrationEnabled, true);
  }
  assert.deepEqual(progress.at(-1).actors.map(a => [a.id, a.status]), [[actorA, 'Enabled'], [actorB, 'Enabled']]);
});
test('an unconfirmed mutation stops before any later mutation or actor', async () => {
  const { deps, calls, progress } = fixture('begin-set-narration');
  assert.equal(await enableScenePsychology(chat, deps), null);
  assert.deepEqual(calls.map(c => c.method), ['begin-configure-cognition', 'begin-set-narration']);
  assert.deepEqual(progress.at(-1).actors.map(a => a.status), ['Unconfirmed; check saved state.', 'Not started']);
});
test('scene or player role changes detected before mutations', async () => {
  const { deps, calls } = fixture();
  const read = deps.read;
  let n = 0;
  deps.read = async (owner, method, args) => method === 'get-scene'
    ? { id: chat, scene: { revision: String(++n) } }
    : read(owner, method, args);
  await assert.rejects(() => enableScenePsychology(chat, deps), /changed/);
  assert.equal(calls.length, 0);
});

test('known duplicate recovers exact auto-enrolled pair without resetting cadence or replaying create', async () => {
  const { deps, calls, states } = fixture();
  const mutate = deps.mutate, concurrent = id(23);
  let creates=0;
  deps.mutate = async (method, args, capture) => {
    if (method === 'begin-create-subscription') {
      creates++;
      states.set(concurrent, { id: concurrent, revision: '1', observerId: actorB, conversationId: chat,
        lastEntryId: null, enabled: true, narrationEnabled: false, automaticEnabled: false });
      throw Error('duplicate-subscription');
    }
    return mutate(method,args,capture);
  };
  assert.deepEqual(await enableScenePsychology(chat,deps),[actorA,actorB]);
  assert.equal(creates,1);
  assert.ok(!calls.some(c=>c.method==='begin-set-automatic-policy'));
  assert.ok(states.get(concurrent).narrationEnabled && states.get(concurrent).automaticEnabled);
  assert.ok(!states.has(fresh));
});
