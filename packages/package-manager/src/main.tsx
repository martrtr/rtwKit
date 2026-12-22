import {contracts,prepare,type Choice,type Plan,type Provider} from './dependencies';
import {DependencyReview} from './DependencyReview';
import {Hub} from './Hub';
import {useHub} from './useHub';
import { useExtensionUpdates } from './ExtensionUpdates';
import { hasInstallation } from './extension-updates';
import { ApplicationUpdate } from './ApplicationUpdate';
import { t, useLocale } from './i18n.ts';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Caller, type Client, type AssetRef, type ViewState } from '@rintawa/bridge';
import { DomainClient, DomainError, selectedDomain, observeResource, type Observation } from '@rintawa/domain';
import { NotificationProvider, Notice, AssetImage, Button, Dialog, Icon, Status, formatError, useFileDrop } from '@rintawa/ui';
import { Markdown, type Components } from '@rintawa/ui/markdown';
import { Logo } from '@rintawa/ui/logo';
import { ThreePane } from './ThreePane';
import { PackageIcon } from '@rintawa/ui/package-icon';
import { readInventory, type Artifact } from './inventory';
import { readScope, type Selection, type World, type BaselineStatus } from './scope';
import { domainRead } from './read';
import { templateMetadata, uploadPackage } from '@rintawa/ui/packages';
import '@rintawa/ui/style.css';
import './style.css';

