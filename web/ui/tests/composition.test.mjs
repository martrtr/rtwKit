import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileFacet} from '@rintawa/ui/offers';
import {contextFacet, viewFacet} from '@rintawa/ui/contributions';
import {graphTargets} from '@rintawa/ui/graph';

const point = 'example/values/v1';
function producer(id, value, worldId=null) {
  return {id,worldId,activation:'1',title:id,launchable:true,provides:[],
    restoreKey:{worldId,instanceId:id,componentId:'ui'},
    offers:[{point,payload:JSON.stringify({id:'value',value})}]};
}
test('compile once, skip unrelated views and refresh only the changed dependency',()=>{
  let decodes=0, merges=0;
  const plan=compileFacet(null,point,
    bind=>bind(point,data=>{ decodes++;return data.value; }).items,
    (parts,rejected)=>{ merges++;return {rows:parts.flat(),rejected}; });
  const input=Array.from({length:1000},(_,i)=>producer(String(i),i));
  const first=plan(input);
  assert.equal(first.rows.length,1000);
  const copy=structuredClone(input).reverse();
  copy[3].offers.push({point:'other',payload:'{}'});
  assert.equal(plan([...copy,producer('3',3,'elsewhere')]),first);
  assert.deepEqual([decodes,merges],[1000,1]);
  copy[0]=producer('999',99999);
  const second=plan(copy);
  assert.equal(second.rows.at(-1).value,99999);
  assert.equal(second.rows[0],first.rows[0]);
  assert.deepEqual([decodes,merges],[1001,2]);
  copy[0]={...copy[0],activation:'2'};
  assert.equal(plan(copy).rows.at(-1).view.activation,'2');
  assert.deepEqual([decodes,merges],[1002,3]);
  const collision=plan([...copy,{...copy[0],offers:[]}]);
  assert.equal(collision.rejected,1);
  assert.equal(collision.rows.length,999);
  assert.equal(plan(copy).rows.length,1000);
  assert.equal(decodes,1003);
  assert.deepEqual(plan([]),{rows:[],rejected:0});
});
test('same catalog composes independent ordered sections and graph actions; stale and malformed entries retire',()=>{
  const a=producer('a',0);
  const settings='rintawa/ui/settings/sections/v1';
  const section=viewFacet(null,settings,'title');
  const graph=contextFacet(null,'rintawa.graph.worlds@1');
  a.offers=[
    {point:settings,payload:JSON.stringify({id:'settings',title:'Options',order:5})},
    {point:'rintawa/ui/context-views/v1',payload:JSON.stringify({id:'lobby',context:'rintawa.graph.worlds@1',label:'Lobby',order:1})},
  ];
  const options=section([a]);
  assert.equal(options.items[0].label,'Options');
  assert.equal(graph([a]).items[0].action,'lobby');
  const b=structuredClone(a);
  b.offers[1].payload='not JSON';
  assert.equal(section([b]),options);
  assert.deepEqual(graph([b]),{items:[],rejected:1});
  assert.equal(graph([{...a,worldId:'other'}]).items.length,0);
  assert.equal(section([{...a,provides:[{id:'test',version:1,selected:true}]}]).items[0].view.provides[0].selected,true);
});
const geometry={width:100,height:90,radii:[15,10],edges:[[0,1]],fixed:0};
const owner={instanceId:'a',componentId:'backend',activation:'1'};
test('one directed layout request, geometry only, no titles, identities or model data',async()=>{
  const positions=[[0,0],[25,-18]];
  let request;
  const client={request:async()=>[owner],queryPeer:async(...args)=>{
    request=args;return [new TextEncoder().encode(JSON.stringify(positions))];
  }};
  const cancel=new AbortController();
  assert.deepEqual(await graphTargets(client,{...geometry,labels:['private'],edges:[[0,1,'secret']]},cancel.signal),positions);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(request[1])),geometry);
  assert.equal(request[2],owner);
  assert.equal(request[3],cancel.signal);
});
test('no ambiguous layout, invalid coordinates, missing or stale reply is applied',async()=>{
  const cancel=new AbortController();
  let calls=0;
  const client={request:async()=>[owner,owner],queryPeer:async()=>{calls++;}};
  const run=()=>graphTargets(client,geometry,cancel.signal);
  assert.equal(await run(),null);
  assert.equal(calls,0);
  client.request=async()=>[owner];
  for(const output of ['[]','[[1,2],[3,4]]','[[0,0],[null,2]]','[[0,0],[1e500,2]]','[[0,0],[800,2]]','{']){
    client.queryPeer=async()=>[new TextEncoder().encode(output)];
    assert.equal(await run(),null);
  }
  client.queryPeer=async()=>{cancel.abort();return [new TextEncoder().encode('[[0,0],[20,30]]')];};
  assert.equal(await run(),null);
});

test('selection, presentation and ownership changes invalidate projections, even with the same declaration',()=>{
  const plan=compileFacet(null,point,(_bind,view)=>view,parts=>parts);
  const row=producer('one',1);
  row.provides=[{id:'example',version:1,selected:false}];
  const [initial]=plan([row]);
  const selected={...row,provides:[{...row.provides[0],selected:true}]};
  const [live]=plan([selected]);
  assert.notEqual(initial,live);
  assert.equal(live.provides[0].selected,true);
  const renamed={...selected,title:'new title',launchable:false};
  assert.equal(plan([renamed])[0].title,'new title');
  assert.deepEqual(plan([{...renamed,restoreKey:{...row.restoreKey,worldId:'different'}}]),[]);
  assert.equal(plan([row])[0].launchable,true);
});
