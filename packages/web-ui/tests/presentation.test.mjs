import assert from 'node:assert/strict';
import test from 'node:test';
import { exactDialog, resolveDialog } from '../src/presentation.ts';

const world = 'first-world';
const contract = 'rintawa.ui.settings.renderer';

function view(worldId, selected = true) {
  return {
    id: worldId ?? 'home',
    activation: 'current',
    worldId,
    restoreKey: { worldId, instanceId: 'settings', componentId: 'ui' },
    launchable: true,
    title: 'Settings',
    provides: [{ id: contract, version: 1, selected }],
  };
}

test('Settings follows the selected scope and falls back to Home when its World stops', () => {
  const home = view(null), scoped = view(world);
  const target = { title: 'Settings', target: { kind: 'provider', contract, scope: world } };
  const views = [home, scoped];
  assert.equal(resolveDialog(target, views, world, true, true).view, scoped);
  assert.equal(resolveDialog(target, views, world, true, false).canDock, false);
  assert.equal(resolveDialog(target, views, world, true, true).canDock, true);
  assert.equal(resolveDialog(target, views, world, false, false).view, home);
  assert.equal(resolveDialog(target, views, world, false, false).canDock, false);
  assert.equal(resolveDialog(target, [home, view(world, false)], world, true, true).view, null);
  assert.equal(resolveDialog(target, [...views, view(world)], world, true, true).view, null);
});

test('exact dialogs require the same activation, scope and running World', () => {
  const scoped = view(world);
  const dialog = exactDialog(scoped, { draft: 'abc' });
  assert.equal(resolveDialog(dialog, [scoped], world, true, true).view, scoped);
  assert.equal(resolveDialog(dialog, [{ ...scoped, activation: 'replacement' }], world, true, true).view, null);
  assert.equal(resolveDialog(dialog, [scoped], 'another-world', true, true).view, null);
  assert.equal(resolveDialog(dialog, [scoped], world, false, true).view, null);
  assert.deepEqual(dialog.state, { draft: 'abc' });
});

test('a launchable Home tool may open over the World without becoming a World panel', () => {
  const home = view(null), scoped = view(world);
  const tool = { ...exactDialog(home), target: { ...exactDialog(home).target, kind: 'host-tool' } };
  assert.equal(resolveDialog(tool, [home, scoped], world, true, true).view, home);
  assert.equal(resolveDialog(tool, [home], world, true, true).canDock, false);
  assert.equal(resolveDialog(tool, [{ ...home, launchable: false }], world, true, true).view, null);
  assert.equal(resolveDialog(exactDialog(home), [home], null, false, false).canDock, true);
});
