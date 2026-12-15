import test from 'node:test';
import assert from 'node:assert/strict';
import {contributionLabel, viewContributions} from '../src/contributions.ts';
const provider={instanceId:'a',componentId:'view',activation:'7'};
const view={id:'actual',worldId:'world-a',activation:'7',title:'Section',launchable:false,provides:[],restoreKey:{worldId:'world-a',instanceId:'a',componentId:'view'}};
const reply=(data,source=provider)=>({provider:source,payload:new TextEncoder().encode(JSON.stringify(data))});
test('only the exact native reply source can contribute its live view',async()=>{
 const replies=[reply({id:'good',title:'A',order:0}),reply({id:'forged',title:'Fake',order:0,instanceId:'b'}),reply({id:'stale',title:'Stale',order:0},{...provider,activation:'6'}),reply({id:'unknown',title:'Unknown',order:0},{...provider,instanceId:'b'})];
 const items=await viewContributions({querySourced:async()=>replies,views:async()=>[view]},'sections','title');
 assert.equal(items.items.length,1);assert.equal(items.items[0].view,view);assert.equal(items.items[0].label,'A');assert.equal(items.rejected,3);
});
test('duplicate, stopped, ambiguous and malformed contributions supply no route',async()=>{
 const good=reply({id:'good',label:'Panel Probe',order:1});
 for(const [replies,views]of [[[good,good],[view]],[[good],[]],[[good],[view,{...view,id:'duplicate'}]],[[reply({id:'x',label:'x'.repeat(129),order:1})],[view]],[[reply({id:'x',label:'Unsafe',order:Infinity})],[view]]]){const result=await viewContributions({querySourced:async()=>replies,views:async()=>views},'actions','label');assert.deepEqual(result.items,[]);assert.ok(result.rejected>0);}
});


test('presentation scope is filtered by the exact attested view, not a claimed identity',async()=>{
 const globalView={...view,worldId:null,restoreKey:{...view.restoreKey,worldId:null}};
 const data={id:'appearance',title:'Appearance',order:0,scope:'global'};
 for(const [v,count] of [[view,0],[globalView,1]]){
  const result=await viewContributions({querySourced:async()=>[reply(data)],views:async()=>[v]},'sections','title');
  assert.equal(result.items.length,count);assert.equal(result.rejected,0);
 }
 const world=await viewContributions({querySourced:async()=>[reply({...data,scope:'world'})],views:async()=>[view]},'sections','title');
 assert.equal(world.items.length,1);
 const invalid=await viewContributions({querySourced:async()=>[reply({...data,scope:['global']})],views:async()=>[globalView]},'sections','title');
 assert.equal(invalid.rejected,1);assert.equal(invalid.items.length,0);
});

test('host labels use the provider’s exact or base translation, with an authored fallback', async () => {
  const descriptor = { id: 'tool', label: 'Tool', order: 0, translations: { 'pt-br': 'Ferramenta', fr: 'Outil' } };
  const discover = data => viewContributions({ querySourced: async () => [reply(data)], views: async () => [view] }, 'actions', 'label');
  const { items: [item] } = await discover(descriptor);
  assert.equal(contributionLabel(item, 'pt-BR'), 'Ferramenta');
  assert.equal(contributionLabel(item, 'fr-CA'), 'Outil');
  assert.equal(contributionLabel(item, 'ru'), 'Tool');
  assert.equal((await discover({ ...descriptor, translations: { fr: 'x'.repeat(129) } })).rejected, 1);
  assert.equal((await discover({ ...descriptor, translations: { fr: 'Outil', FR: 'Second' } })).rejected, 1);
});

test('Character views accept built-in and namespaced roles without changing other contribution points', async () => {
  const data = { id: 'tools', label: 'Tools', order: 1, characterRoles: ['npc', 'example.guild.member'] };
  const discover = (value, point = 'rintawa/character/detail-views/v1') => viewContributions({
    querySourced: async () => [reply(value)], views: async () => [view],
  }, point, 'label');
  const allowed = await discover(data);
  assert.deepEqual(allowed.items[0].characterRoles, data.characterRoles);
  for (const roles of [[], ['npc', 'npc'], ['unknown'], [42], 'player']) {
    const invalid = await discover({ ...data, characterRoles: roles });
    assert.equal(invalid.items.length, 0);
    assert.equal(invalid.rejected, 1);
  }
  assert.equal((await discover(data, 'rintawa/ui/settings/sections/v1')).items.length, 0);
});
