import assert from 'node:assert/strict';
import test from 'node:test';
import {readRoleplayRoles} from '../src/roleplay.ts';

const owner = {instanceId: 'workflow', componentId: 'backend', activation: '9'};
const roles = {
  playerId: '00112233-4455-6677-8899-aabbccddeeff',
  narratorId: '00112233-4455-6677-8899-aabbccddee00',
};

test('absence of the workflow and an unavailable workflow are distinct', async () => {
  assert.equal(await readRoleplayRoles({request: async () => []}), null);
  await assert.rejects(readRoleplayRoles({request: async () => [owner], queryPeer: async () => []}), /unavailable/);
});

test('role reads target the selected activation and reject malformed roles', async () => {
  const client = value => ({
    request: async (method, args) => {
      assert.equal(method, 'runtime-context.selected-providers');
      assert.deepEqual(args, {id: 'rintawa.roleplay.workflow', version: 2});
      return [owner];
    },
    queryPeer: async (point, payload, target) => {
      assert.equal(point, 'rintawa/roleplay/v2');
      assert.deepEqual(target, owner);
      assert.ok(Object.isFrozen(target));
      assert.deepEqual(JSON.parse(new TextDecoder().decode(payload)), {method:'get-roles'});
      return [new TextEncoder().encode(JSON.stringify({ok:true, value}))];
    },
  });
  assert.deepEqual(await readRoleplayRoles(client(roles)), roles);
  await assert.rejects(readRoleplayRoles(client({playerId: roles.playerId})), /protocol-error/);
});
