import type {Client} from '@rintawa/bridge';
export async function cacheRead(client:Client,key:string){
  try{
    const blob=await client.request('ui.cache.get',{key});
    if(blob instanceof Blob)return blob;
  }catch{/* A missing cache must not block the authorized source. */}
}
export async function cacheWrite(client:Client,key:string,blob:Blob){
  try{await client.request('ui.cache.put',{key,blob})}catch{/* Persistence is best effort. */}
}
export async function blobKey(url:string){
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(url));
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function readChunks(next:(offset:number)=>Promise<{bytes:string;size:number;mediaType:string}>,limit:number){
  const parts:Uint8Array<ArrayBuffer>[]=[];
  let offset=0,total=0,type='';
  do{
    const {bytes,size,mediaType}=await next(offset);
    if(!Number.isSafeInteger(size)||size<=0||size>limit||!bytes||offset&&(total!==size||type!==mediaType))throw Error('invalid-media');
    type=mediaType;total=size;
    const raw=atob(bytes),part=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)part[i]=raw.charCodeAt(i);
    parts.push(part);offset+=part.length;
  }while(offset<total);
  if(offset!==total)throw Error('invalid-media');
  return new Blob(parts,{type});
}
