import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { observeResource, type Observation } from '@rintawa/domain';
import { connectPanel, type Client, type AssetRef } from '@rintawa/bridge';
import { AssetImage, Button, Icon, Notice, NotificationProvider, Status } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import { receiveHomeTheme } from './home-theme';
import { Logo } from '@rintawa/ui/logo';
import { mountGesture } from './planet.js';
import { contextFacet, contributionLabel, type ContextView } from '@rintawa/ui/contributions';
import {RendererPicker, RendererSlot, useRenderer} from '@rintawa/ui/renderer';
import { mountGraph } from './orbit.js';
import '@rintawa/ui/style.css';
import './home.css';
type World = {worldId:string;title:string;description:string|null;cover?:AssetRef|null;active:boolean;pendingActive:boolean|null};
type Lesson = 'create'|'enter'|'done';
function Guide({lesson,change,hasWorlds}:{hasWorlds:boolean;lesson:Exclude<Lesson,'done'>;change:(step:Lesson)=>void}) {
 const create=!hasWorlds||lesson==='create';
 const gesture=useRef<HTMLSpanElement>(null);
 useLayoutEffect(()=>mountGesture(gesture.current!),[create]);
 return <aside className="orbit-guide" aria-live="polite">
  <span className="gesture" key={String(create)} ref={gesture} aria-hidden="true">
   <span className={create?'mini-target drop':'mini-target cover'}><Icon name={create?'plus':'world'} size={17}/></span>
   <Logo flat/>
   <svg className="finger" viewBox="-4 -4 26 28">
    <path d="M0 10V1a2 2 0 0 1 4 0v5a2 2 0 0 1 4 0v1a2 2 0 0 1 4 0v1a2 2 0 0 1 4 0v4q0 8-8 8-4 0-7-4l-4-5q-1-3 3-1Z"/>
   </svg>
  </span>
  <div>
   <strong><span>{create?'1':'2'} / 2</span>{t(create?'Create a world':'Open world')}</strong>
   <p>{t(create?'Drag the star down to the + that appears.':'Drag the star onto a world to start it and enter.')}</p>
  </div>
  {hasWorlds&&create&&<button className="guide-next" onClick={()=>change('enter')} aria-label={t('Next')}><Icon name="chevronRight"/></button>}
  <button aria-label={t('Skip')} onClick={()=>change('done')}><Icon name="close" size={18}/></button>
 </aside>;
}
function App() {
 useLocale();
 const surface=useRef<HTMLElement>(null);
 const [mode,setMode]=useState<'graph'|'list'>('graph');
 const [reset,setReset]=useState(0);
 const [lesson,setLesson]=useState<Lesson>('done');
 const current=useRef(lesson);
 function guide(next:Lesson){
   current.current=next;
   setLesson(next);
   void client.current?.setState({mode,orbitGuide:next}).catch(()=>{});
 }
 const client=useRef<Client|null>(null);const [worlds,setWorlds]=useState<World[]>([]),[search,setSearch]=useState(''),[loaded,setLoaded]=useState(false),[error,setError]=useState('');
 const [extras, setExtras] = useState<ContextView[]>([]);
 const [canvases,setCanvases]=useState<ContextView[]>([]);
 const renderer=useRenderer(canvases);
 const [proposed,propose]=useState<{choice:string;worldId:string}|null>(null);
 const [actionError, setActionError] = useState('');
 const watch=useRef<Observation|null>(null);
 useEffect(()=>{let disposed=false;let catalog:Observation|undefined;connectPanel().then(value=>{if(disposed){value.dispose();return;}client.current=value;
  if(value.initialState.presentedAs!=='settings')void value.getState().then(state=>{
    if(disposed)return;
    const next=state?.orbitGuide;
    current.current=next==='done'||next==='enter'?next:'create';
    setLesson(current.current);
    if(!disposed && state?.mode==='list')setMode('list');
  }).catch(()=>{});
  if(value.initialState.presentedAs!=='settings'){
    const plan=contextFacet(null,'rintawa.graph.worlds@1');
    const canvases=contextFacet(null,'rintawa.worlds.canvas@1');
    catalog=observeResource({client:value,read:async()=>{
      const views=await value.views();
      return {links:plan(views).items,canvases:canvases(views).items};
    },apply:result=>{setExtras(result.links);setCanvases(result.canvases);},
      failed:()=>{setExtras([]);setCanvases([]);}});
  }
  watch.current=observeResource({client:value,read:async()=>await value.request('world-sessions.list-worlds') as World[],
   apply:rows=>{setWorlds(rows);setLoaded(true);setError('');},failed:error=>setError(error instanceof Error?error.message:'Worlds unavailable.')});
 }).catch(error=>setError(error.message));return()=>{disposed=true;catalog?.close();watch.current?.close();client.current?.dispose();};},[]);
 useEffect(()=>{
  if(!worlds.some(world=>world.pendingActive!==null))return;
  const timer=setInterval(()=>void watch.current?.refresh().catch(()=>{}),1000);
  return()=>clearInterval(timer);
 },[worlds]);
 const action=(method:string,args={})=>{
   setActionError('');
   if(!manage){
     if(method==='ui.create-world'&&current.current==='create')guide('enter');
     if(method==='ui.open-world'&&current.current!=='done')guide('done');
   }
   void client.current?.request(method,args).then(()=>{
     if(method==='ui.world-power')return watch.current?.refresh();
   }).catch(error=>setActionError(error.message));
 };
 const filtered=worlds.filter(world=>world.title.toLowerCase().includes(search.toLowerCase()));
 const manage=client.current?.initialState.presentedAs==='settings';
 const tools=extras.filter(item=>contributionLabel(item).toLowerCase().includes(search.toLowerCase()));
 const key=JSON.stringify([filtered.map(w=>[w.worldId,w.title]),tools.map(item=>[item.id,item.view.activation,contributionLabel(item)])]);
 useLayoutEffect(()=>{
   if(loaded&&!manage&&!renderer.current&&surface.current)return mountGraph(surface.current,action,client.current!);
 },[loaded,key,mode,reset,manage,renderer.current]);
 const graph=!manage&&!renderer.current&&mode==='graph';
 const requested=proposed?.choice===renderer.choice&&worlds.find(row=>row.worldId===proposed.worldId);
 useEffect(()=>propose(null),[renderer.choice]);
 const planet=<button aria-label={t('Create a world')} className="planet" onClick={()=>action('ui.create-world')}/>;
 const nodes=filtered.map(world=><div key={world.worldId} className='world-node'><button data-rtw-part="graph-node" data-id={world.worldId} data-power={world.pendingActive!==null?"pending":world.active?"stop":"start"} aria-label={t('Open world {name}',{name:world.title})} className={graph?'node':'worldCard'}
   onClick={()=>action('ui.open-world',{worldId:world.worldId})}>
   <span className="cover" data-live={world.active}><AssetImage viewable={false} client={client.current!} reference={world.cover} alt="" className="world-card-cover" fallback={world.title.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase()}/></span>
   <span className="node-title" data-tone={worlds.indexOf(world)%8}>{world.title}{world.pendingActive!==null?' …':''}{!graph&&<small>{world.description||t(world.active?'Active':'Not running')}</small>}</span>
 </button></div>);
 const links=tools.map((item,i)=><div key={item.id} className="world-node">
  <button type="button" data-rtw-part="graph-node" className={graph?'node':'worldCard'}
    onClick={()=>void client.current?.openView(item.view,
      {presentation:'dialog', state:{action:item.action}}).catch(error=>setActionError(error.message))}>
    <span className="cover">{item.view.icon?<img alt="" src={'data:'+item.view.icon.media+';base64,'+item.view.icon.bytes}/>:<Icon name="globe"/>}</span>
    <span className="node-title" data-tone={i%8}>{contributionLabel(item)}{!graph&&<small>{item.view.title}</small>}</span>
  </button></div>);
 function change(next:'graph'|'list'){
   renderer.select('');setMode(next);setReset(n=>n+1);
   void client.current?.setState({mode:next,orbitGuide:current.current}).catch(()=>{});
 }
 const target=manage?worlds.find(row=>row.worldId===client.current?.initialState.worldId):undefined;
 if(manage)return <main className="manage-page manage-worlds">
  <h1>{t('Worlds')}</h1>
  <div className="manage-stack">
    <div className="manage-actions">
      <Button className="primary" onClick={()=>action('ui.create-world')}><Icon name="plus"/>{t('Create a world')}</Button>
      {worlds.length>6&&<label className="manage-search"><Icon name="search"/><input type="search" value={search} onChange={e=>setSearch(e.currentTarget.value)} placeholder={t('Find a world')} aria-label={t('Find a world')}/></label>}
    </div>
    <Notice level="error" message={actionError||error}/>
    {target&&!search&&<section className="managed-world" data-id={target.worldId}>
      <div className="orbit-row">
        <span className="orbit-tile"><AssetImage viewable={false} client={client.current!} reference={target.cover} alt="" className="world-card-cover" fallback={<Icon name="world"/>}/></span>
        <span><b>{target.title}</b><small>{target.active?t('Active'):t('Not running')}</small></span>
      </div>
      <div className="manage-actions">
        <Button className="primary" onClick={()=>action('ui.configure-world',{worldId:target.worldId})}><Icon name="settings"/>{t('World details')}</Button>
        <Button onClick={()=>action('ui.open-world',{worldId:target.worldId})}><Icon name="arrowUpRight"/>{t('Open world')}</Button>
      </div>
    </section>}
    <div className="orbit-group">{worlds.filter(w=>search?filtered.includes(w):w!==target).map(world=>
      <button key={world.worldId} className="orbit-row" data-id={world.worldId} onClick={()=>action('ui.configure-world',{worldId:world.worldId})}>
        <span className="orbit-tile"><AssetImage viewable={false} client={client.current!} reference={world.cover} alt="" className="world-card-cover" fallback={<Icon name="world"/>}/></span>
        <span><b>{world.title}</b><small>{world.active?t('Active')+' · ':''}{world.description||t('World')}</small></span><Icon name="chevronRight" size={18}/>
      </button>)}</div>
    {loaded&&!nodes.length&&search&&<Status>{t('No worlds found')}</Status>}
  </div>
 </main>;
 return <main className="home-content" data-rtw-view="home" ref={surface}>
  <header>
   <div className="worlds-heading">
    <h1>{t('Your worlds')}</h1>
    {loaded&&!renderer.current&&<button className="planet-help" type="button"
      title={t('How to use the planet')} aria-label={t('How to use the planet')}
      aria-expanded={lesson!=='done'} onClick={()=>{
       if(lesson!=='done')return guide('done');
       if(graph)setReset(n=>n+1);
       guide('create');
      }}>?</button>}
   </div>
   <RendererPicker selection={renderer} label={t('View')} original={t('Standard')}/>
   <div className="seg">
   <button aria-label={t('Graph')} aria-pressed={graph} onClick={()=>change('graph')}><Icon name="network"/></button>
   <button aria-label={t('List')} aria-pressed={!renderer.current&&!graph} onClick={()=>change('list')}><Icon name="list"/></button></div>
  </header>
  <Notice level="error" message={actionError}/>
  {error&&<><Status error>{t(error)}</Status><Button onClick={()=>void watch.current?.refresh().catch(()=>{})}>{t('Retry reads')}</Button></>}
  {!loaded?<Status>{t('Loading worlds…')}</Status>:renderer.current&&client.current?
   <><RendererSlot className="worlds-renderer" item={renderer.current} client={client.current}
      onLeave={()=>renderer.select('')} onMessage={message=>{
        if(Object.keys(message).length===1&&worlds.some(world=>world.worldId===message.worldId))
          propose({choice:renderer.choice,worldId:message.worldId});
      }}/>
    {requested&&<Button className="primary renderer-open" onClick={()=>{
      propose(null);action('ui.open-world',{worldId:requested.worldId});
    }}>{t('Open world {name}',{name:requested.title})}</Button>}</>:graph?
   <div className="orbit-fit">
    <div id="space" data-rtw-part="graph"><svg id="links" aria-hidden="true"/>{planet}{nodes}{links}</div>
   </div>:<div className="shelf"><div>{planet}</div><div>{nodes}{links}</div></div>}
  <canvas aria-hidden="true"/>
  {loaded&&!renderer.current&&lesson!=='done'&&<Guide lesson={lesson} hasWorlds={!!nodes.length} change={guide}/>}
  {loaded&&!renderer.current&&!nodes.length&&!links.length&&<Button className="primary empty" onClick={()=>search?setSearch(''):action('ui.create-world')}>{t(search?'No worlds found':'Create a world')}</Button>}
  <div className="drop make"><Icon name="plus"/>{t('Create a world')}</div>
  <div className="drop-actions" aria-hidden="true">
   <div className="drop configure"><Icon name="settings"/>{t('Settings')}</div>
   <div className="drop power"><Icon name="power"/><span className="start">{t('Start')}</span><span className="stop">{t('Stop')}</span><span className="pending">…</span></div>
   <div className="drop remove"><Icon name="trash"/>{t('Delete')}</div>
  </div>
 </main>;
}
receiveHomeTheme();
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
