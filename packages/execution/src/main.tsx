import { t, useLocale } from './i18n.ts';
import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {connectPanel,type Client,type Caller} from '@rintawa/bridge';
import {DomainClient,DomainError} from '@rintawa/domain';
import { NotificationProvider, Notice,Button,Input,Status} from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
type Profile={id:string;revision:string;deadlineMillis:number};
type Page={items:Profile[];next:string|null;maxDeadlineMillis:number};
function App(){
  useLocale();
 const bridge=useRef<Client|null>(null),domain=useRef<DomainClient|null>(null),alive=useRef(false);
 const [profiles,setProfiles]=useState<Profile[]>([]),[drafts,setDrafts]=useState<Record<string,string>>({});
 const [next,setNext]=useState<string|null>(null),[maximum,setMaximum]=useState(900),[busy,setBusy]=useState(true),[world,setWorld]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false);
 const load=async(after:string|null=null)=>{
  if(!domain.current)return;
  const page=await domain.current.request<Page>('list',{after});
  if(!alive.current)return;
  setProfiles(old=>after?[...old,...page.items]:page.items);setDrafts(old=>({...(after?old:{}),...Object.fromEntries(page.items.map(p=>[p.id,String(p.deadlineMillis/1000)]))}));setNext(page.next);setMaximum(page.maxDeadlineMillis/1000);
 };
 useEffect(()=>{alive.current=true;void connectPanel().then(async client=>{
  if(!alive.current){client.dispose();return;}bridge.current=client;
  const current=await client.request('runtime-context.current') as {worldId:string|null;principal:Caller};
  if(!current.worldId)return;setWorld(true);
  const owner=await client.request('runtime-context.resolve-provider',{id:'rintawa.execution',version:3,instanceId:current.principal.instanceId,componentId:'backend'})as Caller|null;
  if(!owner)throw Error('Execution unavailable');
  domain.current=new DomainClient({query:(point,payload,signal)=>client.queryPeer(point,payload,owner,signal)},'rintawa/execution-settings/v1');await load();
 }).catch(e=>{if(alive.current)setError(e.message);}).finally(()=>{if(alive.current)setBusy(false);});return()=>{alive.current=false;bridge.current?.dispose();};},[]);
 const save=async(profile:Profile)=>{
  if(!domain.current)return;setBusy(true);setError('');setNotice('');let operation;let terminal=false;
  try{
   operation=await domain.current.begin('begin-set-deadline',{profileId:profile.id,expectedRevision:profile.revision,deadlineMillis:Math.round(Number(drafts[profile.id])*1000)});
   const result=await domain.current.wait(operation);
   if(result.status==='unknown'){setUncertain(true);throw Error('Save outcome is unknown. Refresh the profiles before changing the limit again.');}
   terminal=true;
   if(result.status==='failed')throw Error(result.reason);
   await load();setNotice('Time limit saved. New turns use this limit.');
  }catch(e){
   if(!terminal&&(operation||!(e instanceof DomainError)||(!['stale-context','invalid-profile','access-denied','invalid-request'].includes(e.code)&&e.outcome!=='not-started')))setUncertain(true);
   setError(e instanceof DomainError&&e.code==='stale-context'?'The profile changed. Refresh it before saving again.':e instanceof Error?e.message:'Could not save the time limit.');
  }finally{if(alive.current)setBusy(false);}
 };
 const refresh=async()=>{setBusy(true);setError('');try{await load();setUncertain(false);}catch(e){setError(e instanceof Error?e.message:'Unavailable');}finally{setBusy(false);}};
 return <main className="execution-settings manage-page"><h1>{t('Execution')}</h1><p>{t('Set the total time allowed for a turn, including all model requests and saving replies. Each AI provider has a separate request limit.')}</p>
 {!world&&!busy&&<Status>{t('Open a World to configure its time limits.')}</Status>}
 {world&&<><Button disabled={busy} onClick={()=>void refresh()}>{t('Refresh profiles')}</Button>{profiles.map((profile,index)=>{
  const seconds=Number(drafts[profile.id]),valid=Number.isFinite(seconds)&&seconds>=1&&seconds<=maximum;
  return <section className="manage-card" key={profile.id} aria-label={`Execution profile ${index+1}`}><h3>{profiles.length===1?'Turn time limit':`Execution profile ${index+1}`}</h3><label htmlFor={`deadline-${profile.id}`}>{t('Time limit (seconds)')}</label><Input id={`deadline-${profile.id}`} type="number" min={1} max={maximum} step={1} disabled={busy||uncertain} value={drafts[profile.id]??''} onChange={e=>setDrafts(old=>({...old,[profile.id]:e.target.value}))}/><p className="execution-help">{maximum/60} {t('minutes maximum. Current limit:')} {profile.deadlineMillis/1000} {t('seconds.')}</p><Button disabled={busy||uncertain||!valid||Math.round(seconds*1000)===profile.deadlineMillis} onClick={()=>void save(profile)}>{t('Save time limit')}</Button>{profiles.length>1&&<small>{profile.id}</small>}</section>;
 })}{!profiles.length&&!busy&&<Status>{t('No execution profiles in this World.')}</Status>}{next&&<Button disabled={busy} onClick={()=>void load(next).catch(e=>setError(e.message))}>{t('Load more profiles')}</Button>}<p className="execution-help">{t('Changing a profile stops its active turn. Saved replies remain in the chat. Use Stop to cancel a running turn at any time.')}</p></>}
 {error&&<Notice level="error" message={t(error)} />}{notice && (uncertain ? <Status>{t(notice)}</Status> : <Notice message={t(notice)} />)}
 </main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
