import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { observeResource, type Observation } from '@rintawa/domain';
import { connectPanel, type Client, type AssetRef } from '@rintawa/bridge';
import { AssetImage, Button, Icon, Notice, NotificationProvider, Status } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import { receiveHomeTheme } from './home-theme';
import logo from '@rintawa/ui/brand-logo.png';
import '@rintawa/ui/style.css';
import './home.css';
type World = {worldId:string;title:string;description:string|null;cover?:AssetRef|null;active:boolean;pendingActive:boolean|null};
function App() {
 useLocale();
 const client=useRef<Client|null>(null);const [worlds,setWorlds]=useState<World[]>([]),[search,setSearch]=useState(''),[loaded,setLoaded]=useState(false),[error,setError]=useState('');
 const [actionError, setActionError] = useState('');
 const watch=useRef<Observation|null>(null);
 useEffect(()=>{let disposed=false;connectPanel().then(value=>{if(disposed){value.dispose();return;}client.current=value;
  watch.current=observeResource({client:value,read:async()=>await value.request('world-sessions.list-worlds') as World[],
   apply:rows=>{setWorlds(rows);setLoaded(true);setError('');},failed:error=>setError(error instanceof Error?error.message:'Worlds unavailable.')});
 }).catch(error=>setError(error.message));return()=>{disposed=true;watch.current?.close();client.current?.dispose();};},[]);
 useEffect(()=>{
  if(!worlds.some(world=>world.pendingActive!==null))return;
  const timer=setInterval(()=>void watch.current?.refresh().catch(()=>{}),1000);
  return()=>clearInterval(timer);
 },[worlds]);
 const action=(method:string,args={})=>{setActionError('');void client.current?.request(method,args).catch(error=>setActionError(error.message));};
 const filtered=worlds.filter(world=>world.title.toLowerCase().includes(search.toLowerCase()));
 return <main className="home-content" data-rtw-view="home"><Notice level="error" message={actionError} /><div className="home-intro"><img src={logo} alt=""/><h1>{t('Welcome to Rintawa.')}</h1></div><div className="worlds-heading"><h2>{t('Your worlds')}</h2><Button className="primary" disabled={!loaded} onClick={()=>action('ui.create-world')}>{t('Create a world')}</Button></div>{!!worlds.length&&<label className="world-search"><Icon name="search" size={17}/><input value={search} onChange={event=>setSearch(event.target.value)} placeholder={t('Find a world')} aria-label={t('Find a world')}/></label>}{error&&<><Status error>{t(error)}</Status><Button onClick={()=>void watch.current?.refresh().catch(()=>{})}>{t('Retry reads')}</Button></>}{!loaded?<Status>{t('Loading worlds…')}</Status>:filtered.length?<div className="world-grid">{filtered.map(world=><button className="world-card" key={world.worldId} onClick={()=>action('ui.open-world',{worldId:world.worldId})}><div className="world-card-icon"><AssetImage viewable={false} client={client.current!} reference={world.cover} alt="" className="world-card-cover" fallback={world.title.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase()} /></div><div className="world-card-copy"><h3>{world.title}</h3>{world.description&&<p>{world.description}</p>}<span className={world.pendingActive!==null?'world-state pending':world.active?'world-state online':'world-state'}>{t(world.pendingActive===true?'Starting…':world.pendingActive===false?'Stopping…':world.active?'Active':'Not running')}</span></div><Icon name="arrow" size={18}/></button>)}</div>:<div className="home-empty"><h3>{t(search?'No worlds found':'Your first world starts here')}</h3>{!search&&<Button className="primary" onClick={()=>action('ui.create-world')}>{t('Create a world')}</Button>}</div>}</main>;
}
receiveHomeTheme();
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
