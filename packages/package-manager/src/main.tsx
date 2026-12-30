import {contracts,currentSelection,hasDeclaredProvider,prepare,requirements,type Choice,type Contracts,type Plan,type Provider} from './dependencies';
import {ActivationWarning,DependencyReview,type Activation,type Warning} from './DependencyReview';
import {Hub,CatalogSource} from './Hub';
import {hubTarget} from './hub';
import {useHub} from './useHub';
import {requestHubAccess} from './hub-access';
import { useExtensionUpdates } from './ExtensionUpdates';
import { affectedWorlds, hasInstallation, readsSharedSettings, sharedReplacements, type ExecutionRequirement, type WorldImpact } from './extension-updates';
import { ApplicationUpdate } from './ApplicationUpdate';
import { t, useLocale } from './i18n.ts';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Caller, type Client, type AssetRef, type ViewState } from '@rintawa/bridge';
import { DomainClient, DomainError, selectedDomain, observeResource, type Observation } from '@rintawa/domain';
import { NotificationProvider, Notice, AssetImage, Button, Dialog, Icon, Status, formatError, useFileDrop } from '@rintawa/ui';
import { Markdown, type Components } from '@rintawa/ui/markdown';

import { PackageIcon } from '@rintawa/ui/package-icon';
import { readInventory, templateSetup, type Artifact } from './inventory';
import { readScope, type Selection, type World, type BaselineStatus } from './scope';
import { domainRead, packageClient } from './read';
import { templateMetadata, uploadPackage } from '@rintawa/ui/packages';
import '@rintawa/ui/style.css';
import './style.css';

type Row = {key:string;artifact:Artifact;versions:Artifact[];selection?:Selection};

