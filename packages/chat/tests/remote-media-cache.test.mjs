import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BridgeError } from '@rintawa/bridge';
import { acquireRemoteMedia } from '../src/remote-media-cache.ts';
const ref={digest:'sha256:'+'a'.repeat(64),size:'1',mediaType:'video/webm'};
const reply=value=>[new TextEncoder().encode(JSON.stringify({ok:true,value}))];
function fixture(){
  let queries=0,reads=0,revocations=0;const requests=[];
  const client={
    async query(_point,bytes){queries++;requests.push(JSON.parse(new TextDecoder().decode(bytes)));return reply({status:'ready',reference:ref});},
    async media(){reads++;return {url:'blob:fixture-'+reads,revoke(){revocations++;}};}
  };
  return {client,requests,counts:()=>({queries,reads,revocations})};
}
test('remote media stays decoded across unmount and remount within the same channel',async()=>{
  const f=fixture();
  const one=acquireRemoteMedia(f.client,'https://example.invalid/video.webm');
  const value=await one.media;one.release();
  const two=acquireRemoteMedia(f.client,'https://example.invalid/video.webm');
  assert.equal((await two.media).url,value.url);two.release();
  assert.deepEqual(f.counts(),{queries:1,reads:1,revocations:0});
});
test('remote cache is channel isolated and bounds released object URLs',async()=>{
 const a=fixture(),b=fixture();
 for(let i=0;i<65;i++){const lease=acquireRemoteMedia(a.client,'https://example.invalid/'+i);await lease.media;lease.release();}
 assert.deepEqual(a.counts(),{queries:65,reads:65,revocations:1});
 const other=acquireRemoteMedia(b.client,'https://example.invalid/64');await other.media;other.release();
 assert.equal(b.counts().reads,1);
});
test('missing locally cached bytes trigger exactly one refetch',async()=>{
 const f=fixture(),original=f.client.media;
 let first=true;
 f.client.media=async()=>{if(first){first=false;throw new BridgeError('invalid-asset');}return original();};
 const lease=acquireRemoteMedia(f.client,'https://example.invalid/stale');await lease.media;lease.release();
 assert.equal(f.requests.length,2);assert.equal(f.requests[1].refresh,true);
});
test('a transient local reader failure is retried without another HTTP admission',async()=>{
 const f=fixture(),original=f.client.media;
 let first=true;
 f.client.media=async()=>{if(first){first=false;throw new BridgeError('unavailable');}return original();};
 const lease=acquireRemoteMedia(f.client,'https://example.invalid/busy');await lease.media;lease.release();
 assert.equal(f.requests.length,1);
});
test('idle media reuses a bounded byte budget and never evicts a live lease',async()=>{
 const f=fixture();
 f.client.query=async()=>reply({status:'ready',reference:{...ref,size:String(32*1024*1024)}});
 const live=acquireRemoteMedia(f.client,'https://example.invalid/live');await live.media;
 for(let i=0;i<3;i++){const lease=acquireRemoteMedia(f.client,'https://example.invalid/idle-'+i);await lease.media;lease.release();}
 assert.equal(f.counts().revocations,1);
 const again=acquireRemoteMedia(f.client,'https://example.invalid/live');assert.equal((await again.media).url,(await live.media).url);
 again.release();live.release();assert.equal(f.counts().revocations,2);
});

import { createHash } from 'node:crypto';
import { primeRemoteMediaCache } from '../src/remote-media-cache.ts';
test('one warm index lookup bypasses individual begin-media calls for cached URLs',async()=>{
 const f=fixture();
 const urls=['https://example.invalid/first','https://example.invalid/second'];
 const methods=[];
 f.client.query=async(_point,bytes)=>{
  const request=JSON.parse(new TextDecoder().decode(bytes));methods.push(request.method);
  assert.equal(request.method,'cached-media');
  return reply(urls.map(url=>({urlHash:createHash('sha256').update(url).digest('hex'),reference:ref})));
 };
 primeRemoteMediaCache(f.client);
 const leases=urls.map(url=>acquireRemoteMedia(f.client,url));
 await Promise.all(leases.map(lease=>lease.media));
 leases.forEach(lease=>lease.release());
 assert.deepEqual(methods,['cached-media']);
 assert.equal(f.counts().reads,2);
 const warm=acquireRemoteMedia(f.client,urls[0]);assert.ok(warm.loaded);warm.release();
});

test('streaming cache misses never begin HTTP, and completed text can retrieve the same URL',async()=>{
 const f=fixture(),url='https://example.invalid/cold';
 const partial=acquireRemoteMedia(f.client,url,false);
 await assert.rejects(partial.media,/media-not-cached/);partial.release();
 assert.equal(f.counts().queries,0);
 const complete=acquireRemoteMedia(f.client,url);await complete.media;complete.release();
 assert.equal(f.counts().queries,1);
 const cached=acquireRemoteMedia(f.client,url,false);assert.ok(cached.loaded);cached.release();
 assert.equal(f.counts().queries,1);
});
test('a completed render joining a pending cache-only lease can fetch on miss',async()=>{
 const f=fixture(),url='https://example.invalid/join';
 const partial=acquireRemoteMedia(f.client,url,false);
 const complete=acquireRemoteMedia(f.client,url,true);
 const result=await complete.media;
 assert.equal((await partial.media).url,result.url);
 partial.release();complete.release();
 assert.equal(f.counts().queries,1);
});
