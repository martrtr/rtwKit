import { t, useLocale } from '@rintawa/ui/i18n';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type Client } from '@rintawa/bridge';
import { DomainClient, observeResource, type Observation } from '@rintawa/domain';
import { Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
type Settings = {autoCleanup:boolean;cleanupAvailable:boolean};
function App(){
  useLocale();
 const api=useRef<DomainClient|null>(null), watch=useRef<Observation|null>(null);
 const [settings,setSettings]=useState<Settings|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  let closed=false,client:Client|undefined;
  void connectPanel().then(c=>{
   if(closed){c.dispose();return;}client=c;api.current=new DomainClient(c,'rintawa/packages/v1');
   watch.current=observeResource({client:c,read:signal=>api.current!.request<Settings>('settings',{},signal),apply:value=>{setSettings(value);setError('');},failed:e=>setError(String(e))});
  }).catch(e=>{if(!closed)setError(String(e));});
  return()=>{closed=true;watch.current?.close();client?.dispose();};
 },[]);
 const change=async(enabled:boolean)=>{
  setBusy(true);setError('');
  try{await api.current!.request('set-auto-cleanup',{enabled});}catch(e){setError(String(e));}
  finally{await watch.current?.refresh().catch(()=>{});setBusy(false);}
 };
 return <main style={{padding:20}}><h3>{t('Package Manager')}</h3><label style={{display:'flex',gap:8,alignItems:'center'}}><input type="checkbox" checked={settings?.autoCleanup??true} disabled={!settings||busy} onChange={e=>void change(e.target.checked)}/>{t('Automatically remove unused outdated builds')}</label>{settings&&!settings.cleanupAvailable&&<Status>{t('Automatic archive cleanup is managed in General.')}</Status>}{error&&<Status error>{t(error)}</Status>}</main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