type Source='hub'|'sync'|'kit'|{template:Artifact}|{recommended:string};
const stale='The saved configuration changed. Select the package again.';
function describeMissing(missing:Plan['missing']){
 return [...missing].map(([id,names])=>id+' ('+[...names].join(', ')+')').join(', ');
}
function readContracts(api:DomainClient,signal?:AbortSignal){
 // A shared update can touch the same immutable archive in many Worlds.
 const cache=new Map<string,Contracts>();
 return async(digest:string)=>{
  if(!cache.has(digest))cache.set(digest,contracts(await domainRead(api,'contracts',{digest},signal)));
  return cache.get(digest)!;
 };
}
type Grant = {instanceId:string;componentId:string;granted:string[]};
type Info = {subject:string;version:string;components:{componentId:string;requested:string[]}[]};
function reviewWorlds(api:DomainClient,owner:Selection,general:Selection[],worlds:World[],
 inspect=(digest:string)=>domainRead<Info>(api,'inspect',{digest})){
 return affectedWorlds(owner,general,worlds,inspect,
  scopeId=>domainRead<Selection[]>(api,'selections',{scopeId}),
  scopeId=>domainRead<ExecutionRequirement[]>(api,'execution-requirements',{scopeId}));
}
const permissions=['background-task','composition-read','composition-write','runtime-policy-read','world-session-read','world-session-write','asset-import'];
const isApplication=(item:Artifact)=>item.content==='rintawa.application@1';
const isExtension=(item:Artifact)=>item.content==='rintawa.extension@1';
function kind(item: Artifact) {
 if (item.error) return 'Unreadable';
 if (isApplication(item)) return 'Application';
 if (isExtension(item)) return 'Extension';
 return 'Other';
}
const fingerprint=(digest:string)=>digest.startsWith('sha256:')?digest.slice(7,19):t('Unavailable');
const versionLabel=(item:Artifact)=>(item.hubId?item.hubId+' · ':'')+(item.version??t('Unversioned'))+' · '+fingerprint(item.digest);
const accessRequired = 'Packages needs permission to access this configuration.';
function message(failure:unknown){
 const value=failure instanceof Error?failure.message:'Request unavailable';
 if(value==='invalid-contracts')return 'Invalid extension contracts.';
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
function Packages({hubView}:{hubView:boolean}){
  useLocale();
 const bridge=useRef<Client|null>(null),domain=useRef<DomainClient|null>(null),mounted=useRef(true),uploadAbort=useRef<AbortController|null>(null),fileInput=useRef<HTMLInputElement>(null);
 const watch=useRef<Observation|null>(null),inventoryWatch=useRef<Observation|null>(null),scopeCache=useRef(new Map<string,Selection[]>()), scopeRef=useRef('host'), operation=useRef(false), generation=useRef(0);
 const rowElements=useRef(new Map<string,HTMLButtonElement>());
 const [picker,setPicker]=useState(false),[detail,setDetail]=useState(false);
 const [worlds,setWorlds]=useState<World[]>([]),[scope,setScope]=useState('host'),[artifacts,setArtifacts]=useState<Artifact[]>([]),[selections,setSelections]=useState<Selection[]>([]);
 const [worldCopy,setWorldCopy]=useState<boolean|null>(null),[busy,setBusy]=useState(true),[ready,setReady]=useState(false),[error,setError]=useState(''),[readError,setReadError]=useState(''),[notice,setNotice]=useState(''),[unknown,setUnknown]=useState(false);
 const [setup,setSetup]=useState<{template:Artifact;required:ExecutionRequirement[];host:Selection[]}|null>(null);
 const [scopePending,setScopePending]=useState(true),[libraryReady,setLibraryReady]=useState(false),[libraryError,setLibraryError]=useState(''),[warning,setWarning]=useState<Warning|null>(null);
 const [channel,setChannel]=useState('dev');
 const [applicationUpdate,setApplicationUpdate]=useState(false);
 const [plan,setPlan]=useState<{scope:string;value:Plan;source?:Source}|null>(null);
 const [deleting,setDeleting]=useState<Artifact|null>(null);
 const [baselineStatus,setBaselineStatus]=useState<BaselineStatus|null>(null);
 const [search,setSearch]=useState(''),[selectedKey,setSelectedKey]=useState<string|null>(null),[chosenVersion,setChosenVersion]=useState<string|null>(null);
 const selectedWorld=worlds.find(world=>'world:'+world.worldId===scope);
 const scopeTitle=worldCopy?t('Current World'):scope==='host'?t('General'):selectedWorld?.title??t('World');
 const locked=worldCopy===true||!!selectedWorld&&(selectedWorld.active||selectedWorld.pendingActive!==null);
 const changesBlocked=busy||locked||unknown||!ready;
 const localBuilds=useRef<Record<string,string>>({});
 const readLocalBuilds=async(signal?:AbortSignal,installed?:Selection[])=>{
  const client=bridge.current!;
  if(client.worldId!==null)return;
  let development:DomainClient|null=null;
  try{
   development=await selectedDomain(client,'rintawa.development','rintawa/development/v1');
   if(!development)throw Error(t('Request unavailable'));
   return await development.request<Record<string,string>>('local-builds',{},signal);
  }catch(error){
   // Host rejects discovery of an undefined optional contract. During updates,
   // distinguish an absent provider from one whose local builds cannot be read.
   if(installed && (development || await hasDeclaredProvider(installed,readContracts(domain.current!,signal),'rintawa.development@1')))
    throw error;
   return localBuilds.current;
  }
 };
 const snapshot=async(target:string,signal?:AbortSignal)=>{
  const epoch=generation.current;
  const api=domain.current!;
  const [data,builds]=await Promise.all([
   readScope((method,args)=>domainRead(api,method,args,signal),target),
   readLocalBuilds(signal),
  ]);
  return {epoch,builds,...data};
 };
 const inventoryRevision=useRef(0);
 const startInventory=()=>{
  if(inventoryWatch.current||!bridge.current||!domain.current)return;
  const api=domain.current;
  inventoryWatch.current=observeResource({client:bridge.current,interval:30000,
   read:async signal=>({
    revision:inventoryRevision.current,
    items:await readInventory(after=>domainRead(api,'inventory',after?{after}:{},signal),signal),
   }),
   apply:({revision,items})=>{
    if(revision!==inventoryRevision.current)return;
    setArtifacts(items);setLibraryReady(true);setLibraryError('');
   },
   failed:failure=>setLibraryError(message(failure))});
 };
 const apply=(data:Awaited<ReturnType<typeof snapshot>>)=>{
  if(!mounted.current||data.target!==scopeRef.current||data.epoch!==generation.current)return;
  if(!data.worldCopy&&data.builds){
   localBuilds.current=data.builds;
   for(const item of data.installed)item.local=data.builds[item.digest]===item.subject;
  }
  setChannel(data.channel);setWorldCopy(data.worldCopy);setApplicationUpdate(data.applicationUpdate);
  if(data.resolved!==data.target){scopeRef.current=data.resolved;setScope(data.resolved);setSelectedKey(null);setChosenVersion(null);}
  if(hasInstallation(scopeCache.current.get(data.resolved),data.installed)) updates.invalidate();
  scopeCache.current.set(data.resolved,data.installed);
  setWorlds(data.worlds);setSelections(data.installed);setBaselineStatus(data.baselineStatus);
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
   // A catalog source has no visible inventory. Do not gate it on viewport observers.
   if(hubView&&client.worldId===null&&client.initialState.presentedAs==='source'){
    setWorldCopy(false);
    return;
   }
   const {scopeId,listing,libraryKey,archive}=client.initialState;
   if(scopeId?.startsWith('world:')){scopeRef.current=scopeId;setScope(scopeId);}
   if(hubView){
    hub.setDetail(listing??null);
   }else if(client.worldId===null && libraryKey && archive){
    setDetail(true);setSelectedKey(libraryKey);setChosenVersion(archive);
   }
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
  setPicker(false);setDetail(false);
  if(operation.current||busy||unknown||target===scopeRef.current)return;
  scopeRef.current=target;setScope(target);setReady(false);setScopePending(true);setReadError('');setSelections(scopeCache.current.get(target)??[]);setSelectedKey(null);setChosenVersion(null);setNotice('');setSearch('');
  void reconcile().catch(()=>{});
 };
 useEffect(()=>{if(!notice||busy||unknown)return;const timer=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timer);},[notice,busy,unknown]);
 const resetSelection=()=>{setSelectedKey(null);setChosenVersion(null);setSearch('');};
 const catalog=useMemo(()=>{
  const byDigest=new Map<string,Artifact>(),bySubject=new Map<string,Artifact[]>(),grouped=new Map<string,Artifact[]>();
  const templates:Artifact[]=[];
  for(const artifact of artifacts){
   byDigest.set(artifact.digest,artifact);
   if(artifact.content==='rintawa.world-template@1' && !artifact.error){
    templates.push(artifact);continue;
   }
   if(isExtension(artifact)&&artifact.subject){const list=bySubject.get(artifact.subject)??[];list.push(artifact);bySubject.set(artifact.subject,list);}
   const key=isExtension(artifact)&&artifact.subject?'package:'+artifact.subject:artifact.digest;
   const list=grouped.get(key)??[];list.push(artifact);grouped.set(key,list);
  }
  return {byDigest,bySubject,grouped,templates};
 },[artifacts]);
 const rows=useMemo(()=>{
  const installed=new Set<string>();
  const items:Row[]=selections.map(selection=>{
   const artifact=catalog.byDigest.get(selection.digest)??fromSelection(selection);
   const versions=[artifact,...(catalog.bySubject.get(selection.subject)??[]).filter(item=>item.digest!==artifact.digest)];
   const key=selection.slot===null?'package:'+selection.subject:selection.instanceId;
   if(selection.slot===null)installed.add(key);
   return {key,artifact,versions,selection};
  });
  if(!worldCopy){
   for(const [key,versions] of catalog.grouped){
    if(!installed.has(key))items.push({key,versions,artifact:versions[0]});
   }
   for(const artifact of catalog.templates)items.push({key:artifact.digest,versions:[artifact],artifact});
  }
  const query=search.trim().toLocaleLowerCase();
  return items.filter(({artifact,selection,versions})=>!query||[
   artifact.name,artifact.subject??'',selection?.slot??'',t(kind(artifact)),
   ...versions.flatMap(item=>[item.version??'',item.digest])
  ].some(value=>value.toLocaleLowerCase().includes(query)))
   .sort((a,b)=>Number(!!b.selection)-Number(!!a.selection)||a.artifact.name.localeCompare(b.artifact.name));
 },[worldCopy,selections,catalog,search]);
 const selected=rows.find(row=>row.key===selectedKey)??rows[0]??null;
 const previewFor=(item:Artifact)=>worldCopy||isApplication(item)?null:domain.current;
 // A Hub link or explicit version choice must never fall back to another build.
 const candidate=chosenVersion?selected?.versions.find(item=>item.digest===chosenVersion):selected?.artifact;
 useEffect(()=>{
  if(detail && chosenVersion && libraryReady && !scopePending && (!candidate || selectedKey!==selected?.key)){
   setDetail(false);setChosenVersion(null);setError('This build is no longer in the local library.');
  }
 },[detail,chosenVersion,libraryReady,scopePending,candidate,selectedKey,selected?.key]);
 const installedPackage=selected?.selection;
 const installedCandidate=installedPackage?.digest===candidate?.digest?installedPackage:undefined;
 const selectRow=(key:string)=>{if(selected?.key===key)return;setSelectedKey(key);setChosenVersion(null);};
 const openRow=(key:string)=>{if(!busy){setSelectedKey(key);setChosenVersion(null);setDetail(true);}};
 const moveSelection=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{
  if(event.target===event.currentTarget&&['Enter',' '].includes(event.key)){event.preventDefault();openRow(rows[index].key);return;}
  if(busy||event.target!==event.currentTarget||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();const target=rows[event.key==='Home'?0:event.key==='End'?rows.length-1:Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowUp'?-1:1)))];
  if(target){selectRow(target.key);rowElements.current.get(target.key)?.focus();}
 };
 const mutate=async(method:string,args:Record<string,unknown>,label:string,check?:()=>Promise<boolean>)=>{
  if(operation.current||!ready)return;
  const savedLabel=label;
  generation.current++;operation.current=true;setBusy(true);setError('');setNotice('');let saved=false;
  try{
   if(check){
    try{if(!await check()||!mounted.current)return;}
    catch(failure){if(mounted.current)setError(message(failure));return;}
   }
   await domain.current!.request(method,args);saved=true;
   if(!mounted.current)return;
   setNotice(savedLabel);setReady(false);await reconcile();
  }catch(failure){if(mounted.current){setError(message(failure));if(!saved){setUnknown(true);setReady(false);setNotice('Checking the saved configuration…');void reconcile().catch(()=>{});}else {setReady(false);setNotice(savedLabel);}}}
  finally{operation.current=false;if(mounted.current)setBusy(false);}
 };
 const changeActivation=(selection:Selection,action:Activation,confirmed?:Warning)=>{
  if(changesBlocked)return;
  const check=async()=>{
   const api=domain.current!;
   const installed=await domainRead<Selection[]>(api,'selections',{scopeId:scope});
   const current=currentSelection(selection,installed);
   if(!current)throw Error(t(stale));
   const change=action==='enable'?{artifact:fromSelection(current)}:{replacing:current};
   const {missing}=await requirements([change],installed,readContracts(api));
   const impact:[string,string[]][]=[...missing].map(([id,names])=>[id,[...names]]);
   const important=scope==='host' && action!=='enable' && current.important?.length;
   const worlds=scope==='host' && action!=='enable' && current.enabled
    ?await reviewWorlds(api,current,installed,(await domainRead<{worlds:World[]}>(api,'describe')).worlds)
    :[];
   if((impact.length||important||worlds.length) && (!confirmed||JSON.stringify(confirmed.impact)!==JSON.stringify(impact)||
     JSON.stringify(confirmed.worlds)!==JSON.stringify(worlds)||
     JSON.stringify(confirmed.selection.important)!==JSON.stringify(current.important))){
    setWarning({selection:current,action,impact,worlds});return false;
   }
   return true;
  };
  const args={scopeId:scope,subject:selection.subject,slot:selection.slot};
  if(action==='delete')void mutate('remove',args,t('{name} removed from {scope}. Its data and archive are kept.',{name:selection.name,scope:scopeTitle}),check);
  else void mutate('set-enabled',{...args,enabled:action==='enable'},t(action==='enable'?'{name} enabled.':'{name} disabled.',{name:selection.name}),check);
 };
 const warningBlocked=warning?.action==='switch'?busy||unknown||!ready:changesBlocked;
 const acceptWarning=()=>{
  if(!warning||warningBlocked)return;
  setWarning(null);
  if(warning.action==='switch')
   void review([warning.choice],'host',warning.providers,warning.fromHub?'hub':undefined,warning.worlds);
  else changeActivation(warning.selection,warning.action,warning);
 };
 const review=async(choices:Choice[],target=scope,approved?:Provider[],source?:Source,confirmed?:WorldImpact[])=>{
  const sync=source==='sync',fromHub=source==='hub';
  if((!choices.length && !sync && !approved?.length) || !ready || worldCopy)return;
  await read(async()=>{
   const api=domain.current!;
   const metadata=readContracts(api);
   const roots=choices.length;
   if(approved){
    for(const {listing,cached} of approved){
     if(!cached && (!listing || !await hub.run(listing)))throw Error(t('Download failed'));
    }
    choices=[...choices,...approved.map(({artifact,contracts:declared})=>({artifact,declared}))];
   }
   for(const {artifact,declared} of choices)if(declared&&
    JSON.stringify(contracts(declared))!==JSON.stringify(await metadata(artifact.digest)))throw Error(t('Mismatched build'));
   const {worlds,channel:currentChannel}=await domainRead<{worlds:World[];channel:string}>(api,'describe');
   const additions=typeof source==='object' && 'recommended' in source;
   if(additions && (target!=='host'||source.recommended!==currentChannel))throw Error(t(stale));
   const world=worlds.find(item=>'world:'+item.worldId===target);
   if(target!=='host' && (!world || world.active || world.pendingActive!==null))
    throw Error(t('Stop this World before changing its extensions.'));
   const selected=await domainRead<Selection[]>(api,'selections',{scopeId:target});
   const template=typeof source==='object' && 'template' in source?source.template:null;
   if(fromHub&&!approved){
    const artifact=choices[0].artifact;
    const {installed:replacing,ambiguous}=hubTarget(artifact.subject,selected);
    if(ambiguous)throw Error(t('Select the installed instance to switch its version.'));
    if(replacing?.digest===artifact.digest){setNotice(t('This build is already installed.'));return;}
    choices=[{...choices[0],replacing}];
   }
   choices=choices.map((choice,index)=>{
    if(choice.replacing){
     const replacing=currentSelection(choice.replacing,selected);
     if(!replacing)throw Error(t(stale));
     // Live roles can change without changing the selected build.
     return {...choice,replacing};
    }
    // Only the explicit Hub root can target an existing named copy. Added
    // providers always need a free default slot, including after approval.
    const needsFreeSubject=((template || additions) && index<roots) || (fromHub && index===0);
    if(selected.some(s=>s.subject===choice.artifact.subject&&(needsFreeSubject||s.slot===null)))throw Error(t(stale));
    return choice;
   });
   // Shell accepts replacements only in a coordinated multi-scope update.
   const separate=source==='kit' && target==='host' && worlds.length>0;
   if(choices.length>64)throw Error(t('Too many extensions for one installation.'));
   if(!approved&&!sync){
    const value=await prepare(choices,selected,catalog.byDigest,metadata,hub.providers,separate?'separate':fromHub||source==='kit'?'install':'local');
    if(value){
     if(!value.automatic){setPlan({scope:target,value,source});return;}
     // The library has exactly one complete set. Review it with the root in the shell.
     approved=value.automatic;
     choices=[...choices,...approved.map(({artifact})=>({artifact}))];
    }
   }
   if(approved){
    if(separate)throw Error(t(stale));
    const {missing}=await requirements(choices,selected,metadata);
    if(missing.size)throw Error(t('Missing contracts')+' · '+describeMissing(missing));
   }
   const infos=new Map<string,Info>();
   const inspectBuild=async(digest:string)=>{
    if(!infos.has(digest))infos.set(digest,await domainRead<Info>(api,'inspect',{digest}));
    return infos.get(digest)!;
   };
   const align=target==='host' && (sync || source==='kit');
   // Manual switches have a single root. Keep the exact provider choices on
   // confirmation, then recheck the General selection and affected copies.
   const choice=choices[0];
   if(target==='host' && !align && choice?.replacing && choice.replacing.digest!==choice.artifact.digest){
    const affected=await reviewWorlds(api,choice.replacing,selected,worlds,inspectBuild);
    if(affected.length && JSON.stringify(affected)!==JSON.stringify(confirmed)){
     setWarning({selection:choice.replacing,action:'switch',choice,fromHub,impact:[],worlds:affected,
      providers:(approved??[]).map(provider=>({...provider,cached:true}))});
     return;
    }
   }
   const group=async(target:string,choices:Choice[])=>{
    const rights=await domainRead<Grant[]>(api,'runtime-grants',{scopeId:target});
    const items=[];
    for(const {artifact,replacing} of choices){
     const info=await inspectBuild(artifact.digest);
     if(info.subject!==(replacing?.subject??artifact.subject) || info.version!==artifact.version)throw Error(t('Mismatched build'));
     const components=info.components.map(c=>({...c,granted:rights.find(g=>g.instanceId===replacing?.instanceId && g.componentId===c.componentId)?.granted??[]}));
     items.push({subject:info.subject,version:info.version,artifact:artifact.digest,components,
      important:!!replacing?.important?.length,slot:replacing?.slot??null,
      previous:replacing?{instanceId:replacing.instanceId,artifact:replacing.digest,enabled:replacing.enabled}:null});
    }
    return {scopeId:target,items};
   };
   const groups=[];
   if(choices.length)groups.push(await group(target,choices));
   if(align && worlds.length){
    const general=selected;
    const local=await readLocalBuilds(undefined,general)??{};
    const candidates=sync?general.filter(s=>s.enabled).map(fromSelection):choices.filter(c=>c.replacing?.enabled).map(c=>c.artifact);
    const shared=[];
    for(const candidate of candidates){
     const info=await inspectBuild(candidate.digest);
     if(readsSharedSettings(info))shared.push(candidate);
    }
    if(shared.length)for(const world of worlds){
     const scopeId='world:'+world.worldId;
     const installed=await domainRead<Selection[]>(api,'selections',{scopeId});
     const changes=sharedReplacements(general,installed,shared,local);
     if(!changes.length)continue;
     const {missing}=await requirements(changes,installed,metadata);
     if(missing.size)throw Error(world.title+' · '+t('Missing contracts')+' · '+describeMissing(missing));
     groups.push(await group(scopeId,changes));
    }
   }
   if(!groups.length){setNotice(t('No changes for installed rtwKit extensions.'));return;}
   if(!mounted.current)return;
   try{
    const saved=await bridge.current!.request('ui.review-update',align&&worlds.length
     ?{groups,restart:!sync || groups.some(g=>worlds.some(w=>'world:'+w.worldId===g.scopeId && (w.active||w.pendingActive!==null)))}
     :groups[0]);
    if(saved===null)throw Error(t('Update the Host shell to review permissions.'));
    if(saved!==true || !mounted.current)return;
    scopeRef.current=target;setScope(target);
    if(sync)resetSelection();
    else if(hubView)hub.setDetail(null);
    else{
     resetSelection();
     setSelectedKey(choices[0].replacing?.instanceId??(target==='host'?choices[0].artifact.subject:null));
    }
    setNotice(t('Selection saved.'));
   }finally{
    // Self-updates can replace this panel before the reply reaches it.
    if(mounted.current){setReady(false);await reconcile();}
   }
   if(template && mounted.current)await openTemplate(template);
  });
 };
 const deleteArchive=async(item:Artifact)=>{
  setDeleting(null);
  await read(async()=>{
   try{await domain.current!.request('delete-archive',{digest:item.digest});}
   catch(error){
    if(error instanceof DomainError && error.code==='archive-in-use')throw Error(t('This build is in use. Remove it from General, Worlds or templates first.'));
    // An unknown outcome needs reconciliation, never a repeated deletion.
    void inventoryWatch.current?.refresh().catch(()=>{});
    throw error;
   }
   // Only a confirmed deletion can invalidate a concurrent older snapshot.
   inventoryRevision.current++;
   setArtifacts(items=>items.filter(artifact=>artifact.digest!==item.digest));
   setChosenVersion(previous=>previous===item.digest?null:previous);
   setNotice(t('Removed from the library.'));
  });
 };
 const inspect=(artifact:Artifact,replacing?:Selection)=>review([{artifact,replacing}]);
 const importFiles=async(files:File[])=>{
  if(worldCopy)return;
  if(operation.current||!files.length||busy||!ready)return;
  const controller=new AbortController();uploadAbort.current=controller;generation.current++;operation.current=true;setBusy(true);setError('');setNotice('');let confirmed:string|null=null;
  const adapter=packageClient(domain.current!);
  try{
   for(const file of files){
    if(!mounted.current||controller.signal.aborted)return;
    await uploadPackage(adapter,file,controller.signal,percent=>{if(mounted.current)setNotice(t('Importing {name}… {percent}%',{name:file.name,percent}));});confirmed=file.name;
   }
   await inventoryWatch.current?.refresh();
   if(mounted.current){resetSelection();setNotice(files.length===1?t('Imported {name}.',{name:files[0].name}):t('Imported {count} packages.',{count:files.length}));}
  }catch(failure){if(mounted.current){setError(message(failure));void inventoryWatch.current?.refresh().catch(()=>{});setNotice(confirmed?t('Imported {name}. Checking the library.',{name:confirmed}):t('Import was not confirmed. Checking the library.'));}}
  finally{operation.current=false;if(uploadAbort.current===controller)uploadAbort.current=null;if(mounted.current)setBusy(false);}
 };
 const allow = async () => {
  try {
   const own = await bridge.current!.request('runtime-context.current') as {worldId: string|null};
   const required = own.worldId ? ['composition-read'] : permissions;
   await bridge.current!.request('ui.request-permissions', {
    reuseAcrossScopes: !own.worldId,
    components: [{componentId: 'backend', runtime: required}, {componentId: hubView?'hub':'ui', runtime: ['asset-read']}],
   });
  } catch (failure) { setError(message(failure)); }
 };
 const createWorld=(artifact:Artifact)=>read(()=>openTemplate(artifact));
 const openTemplate=async(artifact:Artifact)=>{
  setPicker(false);setDetail(false);
  const api=domain.current!;
  const {hostRequirements}=await templateMetadata<{hostRequirements:ExecutionRequirement[]}>(packageClient(api),{digest:artifact.digest});
  const host=await domainRead<Selection[]>(api,'selections',{scopeId:'host'});
  if(templateSetup(hostRequirements,host,catalog.byDigest).pending.length){
   setSetup({template:artifact,required:hostRequirements,host});return;
  }
  const deadline=Date.now()+3000;
  for(;;){
   try{await bridge.current!.request('ui.create-world',{template:artifact.digest});return;}
   catch(failure){
    if(!(failure instanceof BridgeError && failure.code==='limit-exceeded' && failure.outcome==='not-started' && Date.now()<deadline))throw failure;
    await new Promise(resolve=>setTimeout(resolve,100));
   }
  }
 };
 const setupPlan=setup&&templateSetup(setup.required,setup.host,catalog.byDigest);
 const openSibling=async(componentId:'hub'|'ui',state:ViewState)=>{
  const client=bridge.current;
  if(!client)return;
  try{
   const {principal}=await client.request('runtime-context.current') as {principal:Caller};
   await client.openView({instanceId:principal.instanceId,componentId},{state});
  }catch(failure){if(mounted.current)setError(message(failure));}
 };
 const showInLibrary=(item:Artifact,target=isExtension(item)?scope:'host',copy?:Selection)=>{
  const libraryKey=copy?.slot?copy.instanceId:isExtension(item)&&item.subject?'package:'+item.subject:item.digest;
  if(hubView){
   void openSibling('ui',{scopeId:target,libraryKey,archive:item.digest});
   return;
  }
  chooseScope(target);resetSelection();setDetail(true);setSelectedKey(libraryKey);setChosenVersion(item.digest);
 };
 const hub=useHub({client:bridge.current,api:worldCopy===false?domain.current:null,library:catalog.byDigest,selections,
  refresh:async()=>inventoryWatch.current?.refresh(),browse:hubView});
 const retryPlan=()=>{
  if(!plan||!ready||operation.current)return;
  setPlan(null);
  void review(plan.value.roots,plan.scope,undefined,plan.source);
 };
 // The request opens the shell dialog. Only a permission change indicates a grant.
 useEffect(()=>{
  if(plan?.value.offline&&hub.error==='permission')return bridge.current?.onPermissionsChanged(retryPlan);
 },[plan,hub.error,retryPlan]);
 const updates=useExtensionUpdates({
  client:bridge.current, api:!hubView&&worldCopy===false?domain.current:null, channel,
  scope, title:scopeTitle, installed:selections, library:catalog.byDigest, locked,
  disabled:busy||unknown||!ready,refresh:async()=>inventoryWatch.current?.refresh(),review:(choices,target)=>review(choices,target,undefined,'kit'),
  add:artifacts=>review(artifacts.map(artifact=>({artifact})),'host',undefined,{recommended:channel}),
 });
 const destination=<><span className="orbit-tile">
   {selectedWorld&&bridge.current?<AssetImage client={bridge.current} reference={selectedWorld.cover} alt="" viewable={false} fallback={<Icon name="world"/>}/>:<Icon name={scope==='host'?'globe':'world'}/>}
  </span><span><small>{t(scope==='host'?'General settings':'Managing world')}</small><b>{scope==='host'?'Rintawa':scopeTitle}</b></span></>;
 const baselineMessage=()=>{
  if(!baselineStatus)return '';
  const reason=baselineStatus.message.replace(/^Host composition change blocked: /,'');
  const world=/^stop World (.+) first$/.exec(reason);
  if(world)return t('Stop {world} to apply the saved changes.',{world:worlds.find(w=>w.worldId===world[1])?.title??t('World')});
  if(reason.startsWith('stop dependent instances first: ')){
   const names=reason.split(': ')[1].split(', ').map(id=>selections.find(s=>s.instanceId===id)?.name).filter(Boolean);
   return t('Stop dependent extensions or restore the previous provider.')+' '+names.join(', ');
  }
  return baselineStatus.message;
 };
 const status=unknown?t('Checking configuration…'):busy?t('Working…'):scopePending?t('Loading configuration…'):scope==='host'&&baselineStatus?'':t(notice);
 const {dragging,dropProps}=useFileDrop(importFiles,hubView||worldCopy!==false||busy||!ready);
 if(hubView&&bridge.current?.initialState.presentedAs==='source')return <CatalogSource client={bridge.current} hub={hub}/>;
 return <main className={'packages'+(hubView?'':' manage-page')+(dragging?' is-dragging':'')} {...dropProps}>
  {!hubView&&<>
   <h1>{t('Packages')}</h1>
   {worldCopy!==null&&<button className="manage-scope" data-local={scope!=='host'} disabled={worldCopy||busy||unknown}
    onClick={()=>setPicker(true)} aria-haspopup="dialog">{destination}{!worldCopy&&<Icon name="chevron"/>}</button>}
  </>}
  {error&&<Notice level="error" message={t(error)} />}<Notice level="error" message={readError?formatError(readError,undefined,t):''}/>
  {worldCopy===null?<div className="packages-empty packages-loading"><p>{scopePending||busy? t('Loading packages…') : t('Package configuration unavailable')}</p></div>:hubView?
    (worldCopy?<div className="packages-empty"><p>{t('Open Hub in General.')}</p></div>:
    domain.current && bridge.current && <Hub client={bridge.current} api={domain.current} hub={hub} scope={scope} worlds={worlds} disabled={busy||unknown||!ready}
      remove={setDeleting} createWorld={createWorld}
      install={(artifact,target,row)=>void review([{artifact,declared:row.contracts}],target,undefined,'hub')}
      library={showInLibrary}/>)
    :<>
     {!worldCopy&&<Dialog open={picker} title={t('Installation targets')} onClose={()=>setPicker(false)}>
     <aside className="scope-panel orbit-group">
       <button className="orbit-row" data-scope="host" disabled={busy||unknown} onClick={()=>chooseScope('host')}>
        <span className="orbit-tile"><Icon name="globe"/></span><span><b>{t('General settings')}</b><small>Rintawa</small></span><Icon name={scope==='host'?'check':'chevronRight'}/>
       </button>
       <h3>{t('Worlds')}</h3>
       {worlds.map(world=><button className="orbit-row" key={world.worldId} data-scope={'world:'+world.worldId}
          disabled={busy||unknown} onClick={()=>chooseScope('world:'+world.worldId)}>
          <span className="orbit-tile">{bridge.current&&<AssetImage client={bridge.current} reference={world.cover} alt="" viewable={false} fallback={<Icon name="world"/>}/>}</span>
          <span><b>{world.title}</b></span><Icon name={scope==='world:'+world.worldId?'check':'chevronRight'}/>
       </button>)}
       {!worlds.length&&<Status>{t('No Worlds yet')}</Status>}
     </aside></Dialog>}
     <section className="package-browser manage-stack">
       <div className="manage-line library-actions">
        <label className="manage-search"><Icon name="search"/><input type="search" aria-label={t('Search packages')} placeholder={t('Search library')} value={search} onChange={event=>setSearch(event.target.value)}/></label>
        {!worldCopy&&<>
         {updates.toolbar}
         <button className="icon-button soft" title={t('Add RTW')} aria-label={t('Add RTW')} disabled={busy||!ready} onClick={()=>fileInput.current?.click()}><Icon name="upload"/></button>
         <input ref={fileInput} type="file" hidden multiple accept=".rtw" aria-label={t('Import RTW')} disabled={busy||!ready} onChange={event=>{const files=[...(event.currentTarget.files??[])];event.currentTarget.value='';void importFiles(files);}}/>
         <Button className="primary" aria-label={t('Hub')} disabled={busy||unknown} onClick={()=>void openSibling('hub',{scopeId:scope})}><Icon name="compass"/><span>{t('Hub')}</span></Button>
        </>}
       </div>
    {scope==='host'&&!worldCopy&&worlds.length>0&&<button className="orbit-row" disabled={changesBlocked}
      onClick={()=>void review([],'host',undefined,'sync')}>
      <span className="orbit-tile"><Icon name="refresh"/></span>
      <span><b>{t('Sync shared extensions')}</b><small>{t('Review World builds against General')}</small></span>
      <Icon name="chevronRight"/>
    </button>}
    {scope==='host'&&baselineStatus&&<div className="scope-lock" role="status"><span>{baselineMessage()}</span>{baselineStatus.restartToken&&<Button disabled={busy||!ready} onClick={()=>void mutate('confirm-baseline-restart',{token:baselineStatus.restartToken},t('Applying the confirmed change.'))}>{t('Stop and restart affected services')}</Button>}</div>}
    {!worldCopy&&libraryError&&<div className="scope-lock">{t(libraryError)}</div>}
    {locked&&<div className="scope-lock"><Icon name="power" size={14}/>{t('Stop this World before changing its extensions.')}</div>}
    <div className="orbit-group library-rows" aria-label={t('Local package library')}>
     {rows.map(({key,artifact,selection,versions},index)=><div className="manage-line library-line" key={key}>
       <button className="orbit-row" ref={element=>{if(element)rowElements.current.set(key,element);else rowElements.current.delete(key)}}
        aria-current={selectedKey===key?'true':undefined} data-package-key={key} data-archive-digests={versions.map(item=>item.digest).join(' ')}
        onClick={()=>openRow(key)} onKeyDown={event=>moveSelection(event,index)}>
        <PackageIcon key={artifact.digest} digest={artifact.digest} size={46} client={bridge.current} domain={previewFor(artifact)}/>
        <span><b>{artifact.name}{selection?.slot?' · '+selection.slot:''}</b>
         {artifact.error?<small className="row-error danger">{t(artifact.error)}</small>:
          <small>{artifact.version??t(kind(artifact))} · {t(selection?(selection.enabled?'Enabled':'Disabled'):'In library')}</small>}</span>
        <Icon name={selection?.enabled?'circleCheck':'chevronRight'} size={18}/>
       </button>
       {selection&&updates.badge(selection)}
       {!selection&&!artifact.error&&isExtension(artifact)&&<button className="icon-button soft" disabled={changesBlocked}
         aria-label={t('Install')+' '+artifact.name} onClick={()=>void inspect(artifact)}><Icon name="plus"/></button>}
       {artifact.content==='rintawa.world-template@1'&&<button className="icon-button soft" disabled={busy||!ready} data-template={artifact.digest}
         aria-label={t('Create World…')+' '+artifact.name} onClick={()=>void createWorld(artifact)}><Icon name="plus"/></button>}
     </div>)}
     {!rows.length&&<Status>{t(scopePending||(!worldCopy&&!libraryReady&&!libraryError)?'Loading packages…':search?'No matching packages':'The library is empty')}</Status>}
    </div>
   </section>
   <Dialog open={detail&&!!candidate&&selectedKey===selected?.key} title={candidate?.name??t('Selected package')} onClose={()=>setDetail(false)}>
    {detail&&candidate&&selectedKey===selected?.key&&<aside className="package-details manage-stack" aria-label={t('Selected package')}>
    <button className="manage-scope" disabled={busy||!!worldCopy} onClick={()=>{setDetail(false);setPicker(true)}}>{destination}<Icon name="chevronRight"/></button>
    <div className="manage-line package-heading">
     <span className="details-icon"><PackageIcon key={candidate.digest} digest={candidate.digest} size={64} client={bridge.current} domain={previewFor(candidate)} previewName={candidate.name}/></span>
     {selected!.versions.length>1?<label className="version-picker">{t('Version')}<select aria-label={t('Package version')} value={candidate.digest} disabled={busy} onChange={event=>setChosenVersion(event.target.value)}>{selected!.versions.map(item=><option key={item.digest} value={item.digest}>{versionLabel(item)}</option>)}</select></label>:<p className="single-version">{candidate.version??(isApplication(candidate)?fingerprint(candidate.digest):t('Unversioned archive'))}</p>}
    </div>
    {isExtension(candidate)&&candidate.subject&&hub.items.filter(item=>item.compatible&&item.row.subject===candidate.subject).map(({row})=>
      <Button key={row.id} title={row.file.digest} onClick={()=>void openSibling('hub',{scopeId:scope,listing:row.id})}>
        Hub · {row.id} · {row.card.version} · {fingerprint(row.file.digest)}
      </Button>)}
    {candidate.error&&<Status error>{t(candidate.error)}</Status>}

    {isExtension(candidate)&&!candidate.error&&(installedCandidate?<div className="orbit-group">
      <label className="orbit-row"><span><b>{t('Enabled')}</b>{!!installedCandidate.important?.length&&<small>{t('Important')} · {installedCandidate.important.map(role=>t(role)).join(', ')}</small>}</span>
       <input className="manage-switch" type="checkbox" checked={installedCandidate.enabled} disabled={changesBlocked}
        onChange={()=>changeActivation(installedCandidate,installedCandidate.enabled?'disable':'enable')}/>
      </label>
      <button className="orbit-row" disabled={changesBlocked} onClick={()=>void inspect(candidate,installedCandidate)}><Icon name="shieldCheck"/><span>{t('Permissions')}</span><Icon name="chevronRight"/></button>
      <button className="orbit-row danger" disabled={changesBlocked} onClick={()=>changeActivation(installedCandidate,'delete')}><Icon name="minus"/>{t('Remove from scope')}</button>
    </div>:<Button className="primary" disabled={changesBlocked} onClick={()=>void inspect(candidate,installedPackage)}><Icon name="download"/>{installedPackage?t('Switch version'):t('Install')}</Button>)}
    {candidate.content==='rintawa.world-template@1'&&<Button className="primary" disabled={busy||!ready} onClick={()=>void createWorld(candidate)}><Icon name="plus"/>{t('Create World…')}</Button>}
    {applicationUpdate&&isApplication(candidate)&&scope==='host'&&!candidate.error&&domain.current&&<ApplicationUpdate key={candidate.digest} domain={domain.current} artifact={candidate} disabled={busy||!ready}/>}
    <details><summary>{t('Package details')}</summary>
      <code className="details-kind">{candidate.subject??kind(candidate)}</code>
      {installedPackage?.local&&<small>{t('Local build')}</small>}
      {previewFor(candidate)&&<PackageDetails key={candidate.digest} client={bridge.current} domain={domain.current} artifact={candidate}/>}
    </details>
    {!worldCopy&&<Button className="danger" disabled={busy||!ready} onClick={()=>setDeleting(candidate)}><Icon name="trash"/>{t('Remove from library')}</Button>}
   </aside>}</Dialog>
   </>}
  <footer className="packages-status" role="status"><span className={busy||scopePending?'working':''}/><p title={status}>{status}</p>{!ready&&!scopePending&&!busy&&readError===accessRequired&&<Button disabled={busy} onClick={()=>void allow()}>{t('Allow access')}</Button>}</footer>
  {dragging&&<div className="package-drop-hint"><Icon name="plus" size={36}/><h2>{t('Drop RTW packages to import')}</h2></div>}
  {plan && <DependencyReview title={plan.scope==='host'?t('General'):worlds.find(world=>'world:'+world.worldId===plan.scope)?.title??t('World')} plan={plan.value} close={()=>setPlan(null)}
    retry={retryPlan} allow={hub.error==='permission'?()=>void requestHubAccess(bridge.current!,['http-request'])
     .catch(failure=>{if(mounted.current)setError(message(failure));}):undefined}
    accept={providers=>{
     setPlan(null);
     if(plan.value.separate)void review([],plan.scope,providers);
     else void review(plan.value.roots,plan.scope,providers,plan.source);
    }}/>}
  <Dialog open={!!deleting} title={t('Remove from library')} onClose={()=>setDeleting(null)}>
   {deleting && <><p>{deleting.name} · {versionLabel(deleting)}</p>
    <footer><Button onClick={()=>setDeleting(null)}>{t('Cancel')}</Button>
     <Button className="danger" disabled={busy||!ready} onClick={()=>void deleteArchive(deleting)}>{t('Remove from library')}</Button></footer></>}
  </Dialog>
  {warning&&<ActivationWarning warning={warning} blocked={warningBlocked} close={()=>setWarning(null)} accept={acceptWarning}/>}
  {setup && setupPlan && <Dialog open title={t('Required extensions')} onClose={()=>setSetup(null)}>
   <section className="dependency-review template-setup">
    <p>{t('To create a World from {name}, these builds must be active in General.',{name:setup.template.name})}</p>
    <div className="orbit-group">{setupPlan.pending.map(({digest,artifact,copies})=>{
     if(!artifact)return <div className="orbit-row dependency-issue" key={digest}>
      <Icon name="info"/><div>{t('This build is no longer in the local library.')}<code>{digest}</code></div>
     </div>;
     const icon=<PackageIcon digest={digest} size={46} client={bridge.current} domain={previewFor(artifact)}/>;
     if(setupPlan.install.length)return <div className="orbit-row" key={digest}>
      {icon}<div><strong>{artifact.name}</strong> <small title={digest}>{artifact.version}</small></div>
     </div>;
     return (copies.length?copies:[undefined]).map(copy=><button key={copy?.instanceId??digest} className="orbit-row"
       disabled={busy||!ready} onClick={()=>{setSetup(null);showInLibrary(artifact,'host',copy)}}>
       {icon}<div><strong>{artifact.name}{copy?.slot&&' · '+copy.slot}</strong>
        <small title={digest}> {artifact.version} · {fingerprint(digest)}</small>
        <small>{t(copies.length>1?'Enable exactly one copy of this build.':copy?'Enable':'Show in library')}</small>
       </div><Icon name="chevronRight"/>
      </button>);
    })}</div>
   </section>
   <footer><Button onClick={()=>setSetup(null)}>{t('Cancel')}</Button>
    {!!setupPlan.install.length&&<Button className="primary" disabled={busy||unknown||!ready} onClick={()=>{
     setSetup(null);
     void review(setupPlan.install.map(artifact=>({artifact})),'host',undefined,{template:setup.template});
    }}>{t('Install in General')}</Button>}
   </footer>
  </Dialog>}
 </main>;
}
const root=document.getElementById('root')!;
createRoot(root).render(<NotificationProvider translate={t}><Packages hubView={root.dataset.view==='hub'}/></NotificationProvider>);
