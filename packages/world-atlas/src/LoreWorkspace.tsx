import { useEffect, useRef, useState, type RefObject } from 'react';
import { decodeBytes, type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient, type Operation } from '@rintawa/domain';
import { Button, Status } from '@rintawa/ui';

type Lore = {revision:string;name:string;content:AssetRef|null;keys:string[];secondaryKeys:string[];enabled:boolean;constant:boolean;selective:boolean;caseSensitive:boolean;priority:number;order:number;position:'before-character'|'after-character';scanDepth:number;tokenBudget:number};
type Item=Lore&{id:string};
type Page={items:Item[];next:string|null};
type Selection={entries:{id:string;name:string;content:AssetRef|null;position:Lore['position']}[];truncated:boolean;omitted:number};
const fresh=():Lore=>({revision:'1',name:'',content:null,keys:[],secondaryKeys:[],enabled:false,constant:false,selective:false,caseSensitive:false,priority:0,order:0,position:'after-character',scanDepth:4,tokenBudget:8192});
const bytes=(value:string)=>new TextEncoder().encode(value);
async function readText(client:Client,ref:AssetRef|null):Promise<string>{
  if(!ref)return '';
  if(ref.mediaType!=='text/plain'||BigInt(ref.size)>65536n)throw new Error('Invalid lore text asset');
  const handle=await client.request('asset-store.open-asset',{reference:ref}) as string;
  const parts:Uint8Array[]=[];
  try{for(;;){const part=decodeBytes(await client.request('asset-store.read-asset',{handle,maximumBytes:32768}));if(!part.length)break;parts.push(part);}}
  finally{await client.request('asset-store.close-asset',{handle});}
  const all=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const part of parts){all.set(part,offset);offset+=part.length;}
  if(all.length!==Number(ref.size))throw new Error('Lore asset length mismatch');
  return new TextDecoder('utf-8',{fatal:true}).decode(all);
}
async function storeText(client:Client,domain:DomainClient,text:string):Promise<AssetRef|null>{
  if(!text)return null;
  const raw=bytes(text);if(raw.length>65536)throw new Error('Lore text exceeds 64 KiB');
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
  const digest='sha256:'+Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
  const resource=await client.upload(new Blob([raw],{type:'text/plain'}),'lore.txt');
  let op:Operation|undefined;
  try{
    op=await domain.begin('begin-store-asset',{resource});
    const result=await domain.wait(op);
    if(result.status==='failed')throw new Error(result.reason);
    if(result.status==='unknown')throw new Error('Asset result unknown; check this exact asset before retrying.');
    return {digest,size:String(raw.length),mediaType:'text/plain'};
  }finally{if(op)void domain.release(op).catch(()=>{});void domain.request('discard-resource',{resource}).catch(()=>{});}
}
function terms(s:string){return s.split('\n').map(x=>x.trim()).filter(Boolean);}
export function LoreWorkspace({client,pending,onBusy}:{client:Client;pending:RefObject<Promise<void>|null>;onBusy:(busy:boolean)=>void}){
  const domain=useRef(new DomainClient(client,'rintawa/world-atlas/v1'));
  const alive=useRef(true),working=useRef(false);
  const [items,setItems]=useState<Item[]>([]),[more,setMore]=useState<string|null>(null);
  const [selected,setSelected]=useState<Item|null>(null),[draft,setDraft]=useState<Lore|null>(null),[body,setBody]=useState('');
  const [keys,setKeys]=useState(''),[secondary,setSecondary]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [uncertain,setUncertain]=useState<string|null>(null),[previewText,setPreviewText]=useState(''),[preview,setPreview]=useState<(Selection&{bodies:string[]})|null>(null);
  const run=(action:()=>Promise<void>)=>{if(working.current||!alive.current)return;working.current=true;setBusy(true);onBusy(true);setError('');const task=(async()=>{try{await action();}catch(e){if(alive.current)setError(e instanceof Error?e.message:String(e));}finally{working.current=false;if(alive.current){setBusy(false);onBusy(false);}}})();pending.current=task;void task.finally(()=>{if(pending.current===task)pending.current=null;});};
  async function list(after?:string){const page=await domain.current.request<Page>('list-lore',after?{after}:{});if(!alive.current)return;setItems(old=>after?[...new Map([...old,...page.items].map(i=>[i.id,i])).values()]:page.items);setMore(page.next);}
  useEffect(()=>{alive.current=true;run(()=>list());return()=>{alive.current=false;};},[]);
  async function show(item:Item){const text=await readText(client,item.content);if(!alive.current)return;const {id: _id,...record}=item;setSelected(item);setDraft(record);setBody(text);setKeys(item.keys.join('\n'));setSecondary(item.secondaryKeys.join('\n'));setPreview(null);setNotice('');}
  async function save(){
    if(!draft)return;
    if(bytes(body).length>65536)throw new Error('Lore text exceeds 64 KiB');
    const content=selected&&body===await readText(client,selected.content)?selected.content:await storeText(client,domain.current,body);
    const record:Lore={...draft,revision:selected?String(BigInt(selected.revision)+1n):'1',content,keys:terms(keys),secondaryKeys:terms(secondary)};
    const itemId=selected?.id??(await domain.current.allocate(1))[0];let op:Operation|undefined;
    try{
      op=await domain.current.begin(selected?'begin-update-lore':'begin-create-lore',{itemId,record,...(selected?{expectedRevision:selected.revision}:{})});
      const result=await domain.current.wait(op);
      if(result.status==='failed')throw new Error(result.reason);
      if(result.status==='unknown'){setUncertain(itemId);setNotice('Save outcome unknown. Read the exact record before another edit.');return;}
      const saved=await domain.current.request<Item>('get-lore',{itemId});if(!alive.current)return;await show(saved);setNotice('Saved.');await list();
    }finally{if(op)void domain.current.release(op).catch(()=>{});}
  }
  const patch=(value:Partial<Lore>)=>{if(draft)setDraft({...draft,...value});setPreview(null);};
  const valid=!!draft&&bytes(draft.name).length<=256&&bytes(body).length<=65536&&(!draft.enabled||!!body)
    &&[keys,secondary].every(s=>terms(s).length<=32&&terms(s).every(t=>bytes(t).length<=256))
    &&Number.isInteger(draft.priority)&&Math.abs(draft.priority)<=10000&&Number.isInteger(draft.order)&&Math.abs(draft.order)<=1000000
    &&Number.isInteger(draft.scanDepth)&&draft.scanDepth>=0&&draft.scanDepth<=256&&Number.isInteger(draft.tokenBudget)&&draft.tokenBudget>=0&&draft.tokenBudget<=65536;
  return <div className="atlas-lore">
    <p>World lore is shown to Narrator when its conditions match. It does not grant characters private knowledge.</p>
    {error&&<Status error>{error}</Status>}{notice&&<Status>{notice}</Status>}{busy&&<Status>Working…</Status>}
    {uncertain&&<section><p>Save result for {uncertain} is unknown.</p><Button disabled={busy} onClick={()=>run(async()=>{const saved=await domain.current.request<Item>('get-lore',{itemId:uncertain});await show(saved);setUncertain(null);setNotice('Saved record reread.');await list();})}>Reread record</Button></section>}
    <div className="world-atlas-body"><nav aria-label="Lore entries"><section><h2>Lorebook <Button disabled={busy||!!uncertain} onClick={()=>{setSelected(null);setDraft(fresh());setBody('');setKeys('');setSecondary('');setPreview(null);}}>New note</Button></h2>
      {items.map(item=><button className={`row${selected?.id===item.id?' selected':''}`} key={item.id} disabled={busy||!!uncertain} onClick={()=>run(async()=>show(await domain.current.request<Item>('get-lore',{itemId:item.id})))}><strong>{item.name||'Untitled'}</strong><small>{item.enabled?'Enabled':'Disabled'} · {item.constant?'Always relevant':'Keyword match'}</small></button>)}
      {more&&<Button disabled={busy||!!uncertain} onClick={()=>run(()=>list(more))}>More notes</Button>}<Button disabled={busy} onClick={()=>run(()=>list())}>Reload</Button>
    </section></nav>
    <section className="editor" aria-label="Lore editor">{draft?<><h2>{selected?'Edit':'New'} note</h2>
      <label>Name<input value={draft.name} maxLength={256} disabled={busy} onChange={e=>patch({name:e.target.value})}/></label>
      <label>Content<textarea value={body} disabled={busy} onChange={e=>{setBody(e.target.value);setPreview(null);}}/></label><small>{bytes(body).length} / 65536 UTF-8 bytes</small>
      <label><input type="checkbox" checked={draft.enabled} disabled={busy} onChange={e=>patch({enabled:e.target.checked})}/> Enable for narration</label>
      <label><input type="checkbox" checked={draft.constant} disabled={busy} onChange={e=>patch({constant:e.target.checked})}/> Always relevant</label>
      <label><input type="checkbox" checked={draft.selective} disabled={busy} onChange={e=>patch({selective:e.target.checked})}/> Require both primary and secondary keys</label>
      <label><input type="checkbox" checked={draft.caseSensitive} disabled={busy} onChange={e=>patch({caseSensitive:e.target.checked})}/> Case sensitive</label>
      <label>Primary keys (one per line)<textarea value={keys} disabled={busy} onChange={e=>setKeys(e.target.value)}/></label>
      <label>Secondary keys (one per line)<textarea value={secondary} disabled={busy} onChange={e=>setSecondary(e.target.value)}/></label>
      <label>Position<select value={draft.position} disabled={busy} onChange={e=>patch({position:e.target.value as Lore['position']})}><option value="before-character">Before character</option><option value="after-character">After character</option></select></label>
      <label>Priority<input type="number" value={draft.priority} disabled={busy} onChange={e=>patch({priority:Number(e.target.value)})}/></label>
      <label>Order<input type="number" value={draft.order} disabled={busy} onChange={e=>patch({order:Number(e.target.value)})}/></label>
      <label>Scan depth (messages)<input type="number" value={draft.scanDepth} disabled={busy} onChange={e=>patch({scanDepth:Number(e.target.value)})}/></label>
      <label>Token budget (conservative UTF-8 byte bound)<input type="number" value={draft.tokenBudget} disabled={busy} onChange={e=>patch({tokenBudget:Number(e.target.value)})}/></label>
      <div className="actions"><Button className="primary" disabled={busy||!!uncertain||!valid} onClick={()=>run(save)}>Save note</Button><Button disabled={busy} onClick={()=>setDraft(null)}>Close</Button></div>
    </>:<p>Select a note or create one.</p>}</section></div>
    <details className="lore-preview"><summary>Preview relevant saved notes</summary><div className="editor"><p>Preview reads saved lore and does not call AI.</p><label>Example context<textarea value={previewText} disabled={busy} onChange={e=>{setPreviewText(e.target.value);setPreview(null);}}/></label><Button disabled={busy||bytes(previewText).length>16384} onClick={()=>run(async()=>{const selection=await domain.current.request<Selection>('select-lore',{text:previewText});const bodies=await Promise.all(selection.entries.map(e=>readText(client,e.content)));if(alive.current)setPreview({...selection,bodies});})}>Preview selection</Button>
      {preview&&<section>{preview.entries.length===0&&<p>No matching notes.</p>}{preview.entries.map((e,i)=><article key={e.id}><h3>{e.name||'Untitled'}</h3><p className="lore-body">{preview.bodies[i]}</p><small>{e.position}</small></article>)}{preview.truncated&&<small>{preview.omitted} entries omitted by the declared budget.</small>}</section>}
    </div></details>
  </div>;
}
