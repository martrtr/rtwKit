import { t, useLocale } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError, type Operation } from '@rintawa/domain';
import { AssetImage, FileInput, uploadAsset, PromptAction, generateDraft, NotificationProvider, Notice, Button, Status, Icon } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { LoreWorkspace } from './LoreWorkspace';
import { AtlasCard } from './AtlasCard';

type RecordData = { revision: string; name: string; description: string; archived: boolean; background?: AssetRef };
type Summary = Omit<RecordData, 'description'> & { id: string };
type Item = Summary & { description: string };
type Page = { items: Summary[]; next: string | null };
type Editor = { item?: Item; record: RecordData };
const empty = (): RecordData => ({ revision: '1', name: '', description: '', archived: false });
const message = (e: unknown) => e instanceof Error ? e.message : 'Request unavailable';

function App() {
  useLocale();
  const client = useRef<Client | null>(null);
  const domain = useRef<DomainClient | null>(null);
  const alive = useRef(true); const active = useRef<Operation | null>(null);
  const controller = useRef<AbortController | null>(null);
  const loreTools=useRef<HTMLDivElement>(null);
  const lorePending=useRef<Promise<void>|null>(null);
  const [view,setView]=useState<'places'|'lore'>('places');
  const [loreOpened,setLoreOpened]=useState(false);
  const [loreBusy,setLoreBusy]=useState(false);
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false);
  const [locations, setLocations] = useState<Summary[]>([]), [more, setMore] = useState<string | null>(null);
  const [archived, setArchived] = useState(false), [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState(''), [error, setError] = useState('');
  const [unknown, setUnknown] = useState<string | null>(null);
  // Load a bounded page window. Additional pages are an explicit user action.
  const windowSize = useRef(8);
  async function refresh() {
    const d = domain.current!;
    const items: Summary[] = []; let next: string | null = null;
    for (let page=0; page<windowSize.current; page++) {
      const result: Page = await d.request<Page>('list-locations', next ? {after:next} : {});
      if (!alive.current) return;
      items.push(...result.items); next=result.next;
      if (!next) break;
    }
    if (!alive.current) return;
    setLocations(items);setMore(next);
  }
  function show(item: Item) {
    setEditor({item,record:{background:item.background,name:item.name,description:item.description,archived:item.archived,revision:item.revision}});
  }
  useEffect(()=>{
    alive.current=true;
    void connectPanel().then(async c=>{
      if (!alive.current) {c.dispose();return;}
      client.current=c; domain.current=new DomainClient(c,'rintawa/world-atlas/v1');
      await refresh();
      if (alive.current) setReady(true);
    }).catch(e=>{if(alive.current)setError(message(e));});
    return ()=>{
      alive.current=false;controller.current?.abort();
      const d=domain.current,c=client.current, op=active.current;
      if (op) void d?.release(op).catch(()=>{}).finally(()=>c?.dispose());
      else if (!controller.current) {
        if(lorePending.current)void lorePending.current.finally(()=>c?.dispose());
        else c?.dispose();
      }
    };
  },[]);
  async function read(action:()=>Promise<void>) {
    setBusy(true);setError('');
    try{await action();}catch(e){if(alive.current)setError(message(e));}
    finally{if(alive.current)setBusy(false);}
  }
  async function open(id:string) {
    await read(async()=>{const item=await domain.current!.request<Item>('get-location',{itemId:id});if(alive.current)show(item);});
  }
  function create() {
    setEditor({record:empty()});setError('');setNotice('');
  }
  async function submit() {
    const draft=editor,d=domain.current; if(!draft||!d||busy||unknown)return;
    const {item,record}=draft;
    setBusy(true);setError('');setNotice('');
    const abort=new AbortController();controller.current=abort;
    let id=item?.id;
    let beginSent=false;let terminal=false;
    try {
      if(!item){[id]=await d.allocate(1);}
      if(!alive.current)return;
      const method=item?'begin-update-location':'begin-create-location';
      const args:Record<string,unknown>={itemId:id,record:{...record,revision:item?(BigInt(item.revision)+1n).toString():'1'}};
      if(item)args.expectedRevision=item.revision;
      beginSent=true;
      const operation=await d.begin(method,args);
      if(!alive.current){await d.release(operation).catch(()=>{});return;}
      active.current=operation;
      const outcome=await d.observe(operation,abort.signal);
      active.current=null;
      void d.release(operation).catch(()=>{});
      if(!alive.current)return;
      if(outcome.status==='unknown'){setUnknown(id!);setNotice('Outcome unknown. Reread the known ID before another edit.');return;}
      terminal=true;
      if(outcome.status==='failed'){setError(outcome.reason);return;}
      setNotice('Saved.');
      const saved=await d.request<Item>('get-location',{itemId:id});
      if(alive.current)show(saved);
      await refresh();
      if(alive.current)setEditor(null);
    }catch(e){
      if(alive.current){
        const notStarted=(e instanceof DomainError||e instanceof BridgeError)&&e.outcome==='not-started';
        if(id&&beginSent&&!terminal&&(active.current||!notStarted)){setUnknown(id);setNotice('Outcome unknown. Reread the known ID before another edit.');}
        setError(message(e));
      }
    }finally{
      controller.current=null;
      if(!alive.current)client.current?.dispose();
      else setBusy(false);
    }
  }
  const blocked=!ready||busy||!!unknown;
  const visible=locations.filter(i=>archived||!i.archived||editor?.item?.id===i.id);
  // Exact reread of a known record can fall outside the current page window.
  if(editor?.item&&!visible.some(i=>i.id===editor.item!.id))visible.push(editor.item);
  const form=editor&&<section className="editor" aria-label={t('Location editor')}>
    {!editor.item && <div className="rtw-prompt-row"><h2>{t('New location')}</h2>
      <PromptAction label={t('Generate location')} disabled={blocked} onBusyChange={setBusy} onError={setError}
        run={async (prompt,signal)=>{
          const place = await generateDraft(client.current!,signal,prompt,
            'Invent a named roleplay location. Describe its layout, atmosphere and a distinctive detail that invites exploration.',
            {name:512,description:8192});
          setEditor({...editor,record:{...editor.record,...place}});
        }}/>
    </div>}
    <label>{t('Name')}<input value={editor.record.name} disabled={blocked} onChange={e=>setEditor({...editor,record:{...editor.record,name:e.target.value}})}/></label>
    <label>{t('Description')}<textarea value={editor.record.description} disabled={blocked} placeholder={t('Describe this location…')} onChange={e=>setEditor({...editor,record:{...editor.record,description:e.target.value}})}/></label>
    <div className="place-art">
      {editor.record.background && <AssetImage client={client.current!} reference={editor.record.background} alt={t('Location background')}/>}
      <label>{t('Location background')}
        <FileInput accept="image/png,image/jpeg,image/webp" disabled={blocked} onChange={event=>{
          const file=event.target.files?.[0];
          event.target.value='';
          if(!file)return;
          void read(async()=>{
            if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>64*1024*1024)throw Error(t('Choose a PNG, JPEG or WebP up to 64 MiB.'));
            const bitmap=await createImageBitmap(file);
            const pixels=bitmap.width*bitmap.height;
            bitmap.close();
            if(pixels>64*1024*1024)throw Error(t('Image dimensions exceed the preview limit.'));
            const background=await uploadAsset(client.current!,file);
            if(alive.current)setEditor({...editor,record:{...editor.record,background}});
          });
        }}/>
      </label>
      {editor.record.background&&<Button disabled={blocked} onClick={()=>setEditor({...editor,record:{...editor.record,background:undefined}})}>{t('Remove background')}</Button>}
    </div>
    <label className="atlas-check"><input className="manage-switch" type="checkbox" checked={editor.record.archived} disabled={blocked} onChange={e=>setEditor({...editor,record:{...editor.record,archived:e.target.checked}})}/> {t('Archived')}</label>
    <div className="actions"><Button className="primary" disabled={blocked||!editor.record.name.trim()} onClick={()=>void submit()}>{t('Save')}</Button><Button disabled={blocked} onClick={()=>setEditor(null)}>{t('Close')}</Button></div>
  </section>;
  return <main className="world-atlas" aria-label={t('World Atlas')}>
    <header className="atlas-header">
      <nav className="atlas-tabs" role="tablist" aria-label={t('Atlas section')}>
        <button id="atlas-locations-tab" type="button" role="tab" aria-controls="atlas-locations" aria-selected={view==='places'} disabled={busy||loreBusy} onClick={()=>setView('places')}><Icon name="pin" size={16}/>{t('Locations')}</button>
        <button id="atlas-lore-tab" type="button" role="tab" aria-controls="atlas-lore" aria-selected={view==='lore'} disabled={busy||loreBusy||!ready} onClick={()=>{setLoreOpened(true);setView('lore');}}><Icon name="book" size={16}/>{t('Lorebook')}</button>
      </nav>
      <div className="atlas-lore-tools" ref={loreTools} hidden={view!=='lore'}/>
    </header>
    <div className="atlas-content">
      {loreOpened&&loreTools.current&&client.current&&<div id="atlas-lore" role="tabpanel" aria-labelledby="atlas-lore-tab" hidden={view!=='lore'}><LoreWorkspace tools={loreTools.current} client={client.current} pending={lorePending} onBusy={setLoreBusy}/></div>}
      <div id="atlas-locations" role="tabpanel" aria-labelledby="atlas-locations-tab" hidden={view!=='places'}>
        <div className="atlas-toolbar"><div><h2>{t('Locations')} <span className="atlas-count">{visible.length}{more?'+':''}</span></h2><p>{t('Places and descriptions in this world.')}</p></div><div className="actions">
          <label className="atlas-check"><input className="manage-switch" type="checkbox" checked={archived} onChange={e=>setArchived(e.target.checked)}/> {t('Show archived')}</label>
          <button className="icon-button" title={t('Refresh')} aria-label={t('Refresh')} disabled={busy||!domain.current} onClick={()=>void read(async()=>{await refresh();if(alive.current)setReady(true);})}><Icon name="refresh" size={18}/></button>
          <Button className="primary" disabled={blocked} onClick={create}><Icon name="plus" size={16}/>{t('New location')}</Button>
        </div></div>
        {!ready&&!error&&<Status>{t('Connecting…')}</Status>}{busy&&<Status>{t('Working…')}</Status>}{error&&<Notice level="error" message={t(error)} />}{notice && (unknown ? <Status>{t(notice)}</Status> : <Notice message={t(notice)} />)}
        {unknown&&<section className="atlas-warning" aria-label={t('Unknown outcome')}><p>{t('Known item: {id}', {id:unknown})}</p><div className="actions"><Button disabled={busy} onClick={()=>void read(async()=>{
          const result=await domain.current!.request<Item>('get-location',{itemId:unknown});
          if(alive.current){show(result);if(active.current)void domain.current!.release(active.current).catch(()=>{});active.current=null;setUnknown(null);setNotice('Canonical record reread. Verify its fields before editing.');}
          await refresh();
        })}>{t('Reread item')}</Button><Button disabled={busy} onClick={()=>{if(active.current)void domain.current?.release(active.current).catch(()=>{});active.current=null;setUnknown(null);setEditor(null);setNotice('Absence does not prove rollback. Start another edit only by explicit decision.');}}>{t('Allow another edit')}</Button></div></section>}
        {editor&&!editor.item&&<div className="atlas-new-card">{form}</div>}
        {!visible.length&&!editor&&ready&&<div className="atlas-empty"><Icon name="pin" size={32}/><h3>{locations.length? t('No active locations') : t('No locations yet')}</h3><p>{locations.length? t('Show archived locations to see them here.') : t('Create a location to start building the geography of your world.')}</p></div>}
        <div className="atlas-grid" aria-label={t('Locations')}>
          {visible.map(item=><AtlasCard key={item.id} icon={item.background?<AssetImage client={client.current!} reference={item.background} viewable={false} alt=""/>:undefined} title={item.name} subtitle={item.archived? t('Archived location') : t('Location')} expanded={editor?.item?.id===item.id} disabled={blocked} onToggle={()=>editor?.item?.id===item.id?setEditor(null):void open(item.id)}>{form}</AtlasCard>)}
        </div>
        {more&&<Button disabled={busy||!!unknown} onClick={()=>void read(async()=>{windowSize.current+=8;await refresh();})}>{t('More locations')}</Button>}
      </div>
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
