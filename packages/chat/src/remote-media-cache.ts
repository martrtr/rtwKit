import { BridgeError, type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from '@rintawa/domain';

type LoadedMedia = { reference: AssetRef; url: string; blob: Blob; revoke: () => void };
type Entry = { users: number; allowNetwork:boolean; promise: Promise<LoadedMedia>; loaded?: LoadedMedia };
const notCached = "media-not-cached";
const panels = new WeakMap<Client, Map<string, Entry>>();
type CachedReference = {urlHash:string;reference:AssetRef};
const referenceIndexes = new WeakMap<Client, Promise<Map<string,AssetRef>>>();

/** Start one authorized cache-index lookup alongside the initial transcript reads. */
export function primeRemoteMediaCache(client:Client):void {
  if(referenceIndexes.has(client))return;
  const domain=new DomainClient(client,'rintawa/chat/v1');
  const read=async()=>{
    for(let attempt=0;;attempt++){
      try{return await domain.request<CachedReference[]>('cached-media');}
      catch(error){if(attempt>=3||!transient(error))throw error;await pause(100*(attempt+1));}
    }
  };
  const index=read().then(rows=>{
    return new Map(rows.slice(0,128).filter(row=>/^[0-9a-f]{64}$/.test(row.urlHash)).map(row=>[row.urlHash,row.reference]));
  }).catch(()=>new Map<string,AssetRef>());
  referenceIndexes.set(client,index);
}
async function urlHash(url:string):Promise<string|undefined>{
  if(!globalThis.crypto?.subtle)return undefined;
  try {
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(url));
    return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
  } catch { return undefined; }
}

const MAX_IDLE_BYTES = 64 * 1024 * 1024;
const MAX_IDLE_ENTRIES = 64;
const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve,milliseconds));
const transient = (e: unknown) => (e instanceof DomainError || e instanceof BridgeError) && ['unavailable','limit-exceeded','queue-full'].includes(e.code);
type Reply = { status:'ready';reference:AssetRef } | { status:'pending';operation:string } | { status:'failed';reason?:string };
async function fetchReference(client:Client,url:string,refresh=false):Promise<{reference:AssetRef;cached:boolean}> {
  const domain=new DomainClient(client,'rintawa/chat/v1');
  const deadline=Date.now()+90_000;
  let begin:Reply;
  // A cached lookup should not queue behind a cold, potentially large media request.
  for (;;) {
    try {begin=await domain.request<Reply>('begin-media',{url,refresh});break;}
    catch(error){if(!transient(error)||Date.now()>=deadline)throw error;await pause(200);}
  }
  if(begin.status==='ready')return {reference:begin.reference,cached:true};
  if(begin.status!=='pending')throw Error(begin.reason??'media-unavailable');
  const operation=begin.operation;
  try {
    while(Date.now()<deadline){
      try{
        const result=await domain.request<Reply>('media-status',{operation});
        if(result.status==='ready')return {reference:result.reference,cached:false};
        if(result.status==='failed')throw Error(result.reason??'media-unavailable');
      }catch(error){if(!transient(error))throw error;}
      await pause(150);
    }
    throw Error('media-timeout');
  }finally{void domain.request('release-media',{operation}).catch(()=>{});}
}
async function readLocal(client:Client,reference:AssetRef):Promise<LoadedMedia>{
  for(let attempt=0;;attempt++){
    try{return {...await client.media(reference),reference};}
    catch(error){if(attempt>=3||!transient(error))throw error;await pause(100*(attempt+1));}
  }
}
function remember(index:Map<string,AssetRef>|undefined,key:string|undefined,reference:AssetRef){
  if(!index||!key)return;
  index.delete(key);index.set(key,reference);
  if(index.size>128)index.delete(index.keys().next().value!);
}
async function loadMedia(client:Client,url:string,allowNetwork:()=>boolean):Promise<LoadedMedia>{
  const lookup=referenceIndexes.get(client);
  const key=lookup?await urlHash(url):undefined;
  const index=key?await lookup:undefined;
  const known=key?index?.get(key):undefined;
  if(!known&&!allowNetwork())throw Error(notCached);
  const result=known?{reference:known,cached:true}:await fetchReference(client,url);
  try{
    const loaded=await readLocal(client,result.reference);
    remember(index,key,result.reference);
    return loaded;
  }
  catch(error){
    // A local CAS miss must not turn a persisted cache entry into a permanent failure.
    if(!result.cached || !(error instanceof BridgeError) || error.code!=='invalid-asset')throw error;
    if(key)index?.delete(key);
    if(!allowNetwork())throw Error(notCached);
    const fresh=await fetchReference(client,url,true);
    const loaded=await readLocal(client,fresh.reference);
    remember(index,key,fresh.reference);
    return loaded;
  }
}
function trim(cache:Map<string,Entry>){
  let count=0,bytes=0;
  for(const item of cache.values())if(!item.users&&item.loaded){count++;bytes+=Number(item.loaded.reference.size);}
  for(const [key,item] of cache){
    if(count<=MAX_IDLE_ENTRIES&&bytes<=MAX_IDLE_BYTES)break;
    if(item.users||!item.loaded)continue;
    cache.delete(key);item.loaded.revoke();count--;bytes-=Number(item.loaded.reference.size);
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
