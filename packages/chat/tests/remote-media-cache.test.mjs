import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BridgeError } from '@rintawa/bridge';
import { acquireRemoteMedia } from '../src/remote-media-cache.ts';
const reply=value=>[new TextEncoder().encode(JSON.stringify({ok:true,value}))];
function fixture(cache=new Map()){
  let queries=0,reads=0;
  const client={
    async request(method,{key,blob}){
      if(method==='ui.cache.get')return cache.get(key);
      if(method==='ui.cache.put')cache.set(key,blob);
      else assert.fail(method);
    },
    async query(_point,bytes){
      const req=JSON.parse(new TextDecoder().decode(bytes));
      switch(req.method){
        case 'begin-media':queries++;return reply({status:'pending',operation:'token'});
        case 'media-status':return reply({status:'ready'});
        case 'media-chunk':reads++;return reply({size:1,bytes:'AA==',mediaType:'video/webm'});
        case 'release-media':return reply(null);
        default:assert.fail(req.method);
      }
    }
  };
  return {client,counts:()=>({queries,reads})};
}
test('remote media stays decoded across unmount and remount within the same channel',async()=>{
  const f=fixture();
  const one=acquireRemoteMedia(f.client,'https://example.invalid/video.webm');
  const value=await one.media;one.release();
  const two=acquireRemoteMedia(f.client,'https://example.invalid/video.webm');
  assert.equal((await two.media).url,value.url);two.release();
  assert.deepEqual(f.counts(),{queries:1,reads:1});
});
test('remote cache is channel isolated and bounds released object URLs',async()=>{
 const a=fixture(),b=fixture();
 for(let i=0;i<65;i++){const lease=acquireRemoteMedia(a.client,'https://example.invalid/'+i);await lease.media;lease.release();}
 assert.deepEqual(a.counts(),{queries:65,reads:65});
 const first=acquireRemoteMedia(a.client,'https://example.invalid/0');
 assert.equal(first.loaded,undefined);await first.media;first.release();
 assert.equal(a.counts().queries,65);
 const other=acquireRemoteMedia(b.client,'https://example.invalid/64');await other.media;other.release();
 assert.equal(b.counts().reads,1);
});
test('a new channel reads a warm entry without HTTP, eviction allows a new fetch',async()=>{
 const cache=new Map(),url='https://example.invalid/image';
 for(const count of [1,0,1]){
   const f=fixture(cache);
   const lease=acquireRemoteMedia(f.client,url);assert.equal((await lease.media).blob.type,'video/webm');lease.release();
   assert.equal(f.counts().queries,count);
   if(!count)cache.clear();
 }
});
test('a transient chunk failure is retried without another HTTP admission',async()=>{
 const f=fixture(),original=f.client.query;
 let first=true;
 f.client.query=async(point,bytes)=>{
  if(first&&JSON.parse(new TextDecoder().decode(bytes)).method==='media-chunk'){first=false;throw new BridgeError('unavailable')}
  return original(point,bytes);
 };
 const lease=acquireRemoteMedia(f.client,'https://example.invalid/busy');await lease.media;lease.release();
 assert.equal(f.counts().queries,1);
 assert.equal(first,false);
});
test('idle byte budget cannot evict a live lease',async()=>{
 const f=fixture();
 const blob=new Blob([new Uint8Array(32*1024*1024)]);
 f.client.request=async()=>blob;
 const live=acquireRemoteMedia(f.client,'https://example.invalid/live');await live.media;
 for(let i=0;i<3;i++){const lease=acquireRemoteMedia(f.client,'https://example.invalid/idle-'+i);await lease.media;lease.release();}
 const first=acquireRemoteMedia(f.client,'https://example.invalid/idle-0');assert.equal(first.loaded,undefined);await first.media;first.release();
 const again=acquireRemoteMedia(f.client,'https://example.invalid/live');assert.equal((await again.media).url,(await live.media).url);
 again.release();live.release();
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
