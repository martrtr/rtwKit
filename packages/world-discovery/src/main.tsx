import { t, useLocale } from '@rintawa/ui/i18n';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BridgeError, connectPanel } from '@rintawa/bridge';
import { DomainClient, DomainError } from '@rintawa/domain';
import { Button, Dialog, Status, userError } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';

type Policy={revision:string;enabled:boolean};
type Record={revision:string;conversationId:string;disposition:'provisional'|'kept'|'retired';intent:{itemId:string;kind:string;label:string;editorLabel:string;attachToScene:boolean;name:string;description:string;evidence:{entryId:string;messageId:string;revision:string}[]}};
type Page={items:Record[];next:string|null};
const discoveryError=(error:unknown)=>{
 const code=typeof error==='string'?error:error instanceof Error?error.message:'';
 const messages:{[key:string]:string}={
  'discovery-in-progress':'This discovery is still being added. Wait for it to finish.',
  'discovery-analysis-failed':'The model could not identify new entities in this part of the story.',
  'previous-analysis-outcome-unknown':'An earlier discovery check could not be confirmed. It will not be charged again.',
  'no-discovery-contributors':'No compatible discovery extensions are available.',
  'discovery-owner-unavailable':'The extension that owns this entity is unavailable.',
  'entity-write-unconfirmed':'A new record could not be confirmed. Check its owner before retrying.',
  'scene-membership-unconfirmed':'The record was saved, but its scene membership could not be confirmed.',
  'provenance-write-unconfirmed':'The record was created, but its source could not be confirmed.',
 };
 return Object.hasOwn(messages,code)?messages[code]:userError(error);
};
type SourceMessage={text:string;role:string;attribution?:{name?:string}|null};
function SourceMessages({record,chat}:{record:Record;chat:DomainClient|null}){
 const [rows,setRows]=useState<{entryId:string;text:string;label:string}[]|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 const read=async()=>{
  if(!chat||loading||rows)return;
  controller.current=new AbortController();setLoading(true);setError('');
  const signal=controller.current.signal;
  try{
   const result=[];
   for(const ref of record.intent.evidence){
    const source=await chat.request<SourceMessage>('get-message',{conversationId:record.conversationId,entryId:ref.entryId,messageId:ref.messageId,expectedRevision:ref.revision},signal);
    result.push({entryId:ref.entryId,text:source.text,label:source.attribution?.name??(source.role==='user'? t('Player') : t('Story'))});
   }
   if(!signal.aborted)setRows(result);
  }catch(e){if(!signal.aborted)setError(t('Original message changed or is unavailable. {error}', {error:userError(e)}));}
  finally{if(!signal.aborted)setLoading(false);}
 };
 return <details onToggle={event=>{if(event.currentTarget.open)void read();}}><summary>{record.intent.evidence.length} {t('source')} {record.intent.evidence.length===1? t('message') : t('messages')}</summary>
  {loading&&<Status>{t('Reading source…')}</Status>}{error&&<><Status error>{t(error)}</Status><Button onClick={()=>void read()}>{t('Read again')}</Button></>}
  {rows?.map(row=><blockquote key={row.entryId}><small>{row.label}</small><p>{row.text}</p></blockquote>)}
 </details>;
}
function App(){
  useLocale();
 const domain=useRef<DomainClient|null>(null),chat=useRef<DomainClient|null>(null),pages=useRef(1),active=useRef(true),reading=useRef<Promise<boolean>|null>(null),actionInFlight=useRef(false),uncertainRef=useRef(false);
 const [policy,setPolicy]=useState<Policy|null>(null),[items,setItems]=useState<Record[]>([]),[next,setNext]=useState<string|null>(null),[loaded,setLoaded]=useState(false),[processing,setProcessing]=useState(false),[lastError,setLastError]=useState<string|null>(null),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[readError,setReadError]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[retire,setRetire]=useState<Record|null>(null);
 const refresh=():Promise<boolean>=>{
   if(reading.current)return reading.current;
   if(!domain.current)return Promise.resolve(false);
   const d=domain.current;
   const request=(async()=>{
     try{
       const desc=await d.request<{policy:Policy|null;processing:boolean;lastError:string|null}>('describe'),rows:Record[]=[];
       let cursor:string|null=null;
       for(let i=0;i<pages.current;i++){
         const page:Page=await d.request<Page>('list',{after:cursor});rows.push(...page.items);cursor=page.next;if(!cursor)break;
       }
       if(active.current){setPolicy(desc.policy);setProcessing(desc.processing);setLastError(desc.lastError);setItems(rows);setNext(cursor);setLoaded(true);setReadError('');}
       return true;
     }catch(e){if(active.current)setReadError(discoveryError(e));return false;}
     finally{reading.current=null;}
   })();
   reading.current=request;return request;
 };
 const readSavedState=async()=>{
   if(reading.current)await reading.current;
   if(await refresh()){setError('');uncertainRef.current=false;setUncertain(false);}
 };
 useEffect(()=>{active.current=true;let cleanup:(()=>void)|undefined;void connectPanel().then(client=>{if(!active.current){client.dispose();return;}cleanup=()=>client.dispose();domain.current=new DomainClient(client,'rintawa/discovery/v1');chat.current=new DomainClient(client,'rintawa/chat/v1');void refresh();}).catch(e=>setReadError(discoveryError(e)));const timer=setInterval(()=>void refresh(),2000);return()=>{active.current=false;clearInterval(timer);cleanup?.();};},[]);
 const mutate=async(method:string,args:{[key:string]:unknown})=>{
   if(!domain.current||actionInFlight.current||uncertainRef.current)return;
   actionInFlight.current=true;setBusy(true);setError('');setNotice('');
   try{
     const d=domain.current,operation=await d.begin(method,args);
     const result=await d.wait(operation,AbortSignal.timeout(60_000));
     if(result.status==='committed')setNotice('Saved.');
     else if(result.status==='unknown'){uncertainRef.current=true;setUncertain(true);setError('Result not confirmed. Check the saved state before retrying.');}
     else setError(discoveryError(result.reason));
   }catch(e){
     const known=(e instanceof DomainError||e instanceof BridgeError)&&e.outcome==='not-started';
     uncertainRef.current=!known;setUncertain(!known);setError(discoveryError(e)+(known?'':' Check the saved state before retrying.'));
   }finally{
     if(active.current){if(reading.current)await reading.current;await refresh();setBusy(false);}
     actionInFlight.current=false;
   }
 };
 const locked=busy||uncertain;
 return <main className="discovery"><header><h1>{t('World discovery')}</h1><span className="muted">{t('From the story')}</span></header>
 <section className="discovery-settings"><label><div><strong>{t('Discover story entities automatically')}</strong><small>{t('After a few committed messages, AI can register newly introduced fictional entities, such as characters and locations, depending on installed extensions. Existing records are not overwritten. This uses occasional additional AI requests.')}</small></div><input type="checkbox" aria-label={t('Automatic discovery')} checked={policy?.enabled??false} disabled={!policy||locked} onChange={e=>void mutate('begin-set-enabled',{enabled:e.target.checked,expectedRevision:policy?.revision})}/></label></section>
 {processing&&<Status>{t('Checking recent story messages…')}</Status>}{lastError&&<Status error>{t('Last discovery check: {error}', {error:discoveryError(lastError)})}</Status>}{(error||readError)&&<div><Status error>{t(error||readError)}</Status><Button disabled={busy} onClick={()=>void readSavedState()}>{t('Read saved state')}</Button></div>}{notice&&<Status>{t(notice)}</Status>}
 {!loaded?<Status>{t('Loading discoveries…')}</Status>:items.length===0?<section className="discovery-empty"><h2>{t('No discoveries yet')}</h2><p>{t('New named story entities will appear here as the story progresses.')}</p></section>:<div className="discovery-list">{items.map(item=><article key={item.intent.itemId} className="discovery-card"><header><div><small>{item.intent.label} {t('· Discovered as')}</small><h2>{item.intent.name}</h2></div><span className={'discovery-state '+item.disposition}>{item.disposition==='provisional'?t('Provisional'):item.disposition==='kept'? t('Kept') : t('Retired')}</span></header><p>{item.intent.description||t('No additional description.')}</p><SourceMessages record={item} chat={chat.current}/><small>{t('Edit details in {editor}.', {editor:item.intent.editorLabel})}</small>{item.disposition!=='retired'&&<footer>{item.disposition==='provisional'&&<Button disabled={locked} onClick={()=>void mutate('begin-keep',{itemId:item.intent.itemId,expectedRevision:item.revision})}>{t('Keep')}</Button>}<Button disabled={locked} onClick={()=>setRetire(item)}>{item.intent.attachToScene?t('Remove from scene'):t('Retire')}</Button></footer>}</article>)}</div>}
 {next&&<Button disabled={busy} onClick={()=>{pages.current++;void refresh();}}>{t('Load more')}</Button>}
 <Dialog open={retire!==null} title={retire?.intent.attachToScene?t('Remove from scene?'):t('Retire discovery?')} onClose={()=>setRetire(null)}><p>{retire?.intent.attachToScene?t('The record stays saved, including its history. Only its membership in the original scene is removed.'):t('The record stays saved. Its discovery is marked retired.')}</p><Button onClick={()=>{const item=retire;setRetire(null);if(item)void mutate('begin-retire',{itemId:item.intent.itemId,expectedRevision:item.revision});}}>{t('Remove')}</Button></Dialog>
 </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
