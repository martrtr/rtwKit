import { BridgeError, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from '@rintawa/domain';

import {blobKey,cacheRead,cacheWrite,readChunks} from '@rintawa/ui/cache';
type LoadedMedia = { url: string; blob: Blob; revoke: () => void };
type Entry = { users: number; allowNetwork:boolean; promise: Promise<LoadedMedia>; loaded?: LoadedMedia };
const notCached = "media-not-cached";
const panels = new WeakMap<Client, Map<string, Entry>>();
const MAX_IDLE_BYTES = 64 * 1024 * 1024;
const MAX_IDLE_ENTRIES = 64;
const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve,milliseconds));
const transient = (e: unknown) => (e instanceof DomainError || e instanceof BridgeError) && ['unavailable','limit-exceeded','queue-full'].includes(e.code);
type Reply = { status:'ready' } | { status:'pending';operation:string } | { status:'failed';reason?:string };
async function fetchBlob(client:Client,url:string):Promise<Blob> {
  const domain=new DomainClient(client,'rintawa/chat/v1');
  const deadline=Date.now()+90_000;
  let begin:Reply;
  for (;;) {
    try {begin=await domain.request<Reply>('begin-media',{url});break;}
    catch(error){if(!transient(error)||Date.now()>=deadline)throw error;await pause(200);}
  }
  if(begin.status!=='pending')throw Error(begin.status==='failed'&&begin.reason||'media-unavailable');
  const operation=begin.operation;
  try {
    while(Date.now()<deadline){
      try{
        const result=await domain.request<Reply>('media-status',{operation});
        if(result.status==='ready')return await readChunks(async offset=>{
          for(let attempt=0;;attempt++){
            try{return await domain.request<{bytes:string;size:number;mediaType:string}>('media-chunk',{operation,offset})}
            catch(error){if(!transient(error)||attempt>=3)throw error;await pause(100*(attempt+1))}
          }
        },32*1024*1024);
        if(result.status==='failed')throw Error(result.reason??'media-unavailable');
      }catch(error){if(!transient(error))throw error;}
      await pause(150);
    }
    throw Error('media-timeout');
  }finally{void domain.request('release-media',{operation}).catch(()=>{});}
}
async function loadMedia(client:Client,url:string,allowNetwork:()=>boolean):Promise<LoadedMedia>{
  const key=globalThis.crypto?.subtle?'url/'+await blobKey(url):undefined;
  let blob=key?await cacheRead(client,key):undefined;
  if(!blob){
    if(!allowNetwork())throw Error(notCached);
    blob=await fetchBlob(client,url);
    if(key)await cacheWrite(client,key,blob);
  }
  const objectURL=URL.createObjectURL(blob);
  return {url:objectURL,blob,revoke:()=>URL.revokeObjectURL(objectURL)};
}
function trim(cache:Map<string,Entry>){
  let count=0,bytes=0;
  for(const item of cache.values())if(!item.users&&item.loaded){count++;bytes+=item.loaded.blob.size;}
  for(const [key,item] of cache){
    if(count<=MAX_IDLE_ENTRIES&&bytes<=MAX_IDLE_BYTES)break;
    if(item.users||!item.loaded)continue;
    cache.delete(key);item.loaded.revoke();count--;bytes-=item.loaded.blob.size;
  }
}
export function acquireRemoteMedia(client:Client,url:string,allowNetwork=true):{media:Promise<LoadedMedia>;loaded?:LoadedMedia;release:()=>void}{
  let cache=panels.get(client);
  if(!cache){cache=new Map();panels.set(client,cache);}
  let entry=cache.get(url);
  if(!entry){
    const created:Entry={users:0,allowNetwork,promise:Promise.resolve(null!)};
    const load=()=>loadMedia(client,url,()=>created.allowNetwork);
    created.promise=load().catch(error=>{
      // A completed message can join a cache-only read just as it misses.
      if(created.allowNetwork&&error instanceof Error&&error.message===notCached)return load();
      throw error;
    }).then(value=>{
      created.loaded=value;trim(cache!);return value;
    },error=>{if(cache!.get(url)===created)cache!.delete(url);throw error;});
    entry=created;
  }
  entry.allowNetwork ||= allowNetwork;
  entry.users++;cache.delete(url);cache.set(url,entry);
  const lease=entry;let released=false;
  return {media:lease.promise,loaded:lease.loaded,release:()=>{if(released)return;released=true;lease.users--;trim(cache!);}};
}
