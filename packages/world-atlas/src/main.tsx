import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError, type Operation } from '@rintawa/domain';
import { Button, Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { LoreWorkspace } from './LoreWorkspace';

type RecordData = { revision: string; name: string; description: string; archived: boolean };
type Summary = Omit<RecordData, 'description'> & { id: string };
type Item = Summary & { description: string };
type Page = { items: Summary[]; next: string | null };
type Editor = { item?: Item; record: RecordData };
const empty = (): RecordData => ({ revision: '1', name: '', description: '', archived: false });
const message = (e: unknown) => e instanceof Error ? e.message : 'Request unavailable';

function App() {
  const client = useRef<Client | null>(null);
  const domain = useRef<DomainClient | null>(null);
  const alive = useRef(true); const active = useRef<Operation | null>(null);
  const controller = useRef<AbortController | null>(null);
  const lorePending=useRef<Promise<void>|null>(null);
  const [view,setView]=useState<'places'|'lore'>('places');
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
    setEditor({item,record:{name:item.name,description:item.description,archived:item.archived,revision:item.revision}});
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
      const outcome=await d.wait(operation,abort.signal);
      active.current=null;
      if(!alive.current)return;
      if(outcome.status==='unknown'){setUnknown(id!);setNotice('Outcome unknown. Reread the known ID before another edit.');return;}
      terminal=true;
      if(outcome.status==='failed'){setError(outcome.reason);return;}
      setNotice('Saved.');
      const saved=await d.request<Item>('get-location',{itemId:id});
      if(alive.current)show(saved);
      await refresh();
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
  return <main className="world-atlas">
    <div className="actions" role="group" aria-label="Atlas section"><Button aria-pressed={view==='places'} disabled={busy||loreBusy} onClick={()=>setView('places')}>Locations</Button><Button aria-pressed={view==='lore'} disabled={busy||loreBusy||!ready} onClick={()=>setView('lore')}>Lorebook</Button></div>
    {ready&&client.current&&<div hidden={view!=='lore'}><h1>World Atlas · Lorebook</h1><LoreWorkspace client={client.current} pending={lorePending} onBusy={setLoreBusy}/></div>}
    <div hidden={view!=='places'}>
    <header><h1>World Atlas · Locations</h1><label><input type="checkbox" checked={archived} onChange={e=>setArchived(e.target.checked)}/> Show archived</label><Button disabled={busy||!domain.current} onClick={()=>void read(async()=>{await refresh();if(alive.current)setReady(true);})}>Refresh</Button></header>
    {!ready&&!error&&<Status>Connecting…</Status>}{busy&&<Status>Working…</Status>}{error&&<Status error>{error}</Status>}{notice&&<Status>{notice}</Status>}
    {unknown&&<section aria-label="Unknown outcome"><p>Known item: {unknown}</p><Button disabled={busy} onClick={()=>void read(async()=>{
      const result=await domain.current!.request<Item>('get-location',{itemId:unknown});
      if(alive.current){show(result);if(active.current)void domain.current!.release(active.current).catch(()=>{});active.current=null;setUnknown(null);setNotice('Canonical record reread. Verify its fields before editing.');}
      await refresh();
    })}>Reread item</Button><Button disabled={busy} onClick={()=>{if(active.current)void domain.current?.release(active.current).catch(()=>{});active.current=null;setUnknown(null);setEditor(null);setNotice('Absence does not prove rollback. Start another edit only by explicit decision.');}}>Allow another edit</Button></section>}
    <div className="world-atlas-body">
      <nav aria-label="Locations"><section>
        <h2>Locations <Button disabled={blocked} onClick={create}>New location</Button></h2>
        {locations.filter(i=>archived||!i.archived).map(i=><button className={editor?.item?.id===i.id?'row selected':'row'} key={i.id} disabled={blocked} onClick={()=>void open(i.id)}><strong>{i.name}</strong><small>{i.archived?'Archived':'Active'}</small></button>)}
        {more&&<Button disabled={busy} onClick={()=>void read(async()=>{windowSize.current+=8;await refresh();})}>More locations</Button>}
      </section></nav>
      <section className="editor" aria-label="Location editor">
        {editor?<><h2>{editor.item?'Edit':'New'} location</h2>{editor.item&&<small>Revision {editor.item.revision} · {editor.item.id}</small>}
          <label>Name<input value={editor.record.name} disabled={blocked} onChange={e=>setEditor({...editor,record:{...editor.record,name:e.target.value}})}/></label>
          <label>Description<textarea value={editor.record.description} disabled={blocked} onChange={e=>setEditor({...editor,record:{...editor.record,description:e.target.value}})}/></label>
          <label><input type="checkbox" checked={editor.record.archived} disabled={blocked} onChange={e=>setEditor({...editor,record:{...editor.record,archived:e.target.checked}})}/> Archived</label>
          <div className="actions"><Button disabled={blocked||!editor.record.name.trim()} onClick={()=>void submit()}>Save</Button><Button disabled={blocked} onClick={()=>setEditor(null)}>Close</Button></div>
        </>:<p>Select a location or create one.</p>}
      </section>
    </div>
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
