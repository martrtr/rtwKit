import { BridgeError, type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from '@rintawa/domain';

type LoadedMedia = { reference: AssetRef; url: string; blob: Blob; revoke: () => void };
type Entry = { users: number; promise: Promise<LoadedMedia>; loaded?: LoadedMedia };
const panels = new WeakMap<Client, Map<string, Entry>>();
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
  }finally{await domain.request('release-media',{operation}).catch(()=>{});}
}
async function readLocal(client:Client,reference:AssetRef):Promise<LoadedMedia>{
  for(let attempt=0;;attempt++){
    try{return {...await client.media(reference),reference};}
    catch(error){if(attempt>=3||!transient(error))throw error;await pause(100*(attempt+1));}
  }
}
async function loadMedia(client:Client,url:string):Promise<LoadedMedia>{
  const result=await fetchReference(client,url);
  try{return await readLocal(client,result.reference); }
  catch(error){
    // A local CAS miss must not turn a persisted cache entry into a permanent failure.
    if(!result.cached || !(error instanceof BridgeError) || error.code!=='invalid-asset')throw error;
    const fresh=await fetchReference(client,url,true);
    return readLocal(client,fresh.reference);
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
export function acquireRemoteMedia(client:Client,url:string):{media:Promise<LoadedMedia>;release:()=>void}{
  let cache=panels.get(client);
  if(!cache){cache=new Map();panels.set(client,cache);}
  let entry=cache.get(url);
  if(!entry){
    const created:Entry={users:0,promise:Promise.resolve(null!)};
    created.promise=loadMedia(client,url).then(value=>{
      created.loaded=value;trim(cache!);return value;
    },error=>{if(cache!.get(url)===created)cache!.delete(url);throw error;});
    entry=created;
  }
  entry.users++;cache.delete(url);cache.set(url,entry);
  const lease=entry;let released=false;
  return {media:lease.promise,release:()=>{if(released)return;released=true;lease.users--;trim(cache!);}};
}
