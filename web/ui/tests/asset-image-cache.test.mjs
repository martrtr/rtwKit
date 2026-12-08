import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireImage } from '../src/asset-image-cache.ts';
const ref={digest:'sha256:'+'1'.repeat(64),size:'3',mediaType:'image/png'};
function fixture(){let reads=0;const calls=[];return {calls,client:{async request(method){calls.push(method);if(method.endsWith('open-asset'))return '1';if(method.endsWith('read-asset'))return reads++===0?'AQID':'';return null;}}};}
test('same panel portraits share one reader and object URL; final release revokes it',async()=>{
 const f=fixture();const leases=Array.from({length:20},()=>acquireImage(f.client,ref));const urls=await Promise.all(leases.map(l=>l.url));assert.equal(new Set(urls).size,1);assert.equal(f.calls.filter(x=>x.endsWith('open-asset')).length,1);assert.equal(f.calls.filter(x=>x.endsWith('close-asset')).length,1);
 leases.slice(0,-1).forEach(l=>l.release());assert.equal((await fetch(urls[0])).status,200);leases.at(-1).release();await assert.rejects(fetch(urls[0]));
});
test('identical digest on two different channels never shares authority or bytes',async()=>{const a=fixture(),b=fixture();const x=acquireImage(a.client,ref),y=acquireImage(b.client,ref);assert.notEqual(await x.url,await y.url);assert.equal(a.calls[0],'asset-store.open-asset');assert.equal(b.calls[0],'asset-store.open-asset');x.release();y.release();});
test('unmount while opening a reader closes it without reading or publishing bytes',async()=>{
 let opened;const calls=[];const client={request(method){calls.push(method);if(method.endsWith('open-asset'))return new Promise(resolve=>{opened=resolve;});return Promise.resolve(null);}};
 const lease=acquireImage(client,ref);const rejected=assert.rejects(lease.url,{name:'AbortError'});lease.release();opened('late-reader');await rejected;
 assert.deepEqual(calls,['asset-store.open-asset','asset-store.close-asset']);
});
test('viewer retains original immutable bytes without a second asset read',async()=>{
 const f=fixture(),lease=acquireImage(f.client,ref);
 const [url,blob]=await Promise.all([lease.url,lease.blob]);
 assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),Uint8Array.from([1,2,3]));
 assert.equal(blob.type,ref.mediaType);
 assert.equal(f.calls.filter(x=>x.endsWith('open-asset')).length,1);
 lease.release();await assert.rejects(fetch(url));
 assert.equal(blob.size,3,'a retained viewer blob survives source preview URL cleanup');
});
