import type {RestoreKey} from '@rintawa/bridge';

export const defaultLimit=5_000_000_000n;
type State={used:number;limit:string;clock:number};
type Meta={size:number;stamp:number};
type Action={kind:'get';key:string}|{kind:'put';key:string;blob:Blob}|{kind:'limit';limit:bigint}|{kind:'stats'};
const initial=():State=>({used:0,limit:String(defaultLimit),clock:0});
export function partition({worldId,instanceId,componentId}:RestoreKey,key:string){
  return JSON.stringify([worldId,instanceId,componentId,key]);
}
let opening:Promise<IDBDatabase>|undefined;
function database(){
  if(!opening)opening=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('rintawa-ui-cache',1);
    request.onupgradeneeded=()=>{
      const db=request.result;
      db.createObjectStore('bodies');
      db.createObjectStore('entries').createIndex('age','stamp');
      db.createObjectStore('settings');
    };
    request.onerror=()=>{opening=undefined;reject(request.error)};
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();opening=undefined};
      db.onclose=()=>{opening=undefined};
      resolve(db);
    };
  });
  return opening;
}
// An IndexedDB read-write transaction serializes LRU changes across tabs. Eviction
// walks only the small index, without loading all cached images into memory.
async function transact(action:Action,release=0){
  const db=await database();
  return new Promise<{state:State;hit?:Blob}>((resolve,reject)=>{
    const tx=db.transaction(['settings','entries','bodies'],'readwrite');
    const entries=tx.objectStore('entries'),bodies=tx.objectStore('bodies'),settings=tx.objectStore('settings');
    const read=settings.get('budget');
    let state:State,hit:Blob|undefined;
    tx.oncomplete=()=>resolve({state,hit});
    tx.onabort=()=>reject(tx.error);
    read.onsuccess=()=>{
      state=read.result??initial();
      if(action.kind==='stats'&&!release)return;
      if(action.kind==='limit')state.limit=String(action.limit);
      const trim=()=>{
        const limit=BigInt(state.limit);
        const save=()=>settings.put(state,'budget');
        if(!release&&BigInt(state.used)<=limit){save();return}
        const scan=entries.index('age').openCursor();
        scan.onsuccess=()=>{
          const row=scan.result;
          if(!row||release<=0&&BigInt(state.used)<=limit){save();return}
          state.used-=row.value.size;release-=row.value.size;
          bodies.delete(row.primaryKey);row.delete();row.continue();
        };
      };
      if(action.kind==='stats'||action.kind==='limit'){trim();return}
      const {key}=action;
      const request=entries.get(key);
      request.onsuccess=()=>{
        const previous:Meta|undefined=request.result;
        if(action.kind==='get'){
          if(!previous)return;
          const body=bodies.get(key);body.onsuccess=()=>{hit=body.result};
          entries.put({...previous,stamp:++state.clock},key);settings.put(state,'budget');return;
        }
        const size=action.blob.size+new TextEncoder().encode(key).length;
        if(BigInt(size)>BigInt(state.limit))return;
        state.used+=size-(previous?.size??0);
        entries.put({size,stamp:++state.clock},key);bodies.put(action.blob,key);
        trim();
      };
    };
  });
}
export async function cacheAction(action:Action){
  try{return await transact(action)}
  catch(error){
    if(action.kind!=='put'||!(error instanceof DOMException)||error.name!=='QuotaExceededError')throw error;
    await transact({kind:'stats'},action.blob.size+65536);
    return transact(action);
  }
}
export async function cached(caller:RestoreKey,key:string,blob?:Blob){
  const id=partition(caller,key);
  const result=await cacheAction(blob?{kind:'put',key:id,blob}:{kind:'get',key:id});
  return result.hit??null;
}
