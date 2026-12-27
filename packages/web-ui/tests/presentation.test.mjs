import assert from 'node:assert/strict';
import test from 'node:test';
import { exactDialog, resolveDialog, worldRoot, worldRenderer } from '../src/presentation.ts';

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

test('exact dialogs require the same activation, scope and running World', () => {
  const scoped = view(world);
  const dialog = exactDialog(scoped, { draft: 'abc' });
  assert.equal(resolveDialog(dialog, [scoped], world, true, true).view, scoped);
  assert.equal(resolveDialog(dialog, [{ ...scoped, activation: 'replacement' }], world, true, true).view, null);
  assert.equal(resolveDialog(dialog, [scoped], 'another-world', true, true).view, null);
  assert.equal(resolveDialog(dialog, [scoped], world, false, true).view, null);
  assert.deepEqual(dialog.state, { draft: 'abc' });
});

test('world dialogs cannot present a global tool or settings overlay',()=>{
  const global=view(null);
  assert.equal(resolveDialog(exactDialog(global),[global],world,true,true).view,null);
});

test('only a selected renderer in the running world owns composition',()=>{
  const renderer={...view(world),launchable:false,provides:[{id:worldRenderer,version:1,selected:true}]};
  const entry={...view(world),id:'entry',restoreKey:{worldId:world,instanceId:'custom',componentId:'screen'}};
  const home={...view(null),provides:renderer.provides};
  const other={...view('different'),provides:renderer.provides};
  const catalog=[home,other,entry];
  assert.deepEqual(worldRoot(catalog,world,true,entry.restoreKey,null),{view:entry,compose:false});
  assert.equal(worldRoot(catalog,world,true,null,null).view,entry);
  assert.equal(worldRoot(catalog,world,true,undefined,null),null);
  assert.equal(worldRoot(catalog,world,true,home.restoreKey,null),null);
  catalog.push(renderer);
  assert.deepEqual(worldRoot(catalog,world,true,entry.restoreKey,null),{view:renderer,compose:true});
  assert.equal(worldRoot(catalog,world,false,entry.restoreKey,null),null);
  assert.equal(worldRoot(catalog,null,true,null,null),null);
  assert.equal(worldRoot([...catalog,{...renderer,id:'another'}],world,true,entry.restoreKey,null),null);
  renderer.provides=[{id:worldRenderer,version:1,selected:false}];
  assert.equal(worldRoot(catalog,world,true,entry.restoreKey,null),null);
});

test('standalone worlds hand off only to an exact live view and never pick an arbitrary tab',()=>{
  const first=view(world);
  const second={...view(world),id:'other',restoreKey:{...first.restoreKey,instanceId:'other'}};
  const catalog=[first,second];
  const destination={key:second.restoreKey,activation:second.activation,state:{chapter:'12'}};
  assert.equal(worldRoot(catalog,world,true,null,null),null);
  assert.deepEqual(worldRoot(catalog,world,true,first.restoreKey,destination),{view:second,compose:false,state:destination.state});
  assert.equal(worldRoot(catalog,world,true,first.restoreKey,{...destination,activation:'old'}).view,first);
});
