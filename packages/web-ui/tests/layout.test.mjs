import assert from 'node:assert/strict';
import test from 'node:test';
import { readLayout } from '../src/layout.ts';

const worldId = '00000000-0000-4000-8000-000000000001';
const foreignId = '00000000-0000-4000-8000-000000000002';
const layout = () => ({
  version: 1,
  panels: [{ panelId: 'panel', restoreKey: { worldId, instanceId: 'instance', componentId: 'probe' } }],
  dockview: {
    grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { id: 'group', views: ['panel'], activeView: 'panel' }, size: 640 }] }, height: 480, width: 640, orientation: 'HORIZONTAL' },
    panels: { panel: { id: 'panel', contentComponent: 'extension', title: 'Panel Probe' } }, activeGroup: 'group',
  },
});

test('layout preserves stable identity and accepts the supported Dockview profile', () => {
  const saved = layout(); assert.deepEqual(readLayout(saved, worldId), saved);
});
test('only the two pinned World tabs can be restored without extension keys', () => {
  const saved = layout();
  const group = saved.dockview.grid.root.data[0].data;
  for (const id of ['world-overview', 'world-settings']) {
    group.views.unshift(id);
    saved.dockview.panels[id] = { id, contentComponent: 'world', pinned: true };
  }
  group.activeView = 'world-overview';
  assert.deepEqual(readLayout(saved, worldId), saved);
  saved.dockview.panels['world-overview'].pinned = false;
  assert.equal(readLayout(saved, worldId), null);
  saved.dockview.panels['world-overview'].pinned = true;
  saved.dockview.panels.panel.contentComponent = 'world';
  assert.equal(readLayout(saved, worldId), null);
});
test('layout rejects executable panel parameters and popout URLs before restoration', () => {
  const params = layout(); params.dockview.panels.panel.params = { url: 'https://example.invalid' };
  assert.equal(readLayout(params, worldId), null);
  const popout = layout(); popout.dockview.popoutGroups = [{ url: 'https://example.invalid' }];
  assert.equal(readLayout(popout, worldId), null);
});
test('layout rejects duplicate and dangling panel references and malformed World identity', () => {
  const duplicate = layout(); duplicate.dockview.grid.root.data[0].data.views.push('panel');
  assert.equal(readLayout(duplicate, worldId), null);
  const dangling = layout(); dangling.dockview.grid.root.data[0].data.views = ['missing'];
  assert.equal(readLayout(dangling, worldId), null);
  const world = layout(); world.panels[0].restoreKey.worldId = 'other-world';
  assert.equal(readLayout(world, worldId), null);
});

test('Dockview live serializer optional undefined fields do not invalidate saved JSON', () => {
  const saved = layout(); saved.dockview.panels.panel.tabComponent = undefined;
  assert.deepEqual(readLayout(saved, worldId), layout());
  saved.dockview.panels.panel.tabComponent = 'props.defaultTabComponent';
  assert.deepEqual(readLayout(saved, worldId), saved);
  saved.dockview.panels.panel.tabComponent = 'unapproved-renderer';
  assert.equal(readLayout(saved, worldId), null);
});

test('readLayout rejects cross-World and host-scope layouts, including mixed grids', () => {
  const saved = layout();
  assert.equal(readLayout(saved, foreignId), null);
  saved.panels[0].restoreKey.worldId = null;
  assert.equal(readLayout(saved, worldId), null);
  const empty = layout();
  empty.panels = []; empty.dockview.panels = {}; empty.dockview.grid.root.data = []; delete empty.dockview.activeGroup;
  assert.deepEqual(readLayout(empty, worldId), empty);
  assert.equal(readLayout(empty, 'invalid'), null);
});

test('layout rejects arrays in enum fields without coercion', () => {
  const orientation = layout();
  orientation.dockview.grid.orientation = ['HORIZONTAL'];
  assert.equal(readLayout(orientation, worldId), null);
  const renderer = layout();
  renderer.dockview.panels.panel.renderer = ['always'];
  assert.equal(readLayout(renderer, worldId), null);
  const header = layout();
  header.dockview.grid.root.data[0].data.headerPosition = ['top'];
  assert.equal(readLayout(header, worldId), null);
});