type Row = {key:string;artifact:Artifact;versions:Artifact[];selection?:Selection};
type Tab = 'installed'|'library';
type Warning = {selection:Selection;action:'disable'|'delete'};
type Grant = {instanceId:string;componentId:string;granted:string[]};
type Info = {subject:string;version:string;components:{componentId:string;requested:string[]}[]};
type Requirement = {artifact:string;target:string;componentId:string};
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
function packageClient(api: DomainClient) {
  return { request: async (method: string, args: Record<string, unknown> = {}) => {
    if (!method.startsWith('packages.')) throw Error('Invalid transfer request');
    try { return await api.request(method.slice(9), args); }
    catch (failure) {
      if (failure instanceof DomainError) throw new BridgeError(failure.code, failure.outcome === 'not-started' ? 'not-started' : 'unknown');
      throw failure;
    }
  }};
}
function Packages({hubView}:{hubView:boolean}){
  useLocale();
 const bridge=useRef<Client|null>(null),domain=useRef<DomainClient|null>(null),mounted=useRef(true),uploadAbort=useRef<AbortController|null>(null),fileInput=useRef<HTMLInputElement>(null);
 const watch=useRef<Observation|null>(null),inventoryWatch=useRef<Observation|null>(null),scopeCache=useRef(new Map<string,Selection[]>()), scopeRef=useRef('host'), operation=useRef(false), generation=useRef(0);
 const rowElements=useRef(new Map<string,HTMLTableRowElement>());
 const [worlds,setWorlds]=useState<World[]>([]),[scope,setScope]=useState('host'),[artifacts,setArtifacts]=useState<Artifact[]>([]),[selections,setSelections]=useState<Selection[]>([]);
 const [worldCopy,setWorldCopy]=useState<boolean|null>(null),[busy,setBusy]=useState(true),[ready,setReady]=useState(false),[error,setError]=useState(''),[readError,setReadError]=useState(''),[notice,setNotice]=useState(''),[unknown,setUnknown]=useState(false),[missing,setMissing]=useState<Requirement[]>([]);
 const [scopePending,setScopePending]=useState(true),[libraryReady,setLibraryReady]=useState(false),[libraryError,setLibraryError]=useState(''),[warning,setWarning]=useState<Warning|null>(null);
 const [channel,setChannel]=useState('dev');
 const [applicationUpdate,setApplicationUpdate]=useState(false);
 const [plan,setPlan]=useState<{scope:string;value:Plan}|null>(null);
 const [deleting,setDeleting]=useState<Artifact|null>(null);
 const [baselineStatus,setBaselineStatus]=useState<BaselineStatus|null>(null);
 const [tab,setTab]=useState<Tab>('installed'),[search,setSearch]=useState(''),[filter,setFilter]=useState('all'),[selectedKey,setSelectedKey]=useState<string|null>(null),[chosenVersion,setChosenVersion]=useState<string|null>(null);
 const selectedWorld=worlds.find(world=>'world:'+world.worldId===scope);
 const scopeTitle=worldCopy?t('Current World'):scope==='host'?t('General'):selectedWorld?.title??t('World');
 const locked=worldCopy===true||!!selectedWorld&&(selectedWorld.active||selectedWorld.pendingActive!==null);
 const changesBlocked=busy||locked||unknown||!ready;
 const localBuilds=useRef<Record<string,string>>({});
 const readLocalBuilds=async(signal?:AbortSignal)=>{
  const client=bridge.current!;
  if(client.worldId!==null)return;
  try{
   const development=await selectedDomain(client,'rintawa.development','rintawa/development/v1');
   return await development?.request<Record<string,string>>('local-builds',{},signal)??{};
  }catch{ return localBuilds.current; } // The optional provider may be restarting.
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
   const {scopeId,listing,libraryKey,archive}=client.initialState;
   if(scopeId?.startsWith('world:')){scopeRef.current=scopeId;setScope(scopeId);}
   if(hubView){
    hub.setDetail(listing??null);
   }else if(client.worldId===null && libraryKey && archive){
    setTab('library');setSelectedKey(libraryKey);setChosenVersion(archive);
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
  if(operation.current||busy||unknown||target===scopeRef.current)return;
  scopeRef.current=target;setScope(target);setReady(false);setScopePending(true);setReadError('');setSelections(scopeCache.current.get(target)??[]);setSelectedKey(null);setChosenVersion(null);setNotice('');setSearch('');
  void reconcile().catch(()=>{});
 };
 useEffect(()=>{if(!notice||busy||unknown)return;const timer=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timer);},[notice,busy,unknown]);
 const changeTab=(value:Tab)=>{setTab(value);setSelectedKey(null);setChosenVersion(null);setSearch('');setFilter('all');};
 const catalog=useMemo(()=>{
  const byDigest=new Map<string,Artifact>(),bySubject=new Map<string,Artifact[]>(),grouped=new Map<string,Artifact[]>();
  const templates:Artifact[]=[], templateNames=new Set<string>(), duplicateNames=new Set<string>();
  for(const artifact of artifacts){
   byDigest.set(artifact.digest,artifact);
   if(artifact.content==='rintawa.world-template@1' && !artifact.error){
    if(templateNames.has(artifact.name))duplicateNames.add(artifact.name);
    templateNames.add(artifact.name);templates.push(artifact);continue;
   }
   if(isExtension(artifact)&&artifact.subject){const list=bySubject.get(artifact.subject)??[];list.push(artifact);bySubject.set(artifact.subject,list);}
   const key=isExtension(artifact)&&artifact.subject?'package:'+artifact.subject:artifact.digest;
   const list=grouped.get(key)??[];list.push(artifact);grouped.set(key,list);
  }
  return {byDigest,bySubject,grouped,templates,duplicateNames};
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
 const installedPackage=tab==='installed'?selected?.selection:selections.find(item=>item.slot===null&&item.subject===candidate?.subject);
 const selectRow=(key:string)=>{if(selected?.key===key)return;setSelectedKey(key);setChosenVersion(null);};
 const moveSelection=(event:KeyboardEvent<HTMLTableRowElement>,index:number)=>{
  if(busy||event.target!==event.currentTarget||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();const target=rows[event.key==='Home'?0:event.key==='End'?rows.length-1:Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowUp'?-1:1)))];
  if(target){selectRow(target.key);rowElements.current.get(target.key)?.focus();}
 };
 const mutate=async(method:string,args:Record<string,unknown>,label:string)=>{
  if(operation.current||!ready)return;
  const savedLabel=label;
  generation.current++;operation.current=true;setBusy(true);setError('');setNotice('');let saved=false;
  try{
   await domain.current!.request(method,args);saved=true;
   if(!mounted.current)return;
   setNotice(savedLabel);setReady(false);await reconcile();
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
 const review=async(choices:Choice[],target=scope,approved?:Provider[],fromHub=false)=>{
  if(!choices.length || !ready || worldCopy)return;
  const world=worlds.find(item=>'world:'+item.worldId===target);
  if(target!=='host' && (!world || world.active || world.pendingActive!==null)){
   setError(t('Stop this World before changing its extensions.'));
   return;
  }
  await read(async()=>{
   const api=domain.current!;
   const metadata=async(digest:string)=>contracts(await domainRead(api,'contracts',{digest}));
   if(!approved){
    const selected=fromHub?await domainRead<Selection[]>(api,'selections',{scopeId:target}):selections;
    if(fromHub){
     const artifact=choices[0].artifact;
     const copies=selected.filter(item=>item.subject===artifact.subject);
     const replacing=copies.find(item=>item.slot===null)??(copies.length===1?copies[0]:undefined);
     if(copies.length>1&&!replacing)throw Error(t('Select the instance in Installed to switch its version.'));
     if(replacing?.digest===artifact.digest){setNotice(t('This build is already installed.'));return;}
     choices=[{artifact,replacing}];
    }
    const value=await prepare(choices,selected,catalog.byDigest,metadata,hub.providers);
    if(value){setPlan({scope:target,value});return;}
   }else{
    for(const {artifact,listing,cached,contracts:expected} of approved){
     if(!cached && (!listing || !await hub.run(listing)))throw Error(t('Download failed'));
     const actual=await metadata(artifact.digest);
     if(JSON.stringify(expected)!==JSON.stringify(actual))throw Error(t('Mismatched build'));
    }
    choices=[...choices,...approved.map(({artifact})=>({artifact}))];
   }
   const rights=await domainRead<Grant[]>(api,'runtime-grants',{scopeId:target});
   const items=[];
   for(const {artifact,replacing} of choices){
    const info=await domainRead<Info>(api,'inspect',{digest:artifact.digest});
    if(info.subject!==(replacing?.subject??artifact.subject) || info.version!==artifact.version)throw Error(t('Mismatched build'));
    const components=info.components.map(c=>({...c,granted:rights.find(g=>g.instanceId===replacing?.instanceId && g.componentId===c.componentId)?.granted??[]}));
    items.push({subject:info.subject,version:info.version,artifact:artifact.digest,components,
     important:!!replacing?.important?.length,slot:replacing?.slot??null,
     previous:replacing?{instanceId:replacing.instanceId,artifact:replacing.digest,enabled:replacing.enabled}:null});
   }
   if(!mounted.current)return;
   try{
    const saved=await bridge.current!.request('ui.review-update',{scopeId:target,items});
    if(saved===null)throw Error(t('Update the Host shell to review permissions.'));
    if(saved!==true || !mounted.current)return;
    scopeRef.current=target;setScope(target);
    if(hubView)hub.setDetail(null);
    else{
     changeTab('installed');
     setSelectedKey(choices[0].replacing?.instanceId??(target==='host'?choices[0].artifact.subject:null));
    }
    setNotice(t('Selection saved.'));
   }finally{
    // Self-updates can replace this panel before the reply reaches it.
    if(mounted.current){setReady(false);await reconcile();}
   }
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
   if(mounted.current){changeTab('library');setNotice(files.length===1?t('Imported {name}.',{name:files[0].name}):t('Imported {count} packages.',{count:files.length}));}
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
 const createWorld=(artifact:Artifact)=>read(async()=>{
  const api=domain.current!;
  const {hostRequirements}=await templateMetadata<{hostRequirements:Requirement[]}>(packageClient(api),{digest:artifact.digest});
  const host=await domainRead<Selection[]>(api,'selections',{scopeId:'host'});
  const required=hostRequirements.filter(r=>!host.some(a=>a.enabled && a.digest===r.artifact));
  if(required.length){setMissing(required);return;}
  const deadline=Date.now()+3000;
  for(;;){
   try{await bridge.current!.request('ui.create-world',{template:artifact.digest});return;}
   catch(failure){
    if(!(failure instanceof BridgeError && failure.code==='limit-exceeded' && failure.outcome==='not-started' && Date.now()<deadline))throw failure;
    await new Promise(resolve=>setTimeout(resolve,100));
   }
  }
 });
 const openSibling=async(componentId:'hub'|'ui',state:ViewState)=>{
  const client=bridge.current;
  if(!client)return;
  try{
   const {principal}=await client.request('runtime-context.current') as {principal:Caller};
   await client.openView({instanceId:principal.instanceId,componentId},{state});
  }catch(failure){if(mounted.current)setError(message(failure));}
 };
 const showInLibrary=(item:Artifact,target=scope)=>{
  const libraryKey=isExtension(item)&&item.subject?'package:'+item.subject:item.digest;
  if(hubView){
   void openSibling('ui',{scopeId:target,libraryKey,archive:item.digest});
   return;
  }
  chooseScope(target);changeTab('library');setSelectedKey(libraryKey);setChosenVersion(item.digest);
 };
 const hub=useHub({client:bridge.current,api:worldCopy===false?domain.current:null,library:catalog.byDigest,selections,
  refresh:async()=>inventoryWatch.current?.refresh(),browse:hubView});
 const updates=useExtensionUpdates({
  client:bridge.current, api:!hubView&&worldCopy===false?domain.current:null, channel,
  scope, title:scopeTitle, installed:selections, library:catalog.byDigest, locked,
  disabled:busy||unknown||!ready,refresh:async()=>inventoryWatch.current?.refresh(),review,
 });
 const templateTitle=(a:Artifact)=>catalog.duplicateNames.has(a.name)?a.name+' · '+fingerprint(a.digest):a.name;
 const browse=()=>{changeTab('library');setFilter('Extension');};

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
 return <main className={'packages'+(dragging?' is-dragging':'')} {...dropProps}>
  <header className="packages-toolbar"><h1>{hubView?'RTW Hub':t('Packages')}</h1>{!hubView&&worldCopy===false&&<div className="toolbar-actions">
   {updates.toolbar}
   <Button className="primary" disabled={busy||!ready} onClick={()=>fileInput.current?.click()}><Icon name="plus" size={16}/>{t('Import')}</Button><input ref={fileInput} type="file" hidden multiple accept=".rtw" aria-label={t('Import RTW')} disabled={busy||!ready} onChange={event=>{const files=[...(event.currentTarget.files??[])];event.currentTarget.value='';void importFiles(files);}}/></div>}</header>
  {error&&<Notice level="error" message={t(error)} />}{readError&&<div className="packages-error" role="alert"><span>{formatError(readError, undefined, t)}</span><button aria-label={t('Dismiss error')} onClick={()=>setReadError('')}><Icon name="close" size={15}/></button></div>}
  {worldCopy===null?<div className="packages-empty packages-loading"><p>{scopePending||busy? t('Loading packages…') : t('Package configuration unavailable')}</p></div>:hubView?
    (worldCopy?<div className="packages-empty"><p>{t('Open Hub in General.')}</p></div>:
    domain.current && bridge.current && <Hub client={bridge.current} api={domain.current} hub={hub} scope={scope} worlds={worlds} disabled={busy||unknown||!ready}
      remove={setDeleting} createWorld={createWorld}
      install={(artifact,target)=>void review([{artifact}],target,undefined,true)}
      library={showInLibrary}/>)
    :<ThreePane key={worldCopy?'world':'host'} left={worldCopy?null:<aside className="scope-panel" aria-label={t('Installation targets')}><button data-scope="host" className={scope==='host'?'active':''} aria-current={scope==='host'?'page':undefined} disabled={busy||unknown} onClick={()=>chooseScope('host')}><Logo className="scope-icon" /><span>{t('General')}</span></button><div className="scope-worlds">{worlds.map(world=><button key={world.worldId} data-scope={'world:'+world.worldId} title={world.title} className={scope==='world:'+world.worldId?'active':''} aria-current={scope==='world:'+world.worldId?'page':undefined} disabled={busy||unknown} onClick={()=>chooseScope('world:'+world.worldId)}>{bridge.current?<AssetImage client={bridge.current} reference={world.cover} alt="" className="scope-icon" viewable={false} fallback={<Icon name="world" size={20}/>}/>:<Icon name="world" size={20}/>}<span>{world.title}</span></button>)}{!worlds.length&&<p>{t('No Worlds yet')}</p>}</div>
      {!!catalog.templates.length&&<section className="scope-templates">
       <h3>{t('World templates')}</h3>
       {catalog.templates.map(a=><div key={a.digest}>
        <button data-template={a.digest} title={t('Create World…')+' · '+templateTitle(a)} disabled={busy||!ready} onClick={()=>void createWorld(a)}>
         <Icon name="plus" size={18}/><span>{templateTitle(a)}</span>
        </button>
        <button disabled={busy||!ready} title={t('Remove from library')} aria-label={t('Remove from library')+' · '+templateTitle(a)} onClick={()=>setDeleting(a)}><Icon name="trash" size={14}/></button>
       </div>)}
      </section>}
     </aside>} center={<section className="package-browser">{!worldCopy&&<select className="mobile-scope" aria-label={t('Package scope')} value={scope} disabled={busy||unknown} onChange={event=>{
       const item=catalog.templates.find(a=>a.digest===event.target.value);
       if(item)void createWorld(item);else chooseScope(event.target.value);
      }}><option value="host">{t('General')}</option>{worlds.map(world=><option key={world.worldId} value={'world:'+world.worldId}>{world.title}</option>)}
      {!!catalog.templates.length&&<optgroup label={t('World templates')}>{catalog.templates.map(a=>
       <option key={a.digest} value={a.digest} disabled={!ready}>{t('Create World…')} · {templateTitle(a)}</option>)}</optgroup>}
     </select>}
    <div className="package-tabs" role="tablist" aria-label={t('Package lists')}><button role="tab" aria-selected={tab==='installed'} onClick={()=>changeTab('installed')}>{t('Installed')} <span>{selections.length}</span></button>{!worldCopy&&<button role="tab" aria-selected={tab==='library'} onClick={()=>changeTab('library')}>{t('Local library')} <span>{groups.length}</span></button>}</div>
    <div className="package-filters"><label className="package-search"><Icon name="search" size={16}/><input aria-label={t('Search packages')} placeholder={t('Search packages…')} value={search} onChange={event=>setSearch(event.target.value)}/>{search&&<button aria-label={t('Clear search')} onClick={()=>setSearch('')}><Icon name="close" size={14}/></button>}</label>{tab==='library'&&<select aria-label={t('Package type')} value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">{t('All types')}</option><option value="Extension">{t('Extensions')}</option><option value="Application">{t('Application')}</option><option value="Other">{t('Other')}</option><option value="Unreadable">{t('Unreadable')}</option></select>}</div>
    {scope==='host'&&baselineStatus&&<div className="scope-lock" role="status"><span>{baselineMessage()}</span>{baselineStatus.restartToken&&<Button disabled={busy||!ready} onClick={()=>void mutate('confirm-baseline-restart',{token:baselineStatus.restartToken},t('Applying the confirmed change.'))}>{t('Stop and restart affected services')}</Button>}</div>}
    {tab==='library'&&libraryError&&<div className="scope-lock">{t(libraryError)}</div>}
    {locked&&<div className="scope-lock"><Icon name="power" size={14}/>{t('Stop this World before changing its extensions.')}</div>}
    <div className="package-table-scroll"><table className="package-table" role="grid" aria-label={tab==='installed'? t('Installed extensions') : t('Local package library')}><thead><tr><th>{t('Name')}</th><th>{t('Version')}</th><th>{tab==='installed'?t('Status'):t('Type')}</th></tr></thead><tbody>{rows.map((row,index)=><tr key={row.key} ref={element=>{if(element)rowElements.current.set(row.key,element);else rowElements.current.delete(row.key);}} data-package-key={row.key} data-archive-digests={row.versions.map(item=>item.digest).join(' ')} aria-selected={selected?.key===row.key} tabIndex={selected?.key===row.key?0:-1} className={selected?.key===row.key?'selected':''} onClick={()=>{if(!busy)selectRow(row.key);}} onKeyDown={event=>moveSelection(event,index)}>
<td><span className="package-name"><PackageIcon key={row.artifact.digest} digest={row.artifact.digest} size={24} client={bridge.current} domain={previewFor(row.artifact)}/><span>{row.artifact.name}{row.selection?.slot&&<small> · {row.selection.slot}</small>}</span>{row.selection?.local&&<span className="important-tag">{t('Local build')}</span>}{row.selection?.important?.length?<span className="important-tag" title={row.selection.important.map(role => t(role)).join(', ')}>{t('Important')}</span>:null}{row.artifact.error&&<span className="row-error" title={row.artifact.error}>!</span>}</span></td><td className="package-version">{row.artifact.version??(isApplication(row.artifact)?fingerprint(row.artifact.digest):'—')}{tab==='installed'&&row.selection&&updates.badge(row.selection)}{row.versions.length>1&&<small> {row.versions.length} {t('builds')}</small>}</td><td><span className={'package-state'+(row.selection?.enabled?' enabled':'')}>{tab==='installed'?(row.selection?.enabled? t('Enabled') : t('Disabled')):t(kind(row.artifact))}</span></td></tr>)}</tbody></table>
     {!rows.length&&<div className="packages-empty">{(tab==='installed'?scopePending:!libraryReady&&!libraryError)?<p>{t('Loading packages…')}</p>:<><Icon name={tab==='installed'?'grid':'search'} size={32}/><h3>{t(search||filter!=='all'?'No matching packages':tab==='installed'?'No extensions installed':'The library is empty')}</h3><p>{search||filter!=='all'?t('Try a different name, version or type.'):tab==='installed'?t('Add an extension to {scope}.',{scope:scopeTitle}):t('Import an RTW file or drop it here.')}</p>{!worldCopy&&!search&&filter==='all'&&tab==='installed'&&<Button disabled={busy||!ready} onClick={browse}>{t('Browse local library')}</Button>}</>}</div>}
    </div>

   </section>} right={<aside className="package-details" aria-label={t('Selected package')}>{candidate?<><div className="details-icon"><PackageIcon key={candidate.digest} digest={candidate.digest} size={40} previewName={candidate.name} client={bridge.current} domain={previewFor(candidate)}/></div><h2>{candidate.name}</h2>{installedPackage?.important?.length?<span className="important-tag" title={installedPackage.important.map(role => t(role)).join(', ')}>{t('Important')}</span>:null}<code className="details-kind">{candidate.subject??kind(candidate)}</code>
    {selected!.versions.length>1?<label className="version-picker">{t('Version')}<select aria-label={t('Package version')} value={candidate.digest} disabled={busy} onChange={event=>setChosenVersion(event.target.value)}>{selected!.versions.map(item=><option key={item.digest} value={item.digest}>{versionLabel(item)}</option>)}</select></label>:<p className="single-version">{candidate.version??(isApplication(candidate)?fingerprint(candidate.digest):t('Unversioned archive'))}</p>}
    {isExtension(candidate)&&candidate.subject&&hub.items.filter(item=>item.compatible&&item.row.subject===candidate.subject).map(({row})=>
      <Button key={row.id} title={row.file.digest} onClick={()=>void openSibling('hub',{scopeId:scope,listing:row.id})}>
        Hub · {row.id} · {row.card.version} · {fingerprint(row.file.digest)}
      </Button>)}
    {candidate.error&&<Status error>{t(candidate.error)}</Status>}

    <div className="details-actions">{isExtension(candidate)&&!candidate.error&&(installedCandidate?<><Button disabled={changesBlocked} onClick={()=>void inspect(candidate,installedCandidate)}>{t('Permissions')}</Button><Button disabled={changesBlocked} onClick={()=>changeActivation(installedCandidate,installedCandidate.enabled?'disable':'enable')}>{installedCandidate.enabled?t('Disable'):t('Enable')}</Button><Button className="danger" title={t('Remove from this scope; archive and saved data are kept')} disabled={changesBlocked} onClick={()=>changeActivation(installedCandidate,'delete')}>{t('Delete')}</Button></>:<Button className="primary" disabled={changesBlocked} onClick={()=>void inspect(candidate,installedPackage)}>{installedPackage?t('Switch version'):t('Install')}</Button>)}
    {tab==='library' && !candidate.error && <Button className="danger" disabled={busy||!ready} onClick={()=>setDeleting(candidate)}>{t('Remove from library')}</Button>}
    {applicationUpdate&&isApplication(candidate)&&scope==='host'&&!candidate.error&&domain.current&&<ApplicationUpdate key={candidate.digest} domain={domain.current} artifact={candidate} disabled={busy||!ready}/>}
    {kind(candidate)==='Other'&&<p>{t('This package type cannot be installed here yet.')}</p>}
    </div>

    {previewFor(candidate)&&<PackageDetails key={candidate.digest} client={bridge.current} domain={domain.current} artifact={candidate}/>}

   </>:<div className="details-empty"><Icon name="grid" size={30}/><p>{t('Select a package to see its versions and actions.')}</p></div>}</aside>}/>}
  <footer className="packages-status" role="status"><span className={busy||scopePending?'working':''}/><p title={status}>{status}</p>{!ready&&!scopePending&&!busy&&readError===accessRequired&&<Button disabled={busy} onClick={()=>void allow()}>{t('Allow access')}</Button>}</footer>
  {dragging&&<div className="package-drop-hint"><Icon name="plus" size={36}/><h2>{t('Drop RTW packages to import')}</h2></div>}
  {plan && <DependencyReview title={plan.scope==='host'?t('General'):worlds.find(world=>'world:'+world.worldId===plan.scope)?.title??t('World')} plan={plan.value} close={()=>setPlan(null)}
    accept={providers=>{setPlan(null);void review(plan.value.roots,plan.scope,providers);}}/>}
  <Dialog open={!!deleting} title={t('Remove from library')} onClose={()=>setDeleting(null)}>
   {deleting && <><p>{deleting.name} · {versionLabel(deleting)}</p>
    <footer><Button onClick={()=>setDeleting(null)}>{t('Cancel')}</Button>
     <Button className="danger" disabled={busy||!ready} onClick={()=>void deleteArchive(deleting)}>{t('Remove from library')}</Button></footer></>}
  </Dialog>
  <Dialog open={!!warning} title={warning?.action==='delete'?t('Delete important extension'):t('Disable important extension')} onClose={()=>setWarning(null)}>{warning&&<>
   <h3>{warning.selection.name}</h3><p>{t('Important: {names}.', {names:warning.selection.important?.map(role => t(role)).join(', ') ?? ''})}</p><p>{t('This can immediately interrupt Rintawa or make its browser interface unavailable. Recovery may require the CLI.')}</p>
   <footer><Button onClick={()=>setWarning(null)}>{t('Cancel')}</Button><Button className="danger" disabled={changesBlocked} onClick={acceptWarning}>{warning.action==='delete'?t('Delete anyway'):t('Disable anyway')}</Button></footer>
  </>}</Dialog>
  <Dialog open={!!missing.length} title={t('Required Host components')} onClose={()=>setMissing([])}>
   <p>{t('This template requires an exact build in General. Switch to it or enable it before creating the World.')}</p>
   {missing.map(r=>{
    const local=catalog.byDigest.get(r.artifact);
    return <p key={r.target+'/'+r.componentId+'/'+r.artifact}>
     <strong>{local?.name??r.target}</strong> · {r.componentId} · <code title={r.artifact}>{fingerprint(r.artifact)}</code>{' '}
     {local && !local.error && <Button onClick={()=>{setMissing([]);showInLibrary(local,'host');}}>{t('Show in library')}</Button>}
    </p>;
   })}
   <footer><Button onClick={()=>setMissing([])}>{t('Close')}</Button></footer>
  </Dialog>
 </main>;
}
const root=document.getElementById('root')!;
createRoot(root).render(<NotificationProvider translate={t}><Packages hubView={root.dataset.view==='hub'}/></NotificationProvider>);
