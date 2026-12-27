import {test} from 'node:test';
import assert from 'node:assert/strict';
import {describeViews, OfferCache} from '../src/offer-cache.ts';

test('discovery batches cold views, does not poll warm metadata and retires disappeared bindings',async()=>{
  const cache=new OfferCache();
  const catalog=Array.from({length:67},(_,i)=>({id:String(i),activation:'1',hasOffers:i!==0}));
  const batches=[];
  const fetch=async ids=>{
    batches.push(ids.length);
    return ids.map(id=>({id,activation:'1',offers:[{point:'example/tool/v1',payload:'{}'}]}));
  };
  const first=await cache.read(catalog,fetch);
  assert.equal(first[0].offers,undefined);
  assert.equal((await cache.read(catalog,fetch))[1].offers,first[1].offers);
  assert.deepEqual(batches,[32,32,2]);
  await cache.read([],fetch);
  await cache.read(catalog.slice(0,2),fetch);
  assert.equal(batches.at(-1),1);
  const changed=[{...catalog[1],activation:'2'}];
  assert.equal((await cache.read(changed,fetch))[0].offers,undefined);
  assert.equal((await cache.read(changed,async()=>[]))[0].offers,undefined);
  await assert.rejects(cache.read(changed,async()=>{throw Error('disconnected')}));
  const fresh=await cache.read(changed,async()=>[{id:'1',activation:'2',offers:[{point:'new/v1',payload:'{}'}]}]);
  assert.equal(fresh[0].offers[0].point,'new/v1');
  assert.throws(()=>fresh[0].offers.push({}));
});

test('v1 descriptions bind only to the same live provider and scope', async () => {
  const provider = {instanceId:'instance',componentId:'ui',activation:'7'};
  const reply = {provider,payload:new TextEncoder().encode('{"id":"example"}')};
  const view = {id:'v',activation:'7',worldId:null,restoreKey:{...provider,worldId:null}};
  const world = {...view,id:'w',worldId:'w',restoreKey:{...provider,worldId:'w'},navigation:'world'};
  const client = {worldId:null,querySourced:async point => {
    if (point.includes('setup')) return [reply,reply];
    if (point.includes('system')) return [{...reply,payload:new Uint8Array([255])}];
    if (point.includes('navigation')) return [{...reply,provider:{...provider,activation:'6'}}];
    return [reply];
  }};
  const [global,remote,other] = await describeViews(client,[view,world,
    {...view,restoreKey:{...view.restoreKey,componentId:'another'}}]);
  assert.deepEqual(global.offers,[{point:'rintawa/ui/settings/sections/v1',payload:'{"id":"example"}'}]);
  assert.deepEqual(remote.offers,[{point:'rintawa/ui/navigation/v1',payload:'world'}]);
  assert.deepEqual(other.offers,[]);
});

test('catalog snapshots are delivered without triggering live discovery',async()=>{
  const cache = new OfferCache();
  const [view] = await cache.read([{id:'w',activation:'1',hasOffers:true,navigation:'world'}],
    async () => [{id:'w',activation:'1',offers:[{point:'example/test/v1',payload:'{}'}]}]);
  assert.equal('hasOffers' in view,false);
  assert.equal('navigation' in view,false);
  assert.equal(view.offers.length,1);
});
