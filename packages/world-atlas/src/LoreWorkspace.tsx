import {createPortal} from 'react-dom';
import {planEdits,type Summary,type Edit} from './lore-edits';
import { t } from './i18n.ts';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { BridgeError, type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from '@rintawa/domain';
import { readTextAsset, Notice, Dialog, Button, Status, Icon } from '@rintawa/ui';
import { LoreActions, LoreEditor, loreError, loreLimits as limits, loreNumericFields as numericFields, newLore, useLoreList, type LoreRecord } from '@rintawa/ui/lorebook';
import { TranslationDialog, useTranslationAccess, type TextSelection, type TranslationSession } from '@rintawa/ui/translation';

type Item = LoreRecord & {revision:string};
type Draft = {original:Item; row:Item; initialText:string; text:string};
type Page = {items:Summary[]; next:string|null};
type Selection = {entries:Pick<Item,'id'|'name'|'content'|'position'>[]; truncated:boolean; omitted:number};
const bytes=(value:string)=>new TextEncoder().encode(value);
function readText(client: Client, reference: AssetRef | null, signal: AbortSignal): Promise<string> {
  return reference ? readTextAsset(client, reference, { mediaTypes: ['text/plain'], maximumBytes: 65536, signal }) : Promise.resolve('');
}
async function storeText(client:Client,domain:DomainClient,text:string):Promise<AssetRef|null>{
  if(!text)return null;
  const raw=bytes(text);if(raw.length>65536)throw new Error('Lore text exceeds 64 KiB.');
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
  const digest='sha256:'+Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
  const resource=await client.upload(new Blob([raw],{type:'text/plain'}),'lore.txt');
  try{
    const op=await domain.begin('begin-store-asset',{resource});
    const result=await domain.wait(op);
    if(result.status==='failed')throw new Error(result.reason);
    if(result.status==='unknown')throw new Error('Asset result unknown; check this exact asset before retrying.');
    return {digest,size:String(raw.length),mediaType:'text/plain'};
  }finally{void domain.request('discard-resource',{resource}).catch(()=>{});}
}

type Props={tools:HTMLElement;client:Client; pending:RefObject<Promise<void>|null>; onBusy:(busy:boolean)=>void};
export function LoreWorkspace({tools,client,pending,onBusy}:Props) {
  const [domain]=useState(()=>new DomainClient(client,'rintawa/world-atlas/v1'));
  const [reads]=useState(()=>new AbortController());
  const [canRemove,setCanRemove]=useState(false);
  const [selected,setSelected]=useState(new Set<string>());
  const [mustReload,setMustReload]=useState(false);
  const [progress,setProgress]=useState('');
  const [items,setItems]=useState<Summary[]>([]);
  const [draft,setDraft]=useState<Draft|null>(null);
  const [detail,setDetail]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [uncertain,setUncertain]=useState<string|null>(null);
  const [discard,setDiscard]=useState<(()=>void)|null>(null);
  const [translation,setTranslation]=useState<TextSelection|null>(null);
  const canTranslate=useTranslationAccess(client);
  const session=useRef<TranslationSession|null>(null);
  const [previewOpen,setPreviewOpen]=useState(false);
  const [previewText,setPreviewText]=useState('');
  const [preview,setPreview]=useState<(Selection&{bodies:string[]})|null>(null);
  const row=draft?.row;
  const index=items.findIndex(item=>item.id===row?.id);
  const browser=useLoreList(items,0,index);
  const dirty=draft&&(draft.initialText!==draft.text||
    draft.original!==draft.row&&JSON.stringify(draft.original)!==JSON.stringify(draft.row));
  const blocked=busy||!!uncertain||mustReload;
  const chosen=items.filter(item=>selected.has(item.id));
  const hiddenCount=chosen.length-browser.matches.filter(i=>selected.has(items[i].id)).length;
  const summary=({content,...item}:Item):Summary=>({...item,hasContent:!!content});

  function run(action:()=>Promise<void>) {
    if(pending.current||reads.signal.aborted)return;
    setBusy(true);onBusy(true);setError('');setNotice('');
    const task=action().catch(e=>{
      if(!reads.signal.aborted)setError(e instanceof Error?e.message:String(e));
    }).finally(()=>{
      pending.current=null;
      if(!reads.signal.aborted){setBusy(false);onBusy(false);}
    });
    pending.current=task;
  }
  function navigate(action:()=>void) {
    if(dirty)setDiscard(()=>action);
    else action();
  }
  function edit(item:Item,text:string) {
    session.current=null;
    setDraft({original:item,row:item,initialText:text,text});
  }
  async function open(itemId:string) {
    const item=await domain.request<Item>('get-lore',{itemId},reads.signal);
    const text=await readText(client,item.content,reads.signal);
    reads.signal.throwIfAborted();
    edit(item,text);
    setItems(rows=>rows.some(r=>r.id===itemId)?rows.map(r=>r.id===itemId?summary(item):r):[summary(item),...rows]);
  }
  async function reload() {
    const rows:Summary[]=[];
    let after:string|null=null;
    do {
      const page:Page=await domain.request('list-lore',after?{after}:{},reads.signal);
      rows.push(...page.items);
      if(rows.length>1024||page.next&&(!page.items.length||page.next===after))throw Error('invalid-stored-data');
      after=page.next;
    } while(after);
    setItems(rows);
    setSelected(new Set());
    setPreview(null);
    const next=rows.find(item=>item.id===row?.id)??rows[0];
    if(next)await open(next.id);
    else setDraft(null);
    setMustReload(false);
  }
  useEffect(()=>{
    void domain.request<{canRemoveLore:boolean}>('describe',{},reads.signal)
      .then(info=>setCanRemove(info.canRemoveLore)).catch(()=>setCanRemove(false));
    run(reload);
    return ()=>reads.abort();
  },[]);

  function select(i:number) {
    const item=items[i];
    if(item.id===row?.id){setDetail(true);return;}
    navigate(()=>run(async()=>{await open(item.id);setDetail(true);}));
  }
  function create() {
    navigate(()=>{
      edit({...newLore(''),revision:'1'},'');
      setDetail(true);
      setError('');setNotice('');
    });
  }
  function cancel() {
    if(draft?.row.id)edit(draft.original,draft.initialText);
    else {setDraft(null);setDetail(false);}
  }
  function patch(change:Partial<Item>) {
    setDraft(current=>current&&{...current,row:{...current.row,...change}});
  }
  async function commit(method:string,args:Record<string,unknown>,onUnknown:()=>void) {
    let admitted=false;
    let result;
    try {
      const op=await domain.begin(method,args);
      admitted=true;
      result=await domain.wait(op);
    } catch(e) {
      const rejected=(e instanceof DomainError||e instanceof BridgeError)&&e.outcome==='not-started';
      if(admitted||!rejected)onUnknown();
      throw e;
    }
    if(result.status==='failed')throw Error(result.reason);
    if(result.status==='unknown'){onUnknown();return false;}
    return !reads.signal.aborted;
  }
  async function save() {
    if(!draft)return;
    const {row,text,initialText}=draft;
    const {id,...fields}=row;
    const content=text===initialText?row.content:await storeText(client,domain,text);
    const record={...fields,content,revision:id?String(BigInt(row.revision)+1n):'1'};
    const itemId=id||(await domain.allocate(1))[0];
    const savedOk=await commit(id?'begin-update-lore':'begin-create-lore',{
      itemId,record,...(id?{expectedRevision:row.revision}:{}),
    },()=>setUncertain(itemId));
    if(!savedOk)return;
    const saved={...record,id:itemId};
    edit(saved,text);
    setItems(rows=>id?rows.map(item=>item.id===id?summary(saved):item):[summary(saved),...rows]);
    if(!id){browser.setQuery('');browser.setGroup('All entries');browser.setPage(0);}
    setPreview(null);
  }
  function apply(targets:Summary[],action:Edit) {
    if(dirty&&targets.some(item=>item.id===row?.id)){
      setError('Save or cancel your changes to this note first.');
      return;
    }
    run(async()=>{
      const batches=planEdits(targets,action);
      const total=batches.reduce((sum,batch)=>sum+batch.length,0);
      let done=0;
      try {
        for(const batch of batches) {
          reads.signal.throwIfAborted();
          if(batches.length>1)setProgress(done+' / '+total);
          const savedOk=await commit(action==='delete'?'begin-remove-lore':'begin-edit-lore',
            {entries:batch.map(change=>change.entry)},()=>setMustReload(true));
          if(!savedOk){
            if(done)setNotice(t('Applied to {done} of {total}.',{done,total}));
            return;
          }
          done+=batch.length;
          const changes=new Map(batch.map(({entry,next})=>[entry.itemId,next]));
          setItems(rows=>rows.flatMap(item=>changes.has(item.id)?changes.get(item.id)??[]:item));
          setDraft(current=>{
            if(!current||!changes.has(current.row.id))return current;
            const next=changes.get(current.row.id);
            if(!next)return null;
            const {hasContent,...fields}=next;
            const updated={...current.row,...fields};
            return {...current,row:updated,original:updated};
          });
          if(action==='delete')setSelected(ids=>new Set([...ids].filter(id=>!changes.has(id))));
          setPreview(null);
        }
        if(action==='delete'&&targets.some(item=>item.id===row?.id)){
          const remaining=items.filter(item=>!selected.has(item.id));
          const adjacent=remaining[Math.min(index,remaining.length-1)];
          if(adjacent)await open(adjacent.id);
        }
      } catch(e) {
        if(done)setNotice(t('Applied to {done} of {total}.',{done,total}));
        throw e;
      } finally {setProgress('');}
    });
  }
  async function previewSaved() {
    const selection=await domain.request<Selection>('select-lore',{text:previewText},reads.signal);
    const bodies=await Promise.all(selection.entries.map(e=>readText(client,e.content,reads.signal)));
    if(!reads.signal.aborted)setPreview({...selection,bodies});
  }
  const textError=draft&&loreError(draft.row,draft.text);
  const invalid=row&&numericFields.some(key=>{
    const [,min,max]=limits[key];
    return !Number.isInteger(row[key])||row[key]<min||row[key]>max;
  });
  const name=row?.name.trim()||(row?.id?t('Lore {count}',{count:index+1}):t('New note'));
  return <div className="atlas-lore">
    {createPortal(<>
      {progress&&<span role="status">{progress}</span>}
      {!!chosen.length&&!mustReload?<LoreActions rows={chosen} hiddenCount={hiddenCount} disabled={blocked} canRemove={canRemove}
        clear={()=>setSelected(new Set())} apply={action=>apply(chosen,action)}/>:
        <div className="actions">
          <span className="atlas-count">{t('{active} of {total} enabled',{active:items.filter(item=>item.enabled).length,total:items.length})}</span>
          <button className="icon-button" aria-label={t('Reload')} title={t('Reload')} disabled={busy||!!uncertain}
            onClick={()=>navigate(()=>run(reload))}><Icon name="refresh" size={17}/></button>
          <Button disabled={blocked} onClick={()=>setPreviewOpen(true)}><Icon name="search" size={16}/>{t('Preview')}</Button>
          <Button className="primary" disabled={blocked||items.length>=1024} onClick={create}>
            <Icon name="plus" size={16}/>{t('New note')}
          </Button>
        </div>}
    </>,tools)}
    {mustReload&&<Status error>{t('The result is not confirmed. Reload the lorebook.')}</Status>}
    {error&&!previewOpen&&<Notice level="error" message={t(error)}/>}
    {notice&&<Notice message={t(notice)}/>}
    {uncertain&&<section className="atlas-warning">
      <p>{t('Save result for {id} is unknown.',{id:uncertain})}</p>
      <Button disabled={busy} onClick={()=>run(async()=>{
        await open(uncertain);
        setUncertain(null);
        setPreview(null);
        setNotice('Saved record reread.');
      })}>{t('Reread record')}</Button>
    </section>}
    {!items.length&&!draft?<div className="atlas-empty">
      {busy?<Status>{t('Working…')}</Status>:!error&&<><Icon name="book" size={32}/><h3>{t('No lore notes yet')}</h3></>}
    </div>:<LoreEditor browser={browser} index={index} detail={detail} select={select} disabled={blocked} busy={busy}
      selection={{ids:selected,change:setSelected}} cycle={(i,mode)=>apply([items[i]],{mode})}
      editor={row&&draft ? {
        row, title:name, newEntry:!row.id, canEnable:!!draft.text, patch,
        back:()=>row.id?setDetail(false):navigate(cancel),
        text:{value:draft.text,replace:text=>setDraft(current=>current&&{...current,text}),
          translate:canTranslate?setTranslation:undefined},
        error:textError,
        footer:<footer className="actions">
          <small className="atlas-byte-count">{bytes(draft.text).length} {t('/ 65536 UTF-8 bytes')}</small>
          {(dirty||!row.id)&&<Button disabled={blocked} onClick={cancel}>{t('Cancel')}</Button>}
          <Button className="primary" disabled={blocked||!!textError||invalid||!dirty} onClick={()=>run(save)}>
            <Icon name="check" size={16}/>{t('Save')}
          </Button>
        </footer>,
      }:undefined}/>}
    {translation&&<TranslationDialog client={client} session={session} text={translation} close={()=>setTranslation(null)}/>}
    {discard&&<Dialog open title={t('Discard unsaved changes?')} onClose={()=>setDiscard(null)}>
      <div className="actions atlas-confirm">
        <Button onClick={()=>setDiscard(null)}>{t('Cancel')}</Button>
        <Button className="primary" onClick={()=>{setDiscard(null);discard();}}>{t('Discard')}</Button>
      </div>
    </Dialog>}
    {previewOpen&&<Dialog open title={t('Preview relevant saved notes')} onClose={()=>{setPreviewOpen(false);setError('');}}>
      <div className="lore-preview editor">
        <p>{t('Preview reads saved lore and does not call AI.')}</p>
        <label>{t('Example context')}<textarea value={previewText} disabled={busy}
          onChange={e=>{setPreviewText(e.target.value);setPreview(null);}}/></label>
        <Button disabled={blocked||bytes(previewText).length>16384} onClick={()=>run(previewSaved)}>{t('Preview selection')}</Button>
        {error&&<Status error>{t(error)}</Status>}
        {preview&&<section>
          {!preview.entries.length&&<p>{t('No matching notes.')}</p>}
          {preview.entries.map((entry,i)=><article key={entry.id}>
            <h3>{entry.name||t('Untitled')}</h3><p className="lore-body">{preview.bodies[i]}</p>
            <small>{t(entry.position==='before-character'?'Before character':'After character')}</small>
          </article>)}
          {preview.truncated&&<small>{t('{count} entries omitted by the declared budget.',{count:preview.omitted})}</small>}
        </section>}
      </div>
    </Dialog>}
  </div>;
}
