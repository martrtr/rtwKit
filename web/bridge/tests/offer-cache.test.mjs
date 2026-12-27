import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OfferCache} from '../src/offer-cache.ts';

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
