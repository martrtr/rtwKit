import { t, useLocale } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type Client } from '@rintawa/bridge';
import { DomainClient, observeResource, readRoleplayRoles, type Observation, type RoleplayRoles } from '@rintawa/domain';
import { NotificationProvider, Notice, AssetImage, Button, SplitPane, Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { contributionLabel, isCustomCharacterRole, viewContributions, type ViewContribution } from '@rintawa/ui/contributions';
import { ProfileEditor, type Character } from './ProfileEditor';

import { readCharacterRoles } from './detail-roles';
type Page = { items: Character[]; next: string | null };
function DetailView({ client, item, characterId, select }: { client: Client; item: ViewContribution; characterId: string; select:(id:string,isLive:()=>boolean)=>Promise<void> }) {
  const selection=useRef(select); selection.current=select;
  const slot = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let binding: { close: () => Promise<void> } | undefined;
    void client.mountView(item.view, slot.current!, { characterId }, () => {
      if (!disposed) setError('Extension view closed.');
    }, message=>{
      const id=message.characterId;
      if(disposed||message.action!=='select-character'||typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))return;
      void selection.current(id,()=>!disposed).catch(e=>{if(!disposed)setError(String(e));});
    }).then(value => {
      if (disposed) void value.close().catch(() => {});
      else binding = value;
    }).catch(e => { if (!disposed) setError(String(e)); });
    return () => { disposed = true; void binding?.close().catch(() => {}); };
  }, [client, item.view.id, item.view.activation, characterId]);
  return <div className="character-detail-view">{error && <Notice level="error" message={t(error)} />}<div ref={slot} className="character-detail-slot" /></div>;
}
function App() {
  useLocale();
  const [client, setClient] = useState<Client | null>(null);
  const [items, setItems] = useState<Character[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [editorReset, setEditorReset] = useState(0);
  const [tab, setTab] = useState('profile');
  const [views, setViews] = useState<ViewContribution[]>([]);
  const [viewError, setViewError] = useState('');
  const [busy, setBusy] = useState(false);
  const observer = useRef<Observation | null>(null);
  const pages = useRef(1);
  const [roles, setRoles] = useState<RoleplayRoles | null>();
  const [customRoles, setCustomRoles] = useState<{characterId: string; roles: Set<string>} | null>(null);
  useEffect(() => {
    if (!client) return;
    return observeResource({
      client,
      read: signal => readRoleplayRoles(client, signal),
      apply: setRoles,
      failed: () => {},
    }).close;
  }, [client]);
  useEffect(() => {
    let mounted = true; let connected: Client | null = null;
    void connectPanel().then(async bridge => {
      if (!mounted) { bridge.dispose(); return; }
      connected = bridge; setClient(bridge);
      const domain = new DomainClient(bridge, 'rintawa/character/v2');
      observer.current = observeResource<Page>({
        client: bridge, points: ['rintawa/character/changed/v2'],
        read: async signal => {
          const rows: Character[] = []; let next: string | null = null;
          for (let page = 0; page < pages.current; page++) {
            const result: Page = await domain.request<Page>('list', next ? { after: next } : {}, signal);
            rows.push(...result.items); next = result.next; if (!next) break;
          }
          return { items: rows, next };
        },
        apply: value => { setItems(value.items); setCursor(value.next); setError(''); },
        failed: e => setError(e instanceof Error ? e.message : String(e)),
      });
      await observer.current.refresh();
    }).catch(e => { if (mounted) setError(e instanceof Error ? e.message : String(e)); });
    return () => { mounted = false; observer.current?.close(); connected?.dispose(); };
  }, []);
  useEffect(() => {
    if (!client) return;
    const watch = observeResource({ client,
      read: signal => viewContributions(client, 'rintawa/character/detail-views/v1', 'label', signal),
      apply: result => { setViews(result.items); setViewError(result.rejected ? 'Some character views were rejected.' : ''); },
      failed: e => setViewError(String(e)),
    });
    return () => watch.close();
  }, [client]);
  const refresh = async () => {
    setBusy(true);
    try { await observer.current?.refresh(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const saved = (character: Character) => {
    setCreating(false); setSelectedId(character.id);
    setItems(rows=>rows.some(item=>item.id===character.id)?rows.map(item=>item.id===character.id?character:item):[...rows,character]);
    void refresh();
  };
  const deleted = (id: string) => {setSelectedId(null);setItems(rows=>rows.filter(item=>item.id!==id));void refresh();};
  const startCreate = () => {setSelectedId(null);setTab('profile');setCreating(true);};
  const selected = items.find(item => item.id === selectedId) ?? (!creating ? items[0] : undefined);
  const navigation=useRef(0);
  const selectFromDetail=async(id:string,isLive:()=>boolean)=>{
    const token=++navigation.current;
    if(!client||!isLive())return;
    if(!items.some(row=>row.id===id)){
      const domain=new DomainClient(client,'rintawa/character/v2');
      let after=cursor, count=pages.current;
      const extra:Character[]=[];
      while(after && isLive() && navigation.current===token){
        const page:Page=await domain.request('list',{after});
        if(page.next && page.next<=after)throw Error('Invalid character catalog cursor.');
        extra.push(...page.items);count++;after=page.next;
        if(page.items.some(row=>row.id===id))break;
      }
      if(!isLive()||navigation.current!==token)return;
      if(!extra.some(row=>row.id===id))throw Error('Character is no longer available.');
      pages.current=count;setCursor(after);setItems(rows=>[...new Map([...rows,...extra].map(row=>[row.id,row])).values()]);
    }
    setFilter('');setSelectedId(id);
  };
  const characterId = selected?.id;
  const hasCustomRoles = views.some(item => item.characterRoles?.some(isCustomCharacterRole));
  useEffect(() => {
    setCustomRoles(null);
    if (!client || !characterId || !hasCustomRoles) return;
    return observeResource({
      client,
      read: signal => readCharacterRoles(client, characterId, signal),
      apply: roles => setCustomRoles({characterId, roles}),
      failed: () => setCustomRoles(null),
    }).close;
  }, [client, characterId, hasCustomRoles]);
  const role = characterId === undefined || roles === undefined ? undefined
    : roles?.narratorId === characterId ? 'narrator'
    : roles?.playerId === characterId ? 'player' : 'npc';
  const visibleViews = views.filter(item => !item.characterRoles || item.characterRoles.some(candidate =>
    candidate === role || (customRoles?.characterId === characterId && customRoles?.roles.has(candidate))));
  const activeView = visibleViews.find(item => item.id === tab);
  const [open,setOpen]=useState(()=>window.innerWidth>520);
  const [ratio,setRatio]=useState(.23);
  return <SplitPane className="characters" sidebarId="character-catalog" label="Character list width" open={open} ratio={ratio} onResize={setRatio} onCollapse={()=>setOpen(false)} sidebar={
    <aside id="character-catalog" className="character-sidebar">
      <header className="character-header"><div className="character-heading"><h1>{t('Characters')}</h1><span className="character-count">{items.length}{cursor ? '+' : ''}</span></div><Button disabled={busy || editorBusy || !client || creating} onClick={startCreate} aria-label={t('Add Character')}>+</Button></header>
      <input className="character-search" aria-label={t('Search characters')} placeholder={t('Search characters…')} value={filter} onChange={e => setFilter(e.target.value)}/>
      <nav aria-label={t('Characters')} className="character-list">{client && items.filter(item => item.profile.name.toLowerCase().includes(filter.toLowerCase())).map(item =>
        <button key={item.id} type="button" className={'character-card-toggle' + (!creating && selected?.id === item.id ? ' selected' : '')} disabled={editorBusy} aria-current={!creating && selected?.id === item.id ? 'true' : undefined} onClick={() => {setCreating(false);setSelectedId(item.id);}}>
          <span className="character-avatar"><AssetImage client={client} reference={item.profile.portrait} alt="" viewable={false} className="character-portrait" fallback={item.profile.name.slice(0, 1).toUpperCase()} /></span><strong className="character-card-text">{item.profile.name}</strong>
          {roles?.playerId === item.id && <span className="character-role" data-role="player">Player</span>}
          {roles?.narratorId === item.id && <span className="character-role" data-role="narrator">Narrator</span>}
        </button>)}
        {cursor && <Button disabled={busy || editorBusy} onClick={() => { pages.current++; void refresh(); }}>{t('More characters')}</Button>}
      </nav>
    </aside>}>
    <div className="character-body">
      <button className="character-list-switch" aria-expanded={open} aria-controls="character-catalog" aria-label={open? t('Hide character list') : t('Show character list')} onClick={()=>setOpen(v=>!v)}>{open?'‹':'☰'}</button>
      {error && <Notice level="error" message={t(error)} />}
      {!client && !error && <Status>{t('Connecting…')}</Status>}
      {client && creating && <ProfileEditor client={client} selected={null} onBusyChange={setEditorBusy} onCancel={() => setCreating(false)} onSaved={saved} onDeleted={deleted} />}
      {client && !creating && !selected && <div className="character-empty"><h2>{t('No characters yet')}</h2><p>{t('Create a Character to use in a scene.')}</p><Button onClick={startCreate}>{t('Create Character')}</Button></div>}
      {client && !creating && selected && <>
        <header className="character-identity"><span className="character-avatar"><AssetImage client={client} reference={selected.profile.portrait} alt={selected.profile.name} className="character-portrait" fallback={selected.profile.name[0]?.toUpperCase()} /></span><div><small>{t('CHARACTER')}</small><h2>{selected.profile.name}</h2></div></header>
        <nav className="character-tabs" aria-label={t('Character details')}>
          <button disabled={editorBusy} aria-current={!activeView ? 'page' : undefined} onClick={() => setTab('profile')}>{t('Profile')}</button>
          {visibleViews.map(item => <button key={item.id} disabled={editorBusy} aria-current={activeView?.id === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}>{contributionLabel(item)}</button>)}
        </nav>
        {viewError && <Status error>{t(viewError)}</Status>}
        {activeView ? <DetailView select={selectFromDetail} key={JSON.stringify([selected.id,activeView.id,activeView.view.activation])} client={client} item={activeView} characterId={selected.id}/> :
          <div className="character-profile"><ProfileEditor key={selected.id + ":" + editorReset} client={client} selected={selected} onBusyChange={setEditorBusy} onCancel={()=>setEditorReset(v=>v+1)} onSaved={saved} onDeleted={deleted}/></div>}
      </>}
    </div>
  </SplitPane>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
