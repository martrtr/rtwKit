import { useEffect, useRef, useState } from 'react';
import {createRoot} from 'react-dom/client';
import {connectPanel,type Client} from '@rintawa/bridge';
import {DomainClient,DomainError} from '@rintawa/domain';
import {Button,Dialog,Notice,Status,Icon,NotificationProvider} from '@rintawa/ui';
import {readTemplateMetadata} from '@rintawa/ui/packages';
import {domainRead,packageClient} from './read';
import {olderBuilds,readInventory,readTemplateUsage,readUsage,type Artifact} from './inventory';
import type {World} from './scope';
import {t,useLocale} from './i18n';
import '@rintawa/ui/style.css';
import './storage.css';

async function scan(api:DomainClient,signal:AbortSignal){
  const items=await readInventory(after=>domainRead(api,'inventory',after?{after}:{},signal),signal);
  const {worlds}=await domainRead<{worlds:World[]}>(api,'describe',{},signal);
  const used=await readUsage(worlds,t('General'),(method,args)=>domainRead(api,method,args,signal));
  const client=packageClient(api);
  let templates;
  try{
    templates=await readTemplateUsage(items,async digest=>{
      const transfer=await client.request('packages.begin-template-descriptor',{digest});
      return readTemplateMetadata(client,transfer,signal);
    },signal);
  }catch{
    signal.throwIfAborted();
    // Keep the library readable, but never offer cleanup based on a partial scan.
    templates=null;
  }
  const retained=new Set([...used.keys(),...(templates?.keys()??[])]);
  const older=templates?olderBuilds(items,retained):[];
  return {items,used,templates,older,inUse:items.filter(a=>retained.has(a.digest)).length};
}
function Budget({client}:{client:Client}){
  type Stats={used:number;limit:string;quota?:number};
  const [stats,setStats]=useState<Stats>();
  const [failed,fail]=useState(false);
  useEffect(()=>{
    let live=true;
    const read=()=>void client.request('ui.cache.stats').then(data=>{if(live){setStats(data as Stats);fail(false)}}).catch(()=>{if(live)fail(true)});
    read();const timer=setInterval(read,2500);
    return ()=>{live=false;clearInterval(timer)};
  },[client]);
  const size=(bytes:number|string)=>{
    const value=BigInt(bytes);
    const units=['B','KB','MB','GB','TB','PB','EB'];
    let divisor=1n,i=0;
    while(value>=1000n*divisor&&i<units.length-1){i++;divisor*=1000n}
    return (value/divisor).toLocaleString()+(value%divisor>=divisor/10n&&i?'.'+(value%divisor*10n/divisor):'')+' '+units[i];
  };
  return <><button className="orbit-row cache-limit" onClick={()=>void client.request('ui.cache.manage').catch(()=>fail(true))}>
    <span className="orbit-tile"><Icon name="database"/></span>
    <span><b>{t('Cache limit')}</b><small>{t('Hub and remote media')}{stats?.quota?' · '+t('Browser quota')+' '+size(stats.quota):''}</small></span>
    <b>{stats?size(stats.used)+' / '+size(stats.limit):'…'}</b><Icon name="chevronRight"/>
  </button>{failed&&<Notice level="error" message={t('Cache unavailable')}/>}</>;
}
function Storage(){
  useLocale();
  const [connection,connect]=useState<{client:Client;api:DomainClient}>();
  const api=connection?.api;
  const [data,setData]=useState<Awaited<ReturnType<typeof scan>>>();
  const [query,search]=useState('');
  const [message,setMessage]=useState('');
  const [error,fail]=useState('');
  const [working,busy]=useState(true);
  const [review,show]=useState<Artifact[]>([]);
  const [revision,refresh]=useState(0);
  const lifetime=useRef<AbortSignal|null>(null);
  useEffect(()=>{
    let disposed=false, connection:Client|undefined;
    void connectPanel().then(client=>{
      if(disposed){client.dispose();return;}
      connection=client;
      connect({client,api:new DomainClient(client,'rintawa/packages/v1')});
    }).catch(e=>{if(!disposed){fail(String(e));busy(false)}});
    return ()=>{disposed=true;connection?.dispose()};
  },[]);
  useEffect(()=>{
    if(!api)return;
    const controller=new AbortController(),{signal}=controller;
    lifetime.current=signal;busy(true);setData(undefined);
    void scan(api,signal).then(result=>{if(!signal.aborted)setData(result)})
      .catch(e=>{if(!signal.aborted)fail(String(e))})
      .finally(()=>{if(!signal.aborted)busy(false)});
    return ()=>controller.abort();
  },[api,revision]);
  async function clean(){
    if(working||!review.length||!api||!lifetime.current)return;
    const signal=lifetime.current,domain=api;
    busy(true);fail('');setMessage('');let removed=0;
    let rescan=true;
    try{
      const current=await scan(domain,signal);
      if(!current.templates){
        rescan=false;
        setData(current);
        return;
      }
      const candidates=new Set(current.older.map(i=>i.digest));
      for(const {digest} of review){
        signal.throwIfAborted();
        if(!candidates.has(digest))continue;
        try{await domain.request('delete-archive',{digest},signal);removed++}
        catch(e){if(!(e instanceof DomainError && e.code==='archive-in-use'))throw e;}
      }
      setMessage(t('Removed: {count}',{count:removed})+' · '+t('Skipped: {count}',{count:review.length-removed}));
    }catch(e){if(!signal.aborted)fail(t('Check the library before retrying.')+' '+String(e));}
    finally{if(!signal.aborted){show([]);if(rescan)refresh(v=>v+1);else busy(false)}}
  }
  const candidates=new Set(data?.older.map(i=>i.digest));
  const matches=data?.items.filter(a=>[a.name,a.version,a.subject,a.digest].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <main className="storage manage-page">
    <header><h1>{t('Storage')}</h1><Button disabled={working} onClick={()=>{fail('');setMessage('');refresh(v=>v+1)}}>{t('Refresh')}</Button></header>
    {connection&&<Budget client={connection.client}/>}
    <Status>{t('RTW archives in CAS. World files and media are excluded.')}</Status>
    {error&&<Notice level="error" message={error}/>}{message&&<Status>{message}</Status>}
    {!data&&working&&<Status>{t('Working…')}</Status>}
    {data&&<>
      {!data.templates&&<div className="orbit-row scan-error" role="alert">
        <Icon name="info"/><span>{t('Could not check all World templates. Refresh to retry cleanup.')}</span>
      </div>}
      <div className="stats">{[[data.items.length,t('Archives')],[data.templates?data.inUse:'—',t('In use')],[data.templates?data.older.length:'—',t('Older builds')]].map(([value,label])=><div key={label}><b>{value}</b>{label}</div>)}</div>
      <header><input type="search" className="rtw-input" placeholder={t('Find an archive')} aria-label={t('Find an archive')} value={query} onChange={e=>search(e.target.value)}/>
        <Button className="primary" disabled={working||!data.older.length} onClick={()=>show(data.older)}>{t('Review cleanup')}</Button></header>
      {matches?.map(a=>{
        const usage=data.used.get(a.digest);
        const templates=data.templates?.get(a.digest);
        return <details key={a.digest}><summary>{a.name}{a.version&&' · '+a.version}
          {!!usage?.selected.length&&<small>{usage.selected.join(', ')}</small>}
          {!!usage?.required.length&&<small>{t('Required to start {names}',{names:usage.required.join(', ')})}</small>}
          {templates&&<small>{t('World templates')} · {templates.join(', ')}</small>}
          {!usage&&!templates&&data.templates&&<small>{t(candidates.has(a.digest)?'Older builds':'Stored')}</small>}
        </summary>
        <code>{a.digest}</code><p>{a.subject??a.content} {a.error}</p>
        {candidates.has(a.digest)&&<Button onClick={()=>show([a])}>{t('Remove from library')}</Button>}</details>;
      })}
      <Dialog open={!!review.length} title={t('Review cleanup')} onClose={()=>{if(!working)show([])}}>
        <p>{t('Only the listed builds will be checked. Builds in use, including those needed by templates, will be kept.')}</p>
        {review.map(i=><p key={i.digest}>{i.name} · {i.version} <code title={i.digest}>{i.digest.slice(7,19)}</code></p>)}
        <footer><Button disabled={working} onClick={()=>show([])}>{t('Cancel')}</Button><Button disabled={working} className="danger" onClick={()=>void clean()}>{t('Remove from library')} · {review.length}</Button></footer>
      </Dialog>
    </>}
  </main>
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><Storage/></NotificationProvider>);
