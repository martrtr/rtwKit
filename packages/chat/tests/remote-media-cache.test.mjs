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
