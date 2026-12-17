import {Hub} from './Hub';
import {useHub} from './useHub';
import { useExtensionUpdates } from './ExtensionUpdates';
import { hasInstallation } from './extension-updates';
import { ApplicationUpdate } from './ApplicationUpdate';
import { t, useLocale } from './i18n.ts';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Client, type AssetRef } from '@rintawa/bridge';
import { DomainClient, DomainError, observeResource, type Observation } from '@rintawa/domain';
import { NotificationProvider, Notice, AssetImage, Button, Dialog, Icon, Status, formatError, useFileDrop } from '@rintawa/ui';
import { Markdown, type Components } from '@rintawa/ui/markdown';
import logo from '@rintawa/ui/brand-logo.png';
import { ThreePane } from './ThreePane';
import { PackageIcon } from './PackageIcon';
import { readInventory, type Artifact } from './inventory';
import { readScope, type Selection, type World, type BaselineStatus } from './scope';
import { domainRead } from './read';
import { uploadPackage } from '@rintawa/ui/packages';
import '@rintawa/ui/style.css';
import './style.css';

type Row = {key:string;artifact:Artifact;versions:Artifact[];selection?:Selection};
type Tab = 'installed'|'library';
type Warning = {selection:Selection;action:'disable'|'delete'};
type Review = {artifact:Artifact;replacing?:Selection;scope:string;scopeTitle:string;components:{componentId:string;requested:string[]}[]};
const permissions=['background-task','composition-read','composition-write','runtime-policy-read','world-session-read','world-session-write','asset-import'];
const isApplication=(item:Artifact)=>item.content==='rintawa.application@1';
const isExtension=(item:Artifact)=>item.content==='rintawa.extension@1';
function kind(item: Artifact) {
 if (item.error) return 'Unreadable';
 if (isApplication(item)) return 'Application';
 if (isExtension(item)) return 'Extension';
 return item.content === 'rintawa.world-template@1' ? 'World template' : 'Other';
}
const fingerprint=(digest:string)=>digest.startsWith('sha256:')?digest.slice(7,19):t('Unavailable');
const versionLabel=(item:Artifact)=>(item.version??t('Unversioned'))+' · '+fingerprint(item.digest);
const accessRequired = 'Packages needs permission to access this configuration.';
function message(failure:unknown){
 const value=failure instanceof Error?failure.message:'Request unavailable';
 if(/invalid zip|zip archive|zip container/i.test(value))return 'This file is not a valid RTW package. It may be damaged or incomplete.';
 if(/permission.?denied/i.test(value))return accessRequired;
 if(value.toLowerCase()==='unavailable'||value.toLowerCase()==='limit-exceeded')return 'Connecting to Package Manager…';
 return value;
}
function fromSelection(selection:Selection):Artifact{
 return {digest:selection.digest,content:'rintawa.extension@1',name:selection.name,version:selection.version,subject:selection.subject};
}
type Details = {metadata: Record<string,unknown>|null;readme:string|null}|null;
function ReadmeImage({domain,client,digest,path,alt}:{domain:DomainClient|null;client:Client|null;digest:string;path:string;alt:string}){
 const [reference,setReference]=useState<AssetRef|null>(null);
 useEffect(()=>{
  if(!domain||!path)return;
  const abort=new AbortController();
  let decoded:string;try{decoded=decodeURIComponent(path);}catch{return;}
  // The README owns only archive-relative media. External origins are never fetched without consent.
  if(/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(decoded))return;
  void domainRead<AssetRef|null>(domain,'readme-image',{digest,path:decoded},abort.signal).then(value=>{if(!abort.signal.aborted)setReference(value);}).catch(()=>{});
  return()=>abort.abort();
 },[domain,digest,path]);
 return client&&reference?<AssetImage client={client} reference={reference} alt={alt} fit="contain" fallback={<span>{alt||t('Image unavailable')}</span>}/>:<span>{alt||t('Image unavailable')}</span>;
}
function PackageDetails({domain,client,artifact}:{domain:DomainClient|null;client:Client|null;artifact:Artifact}){
 const [data,setData]=useState<Details>(null);
 useEffect(()=>{
  if(!domain)return;
  const watch=observeResource({read:signal=>domainRead<Details>(domain,'details',{digest:artifact.digest},signal),
   apply:value=>{setData(value);watch.close();},failed:()=>{},interval:60000});
  return()=>watch.close();
 },[domain,artifact.digest]);
 const components=useMemo<Components>(()=>({img:({src,alt})=><ReadmeImage key={String(src)} domain={domain} client={client} digest={artifact.digest} path={typeof src==='string'?src:''} alt={alt??''}/>} ),[domain,client,artifact.digest]);
 const metadata=data?.metadata;
 const fields:[string,unknown][]=[['Description',metadata?.description],['License',metadata?.license],['Authors',Array.isArray(metadata?.authors)?metadata.authors.filter(v=>typeof v==='string').join(', '):null],['Homepage',metadata?.homepage],['Source',metadata?.source]];
 return <>
  <details className="package-technical"><summary>{t('Metadata')}</summary>{fields.map(([label,value])=>typeof value==='string'&&value?<div key={label}><h3>{t(label)}</h3><p>{value}</p></div>:null)}<h3>{t('Type')}</h3><p>{t(kind(artifact))}</p><h3>{t('Artifact digest')}</h3><code>{artifact.digest}</code></details>
  {data?.readme&&<details className="package-technical" open><summary>{t('README')}</summary><Markdown className="package-readme" text={data.readme} client={client} components={components}/></details>}
 </>;
}
function Packages(){
  useLocale();
 const bridge=useRef<Client|null>(null),domain=useRef<DomainClient|null>(null),mounted=useRef(true),uploadAbort=useRef<AbortController|null>(null),fileInput=useRef<HTMLInputElement>(null);
 const watch=useRef<Observation|null>(null),inventoryWatch=useRef<Observation|null>(null),scopeCache=useRef(new Map<string,Selection[]>()), scopeRef=useRef('host'), operation=useRef(false), generation=useRef(0);
 const rowElements=useRef(new Map<string,HTMLTableRowElement>());
 const [worlds,setWorlds]=useState<World[]>([]),[scope,setScope]=useState('host'),[artifacts,setArtifacts]=useState<Artifact[]>([]),[selections,setSelections]=useState<Selection[]>([]);
 const [worldCopy,setWorldCopy]=useState<boolean|null>(null),[busy,setBusy]=useState(true),[ready,setReady]=useState(false),[error,setError]=useState(''),[readError,setReadError]=useState(''),[notice,setNotice]=useState(''),[unknown,setUnknown]=useState(false),[review,setReview]=useState<Review|null>(null);
 const [scopePending,setScopePending]=useState(true),[libraryReady,setLibraryReady]=useState(false),[libraryError,setLibraryError]=useState(''),[warning,setWarning]=useState<Warning|null>(null);
 const [channel,setChannel]=useState('dev');
 const [applicationUpdate,setApplicationUpdate]=useState(false);
 const [baselineStatus,setBaselineStatus]=useState<BaselineStatus|null>(null);
 const [tab,setTab]=useState<Tab>('installed'),[search,setSearch]=useState(''),[filter,setFilter]=useState('all'),[selectedKey,setSelectedKey]=useState<string|null>(null),[chosenVersion,setChosenVersion]=useState<string|null>(null);
 const selectedWorld=worlds.find(world=>'world:'+world.worldId===scope);
 const scopeTitle=worldCopy?t('Current World'):scope==='host'?t('General'):selectedWorld?.title??t('World');
 const locked=worldCopy===true||!!selectedWorld&&(selectedWorld.active||selectedWorld.pendingActive!==null);
 const changesBlocked=busy||locked||unknown||!ready;
 const snapshot=async(target:string,signal?:AbortSignal)=>{
  const epoch=generation.current;
  const api=domain.current!;
  return {epoch,...await readScope((method,args)=>domainRead(api,method,args,signal),target)};
 };
 const startInventory=()=>{
  if(inventoryWatch.current||!bridge.current||!domain.current)return;
  const api=domain.current;
  inventoryWatch.current=observeResource({client:bridge.current,interval:30000,
   read:signal=>readInventory(after=>domainRead(api,'inventory',after?{after}:{},signal),signal),
   apply:items=>{setArtifacts(items);setLibraryReady(true);setLibraryError('');},
   failed:failure=>setLibraryError(message(failure))});
 };
 const apply=(data:Awaited<ReturnType<typeof snapshot>>)=>{
  if(!mounted.current||data.target!==scopeRef.current||data.epoch!==generation.current)return;
  setChannel(data.channel);setWorldCopy(data.worldCopy);setApplicationUpdate(data.applicationUpdate);
  if(data.resolved!==data.target){scopeRef.current=data.resolved;setScope(data.resolved);setSelectedKey(null);setChosenVersion(null);}
  if(hasInstallation(scopeCache.current.get(data.resolved),data.installed)) updates.invalidate();
  scopeCache.current.set(data.resolved,data.installed);
  setWorlds(data.worlds);setSelections(data.installed);setBaselineStatus(data.baselineStatus);
  // A lost reply can leave the review open after the selection was saved.
  setReview(current=>current?.replacing && current.scope===data.resolved && data.installed.some(
   item=>item.instanceId===current.replacing?.instanceId && item.digest===current.artifact.digest
  ) ? null : current);
  setReady(true);setScopePending(false);setUnknown(false);setNotice(old=>old==='Checking the saved configuration…'?'':old);setReadError('');setError(old=>old==='Connecting to Package Manager…'?'':old);
  if(!operation.current)setBusy(false);
  if(!data.worldCopy)startInventory();
 };
 const reconcile=()=>{generation.current++;return watch.current!.refresh();};
 useEffect(()=>{
  mounted.current=true;
  void connectPanel().then(client=>{
   if(!mounted.current){client.dispose();return;}
   bridge.current=client;
   domain.current=new DomainClient(client,'rintawa/packages/v1');
   client.onPermissionsChanged(() => { if (mounted.current) void watch.current?.refresh().catch(failure => setReadError(message(failure))); });
   const initial=client.initialState.scopeId;
   if(typeof initial==='string'&&initial.startsWith('world:')){scopeRef.current=initial;setScope(initial);}
   watch.current=observeResource({client,interval:10000,read:signal=>snapshot(scopeRef.current,signal),
    apply,failed:failure=>{setReady(false);setScopePending(false);setReadError(message(failure));if(!operation.current)setBusy(false);}});
  }).catch(failure=>{if(mounted.current){setError(message(failure));setScopePending(false);setBusy(false);}});
  return()=>{mounted.current=false;watch.current?.close();inventoryWatch.current?.close();uploadAbort.current?.abort();bridge.current?.dispose();};
 },[]);
 const read=async(action:()=>Promise<void>)=>{
  if(operation.current)return;
  generation.current++;operation.current=true;setBusy(true);setError('');
  try{await action();}catch(failure){if(mounted.current)setError(message(failure));}finally{operation.current=false;if(mounted.current)setBusy(false);}
 };
 const chooseScope=(target:string)=>{
  if(operation.current||busy||unknown||target===scopeRef.current)return;
  scopeRef.current=target;setScope(target);setReady(false);setScopePending(true);setReadError('');setSelections(scopeCache.current.get(target)??[]);setSelectedKey(null);setChosenVersion(null);setNotice('');setSearch('');
  void reconcile().catch(()=>{});
 };
 useEffect(()=>{if(!notice||busy||unknown)return;const timer=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timer);},[notice,busy,unknown]);
 const changeTab=(value:Tab)=>{setTab(value);setSelectedKey(null);setChosenVersion(null);setSearch('');setFilter('all');};
 const catalog=useMemo(()=>{
  const byDigest=new Map<string,Artifact>(),bySubject=new Map<string,Artifact[]>(),grouped=new Map<string,Artifact[]>();
  for(const artifact of artifacts){
   byDigest.set(artifact.digest,artifact);
   if(isExtension(artifact)&&artifact.subject){const list=bySubject.get(artifact.subject)??[];list.push(artifact);bySubject.set(artifact.subject,list);}
   const key=isExtension(artifact)&&artifact.subject?'package:'+artifact.subject:artifact.digest;
   const list=grouped.get(key)??[];list.push(artifact);grouped.set(key,list);
  }
  return {byDigest,bySubject,grouped};
 },[artifacts]);
 const groups=useMemo(()=>{
  const installed=new Map(selections.filter(item=>item.slot===null).map(item=>[item.digest,item]));
  return [...catalog.grouped].map(([key,versions])=>({key,versions,artifact:versions[0],selection:versions.map(item=>installed.get(item.digest)).find(Boolean)}));
 },[catalog,selections]);
 const rows=useMemo(()=>{
  const items:Row[]=tab==='library'?groups:selections.map(selection=>{
   const artifact=catalog.byDigest.get(selection.digest)??fromSelection(selection);
   const versions=[artifact,...(catalog.bySubject.get(selection.subject)??[]).filter(item=>item.digest!==artifact.digest)];
   return {key:selection.instanceId,artifact,versions,selection};
  });
  const query=search.trim().toLocaleLowerCase();
  return items.filter(row=>(filter==='all'||kind(row.artifact)===filter)&&(!query||[row.artifact.name,row.artifact.subject??'',...row.versions.flatMap(item=>[item.version??'',item.digest])].some(value=>value.toLocaleLowerCase().includes(query)))).sort((a,b)=>a.artifact.name.localeCompare(b.artifact.name));
 },[tab,groups,selections,catalog,search,filter]);
 const selected=rows.find(row=>row.key===selectedKey)??rows[0]??null;
 const previewFor=(item:Artifact)=>worldCopy||isApplication(item)?null:domain.current;
 const candidate=selected?.versions.find(item=>item.digest===chosenVersion)??selected?.artifact??null;
 const installedCandidate=candidate?(tab==='installed'?(selected?.selection?.digest===candidate.digest?selected.selection:undefined):selections.find(item=>item.slot===null&&item.digest===candidate.digest)):undefined;
 const installedPackage=candidate?.subject?selections.find(item=>item.slot===null&&item.subject===candidate.subject):selected?.selection;
 const selectRow=(key:string)=>{if(selected?.key===key)return;setSelectedKey(key);setChosenVersion(null);};
 const moveSelection=(event:KeyboardEvent<HTMLTableRowElement>,index:number)=>{
  if(busy||event.target!==event.currentTarget||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();const target=rows[event.key==='Home'?0:event.key==='End'?rows.length-1:Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowUp'?-1:1)))];
  if(target){selectRow(target.key);rowElements.current.get(target.key)?.focus();}
 };
 const mutate=async(method:string,args:Record<string,unknown>,label:string,installedSubject?:string)=>{
  if(operation.current||!ready)return;
  const savedLabel=label;
  generation.current++;operation.current=true;setBusy(true);setError('');setNotice('');let saved=false;
  try{
   const result=await domain.current!.request<{instanceId?:string}>(method,args);saved=true;
   if(!mounted.current)return;
   setReview(null);setNotice(savedLabel);setReady(false);await reconcile();
   if(installedSubject){hub.setOpen(false);setTab('installed');setSelectedKey(result?.instanceId??null);setChosenVersion(null);setSearch('');}
  }catch(failure){if(mounted.current){setError(message(failure));if(!saved){setUnknown(true);setReady(false);setNotice('Checking the saved configuration…');void reconcile().catch(()=>{});}else {setReady(false);setNotice(savedLabel);}}}
  finally{operation.current=false;if(mounted.current)setBusy(false);}
 };
 const changeActivation=(selection:Selection,action:'enable'|'disable'|'delete',confirmed=false)=>{
  if(changesBlocked)return;
  if(scope==='host'&&action!=='enable'&&selection.important?.length&&!confirmed){setWarning({selection,action});return;}
  const args={scopeId:scope,subject:selection.subject,slot:selection.slot};
  if(action==='delete')void mutate('remove',args,t('{name} removed from {scope}. Its data and archive are kept.',{name:selection.name,scope:scopeTitle}));
  else void mutate('set-enabled',{...args,enabled:action==='enable'},t(action==='enable'?'{name} enabled.':'{name} disabled.',{name:selection.name}));
 };
 const acceptWarning=()=>{
  if(!warning||changesBlocked)return;
  const selection=selections.find(item=>item.instanceId===warning.selection.instanceId&&item.digest===warning.selection.digest&&item.enabled===warning.selection.enabled);
  setWarning(null);
  if(!selection||scope!=='host'){setError('The saved configuration changed. Select the package again.');return;}
  changeActivation(selection,warning.action,true);
 };
 const installReviewed=(review:Review)=>mutate('select',{scopeId:review.scope,digest:review.artifact.digest,slot:review.replacing?.slot,replacing:review.replacing?.digest},t('{name} installed in {scope}.',{name:review.artifact.name,scope:review.scopeTitle}),review.artifact.subject??undefined);
 const inspect=async(artifact:Artifact,replacing?:Selection)=>{
  const target=scope,title=scopeTitle;
  let confirmed:Review|undefined;
  await read(async()=>{
   const info=await domainRead<{name:string;version:string;subject:string;components:Review['components']}>(domain.current!,'inspect',{digest:artifact.digest});
   if(replacing && (info.subject!==replacing.subject || info.version!==artifact.version))throw Error(t('Mismatched build'));
   const candidate={replacing,artifact:{...artifact,name:info.name,version:info.version,subject:info.subject},scope:target,scopeTitle:title,components:info.components};
   if(target==='host' && replacing?.enabled && replacing.digest!==artifact.digest){
    const decision=await bridge.current!.request('ui.review-update',{
     instanceId:replacing.instanceId,previous:replacing.digest,digest:artifact.digest,version:info.version,
     important:!!replacing.important?.length,components:info.components,
    });
    if(decision===true)confirmed=candidate;
    if(decision!==null)return;
   }
   if(mounted.current)setReview(candidate);
  });
  if(confirmed && mounted.current && scopeRef.current===target)await installReviewed(confirmed);
 };
 const importFiles=async(files:File[])=>{
  if(worldCopy)return;
  if(operation.current||!files.length||busy||!ready)return;
  const controller=new AbortController();uploadAbort.current=controller;generation.current++;operation.current=true;setBusy(true);setError('');setNotice('');let confirmed:string|null=null;
  const adapter={request:async(method:string,args:Record<string,unknown>={})=>{
   if(!method.startsWith('packages.'))throw Error('Invalid transfer request');
   try{return await domain.current!.request(method.slice(9),args);}catch(failure){if(failure instanceof DomainError)throw new BridgeError(failure.code,failure.outcome === 'not-started' ? 'not-started' : 'unknown');throw failure;}
  }};
  try{
   for(const file of files){
    if(!mounted.current||controller.signal.aborted)return;
    await uploadPackage(adapter,file,controller.signal,percent=>{if(mounted.current)setNotice(t('Importing {name}… {percent}%',{name:file.name,percent}));});confirmed=file.name;
   }
   await inventoryWatch.current?.refresh();
   if(mounted.current){hub.setOpen(false);changeTab('library');setNotice(files.length===1?t('Imported {name}.',{name:files[0].name}):t('Imported {count} packages.',{count:files.length}));}
  }catch(failure){if(mounted.current){setError(message(failure));void inventoryWatch.current?.refresh().catch(()=>{});setNotice(confirmed?t('Imported {name}. Checking the library.',{name:confirmed}):t('Import was not confirmed. Checking the library.'));}}
  finally{operation.current=false;if(uploadAbort.current===controller)uploadAbort.current=null;if(mounted.current)setBusy(false);}
 };
 const allow = async () => {
  try {
   const own = await bridge.current!.request('runtime-context.current') as {worldId: string|null};
   const required = own.worldId ? ['composition-read'] : permissions;
   await bridge.current!.request('ui.request-permissions', {
    reuseAcrossScopes: !own.worldId,
    components: [{componentId: 'backend', runtime: required}, {componentId: 'ui', runtime: ['asset-read']}],
   });
  } catch (failure) { setError(message(failure)); }
 };
 const createWorld=async(artifact:Artifact)=>{
  const deadline=Date.now()+3000;
  for(;;){
   try{await bridge.current!.request('ui.create-world',{template:artifact.digest});return;}
   catch(failure){
    if(!(failure instanceof BridgeError&&failure.code==='limit-exceeded'&&failure.outcome==='not-started'&&Date.now()<deadline)){setError(message(failure));return;}
    await new Promise(resolve=>setTimeout(resolve,100));
   }
  }
 };
 const hub=useHub({client:bridge.current,api:worldCopy===false?domain.current:null,library:catalog.byDigest,selections,
  refresh:async()=>inventoryWatch.current?.refresh()});
 const updates=useExtensionUpdates({
  client:bridge.current, api:worldCopy===false?domain.current:null, channel,
  scope, title:scopeTitle, installed:selections, library:catalog.byDigest, locked,
  disabled:busy||unknown||!ready,refresh:async()=>inventoryWatch.current?.refresh(),review:inspect,
 });
 const browse=()=>{changeTab('library');setFilter('Extension');};

 const status=unknown?t('Checking configuration…'):busy?t('Working…'):scopePending?t('Loading configuration…'):scope==='host'&&baselineStatus?'':t(notice);
 const {dragging,dropProps}=useFileDrop(importFiles,worldCopy!==false||busy||!ready);
 return <main className={'packages'+(dragging?' is-dragging':'')} {...dropProps}>
  <header className="packages-toolbar"><h1>{hub.open?'RTW Hub':t('Packages')}</h1>{worldCopy===false&&<div className="toolbar-actions">
   <Button className="hub-switch" aria-pressed={hub.open} onClick={()=>hub.setOpen(!hub.open)}>
    <Icon name={hub.open?'arrow':'grid'} size={16}/>{hub.open?t('Packages'):'Hub'}{!hub.open && hub.count>0 && <span>↓ {hub.count}</span>}
   </Button>
   {updates.toolbar}
   <Button className="primary" disabled={busy||!ready} onClick={()=>fileInput.current?.click()}><Icon name="plus" size={16}/>{t('Import')}</Button><input ref={fileInput} type="file" hidden multiple accept=".rtw" aria-label={t('Import RTW')} disabled={busy||!ready} onChange={event=>{const files=[...(event.currentTarget.files??[])];event.currentTarget.value='';void importFiles(files);}}/></div>}</header>
  {error&&<Notice level="error" message={t(error)} />}{readError&&<div className="packages-error" role="alert"><span>{formatError(readError, undefined, t)}</span><button aria-label={t('Dismiss error')} onClick={()=>setReadError('')}><Icon name="close" size={15}/></button></div>}
  {worldCopy===null?<div className="packages-empty packages-loading"><p>{scopePending||busy? t('Loading packages…') : t('Package configuration unavailable')}</p></div>:hub.open && domain.current && bridge.current && !worldCopy?
    <Hub client={bridge.current} api={domain.current} hub={hub} scope={scopeTitle} locked={locked} disabled={busy||unknown||!ready}
      review={({cached,installed})=>{if(cached)void (isExtension(cached)?inspect(cached,installed):createWorld(cached));}}
      library={({cached})=>{if(!cached)return;hub.setOpen(false);changeTab('library');
        setSelectedKey(cached.subject?'package:'+cached.subject:cached.digest);setChosenVersion(cached.digest);}}/>
    :<ThreePane key={worldCopy?'world':'host'} left={worldCopy?null:<aside className="scope-panel" aria-label={t('Installation targets')}><button data-scope="host" className={scope==='host'?'active':''} aria-current={scope==='host'?'page':undefined} disabled={busy||unknown} onClick={()=>chooseScope('host')}><img className="scope-icon" src={logo} alt=""/><span>{t('General')}</span></button><div className="scope-worlds">{worlds.map(world=><button key={world.worldId} data-scope={'world:'+world.worldId} title={world.title} className={scope==='world:'+world.worldId?'active':''} aria-current={scope==='world:'+world.worldId?'page':undefined} disabled={busy||unknown} onClick={()=>chooseScope('world:'+world.worldId)}>{bridge.current?<AssetImage client={bridge.current} reference={world.cover} alt="" className="scope-icon" viewable={false} fallback={<Icon name="world" size={20}/>}/>:<Icon name="world" size={20}/>}<span>{world.title}</span></button>)}{!worlds.length&&<p>{t('No Worlds yet')}</p>}</div></aside>} center={<section className="package-browser">{!worldCopy&&<select className="mobile-scope" aria-label={t('Package scope')} value={scope} disabled={busy||unknown} onChange={event=>chooseScope(event.target.value)}><option value="host">{t('General')}</option>{worlds.map(world=><option key={world.worldId} value={'world:'+world.worldId}>{world.title}</option>)}</select>}
    <div className="package-tabs" role="tablist" aria-label={t('Package lists')}><button role="tab" aria-selected={tab==='installed'} onClick={()=>changeTab('installed')}>{t('Installed')} <span>{selections.length}</span></button>{!worldCopy&&<button role="tab" aria-selected={tab==='library'} onClick={()=>changeTab('library')}>{t('Local library')} <span>{groups.length}</span></button>}</div>
    <div className="package-filters"><label className="package-search"><Icon name="search" size={16}/><input aria-label={t('Search packages')} placeholder={t('Search packages…')} value={search} onChange={event=>setSearch(event.target.value)}/>{search&&<button aria-label={t('Clear search')} onClick={()=>setSearch('')}><Icon name="close" size={14}/></button>}</label>{tab==='library'&&<select aria-label={t('Package type')} value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">{t('All types')}</option><option value="Extension">{t('Extensions')}</option><option value="World template">{t('World templates')}</option><option value="Application">{t('Application')}</option><option value="Other">{t('Other')}</option><option value="Unreadable">{t('Unreadable')}</option></select>}</div>
    {scope==='host'&&baselineStatus&&<div className="scope-lock" role="status"><span>{t(baselineStatus.message)}</span>{baselineStatus.restartToken&&<Button disabled={busy||!ready} onClick={()=>void mutate('confirm-baseline-restart',{token:baselineStatus.restartToken},t('Applying the confirmed change.'))}>{t('Stop and restart affected services')}</Button>}</div>}
    {tab==='library'&&libraryError&&<div className="scope-lock">{t(libraryError)}</div>}
    {locked&&<div className="scope-lock"><Icon name="power" size={14}/>{t('Stop this World before changing its extensions.')}</div>}
    <div className="package-table-scroll"><table className="package-table" role="grid" aria-label={tab==='installed'? t('Installed extensions') : t('Local package library')}><thead><tr><th>{t('Name')}</th><th>{t('Version')}</th><th>{tab==='installed'?t('Status'):t('Type')}</th></tr></thead><tbody>{rows.map((row,index)=><tr key={row.key} ref={element=>{if(element)rowElements.current.set(row.key,element);else rowElements.current.delete(row.key);}} data-package-key={row.key} data-archive-digests={row.versions.map(item=>item.digest).join(' ')} aria-selected={selected?.key===row.key} tabIndex={selected?.key===row.key?0:-1} className={selected?.key===row.key?'selected':''} onClick={()=>{if(!busy)selectRow(row.key);}} onKeyDown={event=>moveSelection(event,index)}>
<td><span className="package-name"><PackageIcon key={row.artifact.digest} digest={row.artifact.digest} template={kind(row.artifact)==='World template'} size={24} client={bridge.current} domain={previewFor(row.artifact)}/><span>{row.artifact.name}{row.selection?.slot&&<small> · {row.selection.slot}</small>}</span>{row.selection?.important?.length?<span className="important-tag" title={row.selection.important.map(role => t(role)).join(', ')}>{t('Important')}</span>:null}{row.artifact.error&&<span className="row-error" title={row.artifact.error}>!</span>}</span></td><td className="package-version">{row.artifact.version??(isApplication(row.artifact)?fingerprint(row.artifact.digest):'—')}{tab==='installed'&&row.selection&&updates.badge(row.selection)}{row.versions.length>1&&<small> {row.versions.length} {t('builds')}</small>}</td><td><span className={'package-state'+(row.selection?.enabled?' enabled':'')}>{tab==='installed'?(row.selection?.enabled? t('Enabled') : t('Disabled')):t(kind(row.artifact))}</span></td></tr>)}</tbody></table>
     {!rows.length&&<div className="packages-empty">{(tab==='installed'?scopePending:!libraryReady&&!libraryError)?<p>{t('Loading packages…')}</p>:<><Icon name={tab==='installed'?'grid':'search'} size={32}/><h3>{t(search||filter!=='all'?'No matching packages':tab==='installed'?'No extensions installed':'The library is empty')}</h3><p>{search||filter!=='all'?t('Try a different name, version or type.'):tab==='installed'?t('Add an extension to {scope}.',{scope:scopeTitle}):t('Import an RTW file or drop it here.')}</p>{!worldCopy&&!search&&filter==='all'&&tab==='installed'&&<Button disabled={busy||!ready} onClick={browse}>{t('Browse local library')}</Button>}</>}</div>}
    </div>

   </section>} right={<aside className="package-details" aria-label={t('Selected package')}>{candidate?<><div className="details-icon"><PackageIcon key={candidate.digest} digest={candidate.digest} template={kind(candidate)==='World template'} size={40} previewName={candidate.name} client={bridge.current} domain={previewFor(candidate)}/></div><h2>{candidate.name}</h2>{installedPackage?.important?.length?<span className="important-tag" title={installedPackage.important.map(role => t(role)).join(', ')}>{t('Important')}</span>:null}<code className="details-kind">{candidate.subject??kind(candidate)}</code>
    {selected!.versions.length>1?<label className="version-picker">{t('Version')}<select aria-label={t('Package version')} value={candidate.digest} disabled={busy} onChange={event=>setChosenVersion(event.target.value)}>{selected!.versions.map(item=><option key={item.digest} value={item.digest}>{versionLabel(item)}</option>)}</select></label>:<p className="single-version">{candidate.version??(isApplication(candidate)?fingerprint(candidate.digest):t('Unversioned archive'))}</p>}
    {candidate.error&&<Status error>{t(candidate.error)}</Status>}

    <div className="details-actions">{isExtension(candidate)&&!candidate.error&&(installedCandidate?<><Button disabled={changesBlocked} onClick={()=>changeActivation(installedCandidate,installedCandidate.enabled?'disable':'enable')}>{installedCandidate.enabled?t('Disable'):t('Enable')}</Button><Button className="danger" title={t('Remove from this scope; archive and saved data are kept')} disabled={changesBlocked} onClick={()=>changeActivation(installedCandidate,'delete')}>{t('Delete')}</Button></>:<Button className="primary" disabled={changesBlocked||selected?.selection?.slot!=null} onClick={()=>void inspect(candidate,installedPackage)}>{installedPackage?t('Switch version'):t('Install')}</Button>)}
    {kind(candidate)==='World template'&&!candidate.error&&<><Button className="primary" disabled={busy||!ready} onClick={()=>void createWorld(candidate)}>{t('Create World…')}</Button></>}
    {applicationUpdate&&isApplication(candidate)&&scope==='host'&&!candidate.error&&domain.current&&<ApplicationUpdate key={candidate.digest} domain={domain.current} artifact={candidate} disabled={busy||!ready}/>}
    {kind(candidate)==='Other'&&<p>{t('This package type cannot be installed here yet.')}</p>}
    </div>

    {previewFor(candidate)&&<PackageDetails key={candidate.digest} client={bridge.current} domain={domain.current} artifact={candidate}/>}

   </>:<div className="details-empty"><Icon name="grid" size={30}/><p>{t('Select a package to see its versions and actions.')}</p></div>}</aside>}/>}
  <footer className="packages-status" role="status"><span className={busy||scopePending?'working':''}/><p title={status}>{status}</p>{!ready&&!scopePending&&!busy&&readError===accessRequired&&<Button disabled={busy} onClick={()=>void allow()}>{t('Allow access')}</Button>}</footer>
  {dragging&&<div className="package-drop-hint"><Icon name="plus" size={36}/><h2>{t('Drop RTW packages to import')}</h2></div>}
  <Dialog open={!!warning} title={warning?.action==='delete'?t('Delete important extension'):t('Disable important extension')} onClose={()=>setWarning(null)}>{warning&&<>
   <h3>{warning.selection.name}</h3><p>{t('Important: {names}.', {names:warning.selection.important?.map(role => t(role)).join(', ') ?? ''})}</p><p>{t('This can immediately interrupt Rintawa or make its browser interface unavailable. Recovery may require the CLI.')}</p>
   <footer><Button onClick={()=>setWarning(null)}>{t('Cancel')}</Button><Button className="danger" disabled={changesBlocked} onClick={acceptWarning}>{warning.action==='delete'?t('Delete anyway'):t('Disable anyway')}</Button></footer>
  </>}</Dialog>
  <Dialog open={!!review} title={t(review?.replacing?'Switch version':'Install extension')} onClose={()=>{if(!busy)setReview(null);}}>{review&&<><h3>{review.artifact.name} <small>{review.artifact.version}</small></h3><p>{t('Install in')} <strong>{review.scopeTitle}</strong>{t('. It will use this exact version:')} <code title={review.artifact.digest}>{fingerprint(review.artifact.digest)}</code>.</p>{review.replacing && <><p className="kit-build"><code title={review.replacing.digest}>{fingerprint(review.replacing.digest)}</code><Icon name="arrow" size={14}/><code title={review.artifact.digest}>{fingerprint(review.artifact.digest)}</code></p>
   <p className="install-note">{t('Native components and actions require fresh approval for this build.')}</p>
   {!!review.replacing.important?.length && <Status>{t('This can immediately interrupt Rintawa or make its browser interface unavailable. Recovery may require the CLI.')}</Status>}</>}
   <div className="install-permissions"><h4>{t('Requested runtime access')}</h4>{review.components.map(component=><div key={component.componentId}><strong>{component.componentId}</strong><p>{component.requested.join(', ')||t('No runtime permissions requested')}</p></div>)}</div><p className="install-note">{t('New permissions are not approved automatically. Selecting a version does not migrate saved data.')}</p><footer><Button disabled={busy} onClick={()=>setReview(null)}>{t('Cancel')}</Button><Button className="primary" disabled={changesBlocked||scope!==review.scope} onClick={()=>void installReviewed(review)}>{t(review.replacing?'Switch version':'Install')}</Button></footer></>}</Dialog>
 </main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><Packages/></NotificationProvider>);
