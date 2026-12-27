import {indexOffers, selectOffer} from '@rintawa/ui/offers';
import {parseThemePreference} from '@rintawa/bridge';
import {cacheAction,cached} from './cache';
import {CacheDialog} from './CacheDialog';
import {useWorldPanels} from './useWorldPanels';
import {StageDrawer,TitleImage,useNotify} from '@rintawa/ui';
import {ProfileAccess} from './ProfileAccess';
import {useExtensions,rendererSetting,readRenderer} from './Extensions';
import {type ViewContribution,contributionLabel,contributionMatches,searchTerms,collectViews} from '@rintawa/ui/contributions';
import {loadProfile, readProfile,profileRequests,grantInstalled} from './profile';
import {ProfileForm} from './ProfileForm';
import {Welcome,Planet} from './Welcome';
import { ImageViewerPopup, type ViewerImage } from './ImageViewer';
import { UpdateIndicator } from './UpdateIndicator';
import { LaunchControls } from './LaunchControls';
import { Secrets } from './Secrets';
import { type TouchEvent as ReactTouchEvent, useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { dismissLayer, viewState, BridgeError, RootBridge, resolveView, setActiveLocaleScope, setLocalePreference, normalizeLocale, type Caller, type View, type ViewState, type RestoreKey, type PermissionReview, type AssetRef } from '@rintawa/bridge';
import { observeResource, type Observation } from '@rintawa/domain';
import { FileInput, IMAGE_TYPES, AssetImage, uploadImage, MAX_PREVIEW_BYTES, Button, Dialog, Icon, Input, Notice, Status, formatError, userError } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import { WorldActions } from './WorldActions';
import { WorldDetails, type World } from './WorldSettings';
import { Surface, ViewDialog } from './Surface';
import { exactDialog, navigationPlan, worldPresentation, resolveDialog, selectedView, type DialogPresentation } from './presentation';

import { creationAccess, type CreationPermission, type TemplateComponent } from './creation-access';
import { TemplatePicker } from './TemplatePicker';
import { createWorldOnce, findCreatedWorld,type Template } from './world-creation';
import { inspectUpdate, UpdatePermissions, type UpdateReview } from './UpdatePermissions';
import { Permissions, permissionLabels } from './Permissions';
import { templateMetadata, uploadPackage } from '@rintawa/ui/packages';
import {materialPalette,isMaterial,orbit} from '@rintawa/ui/material';
import { systemPalette, readMaterial, readThemePreference, writeThemePreference } from './theme-preference';
import { cssSnippetIntent } from './css-snippets';
import { bindHomeTheme } from './home-theme';
import { PanelLabel } from './PanelLabel';

type TemplateProfile = {artifact:string;componentId:string;slot:string;defaultSlot:boolean;subject:string};
type TemplateInfo = { cover?:AssetRef|null; components: (TemplateComponent & {defaultSlot:boolean;enabled:boolean})[]; requestedGrants: { slot: string; componentId: string; permission: string }[]; hostRequirements: { artifact: string; componentId: string; target: string }[] };
// RootBridge.connect() replaces the address with / during authentication.
// Remember the runtime-issued shell ID before that happens.
const loadedShell = location.pathname.match(/^\/shell\/([^/]+)\//)?.[1];
const SETTINGS_RENDERER = 'rintawa.ui.settings.renderer';
const errorText = (error: unknown) => userError(error);
async function readHost(bridge: RootBridge, method: string, args: Record<string, unknown> = {}): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try { return await bridge.client.request(method, args); }
    catch (error) {
      if (attempt >= 5 || !(error instanceof BridgeError) || !['unavailable', 'limit-exceeded'].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  }
}
export function App({ bridge, disconnected, reconnecting, onReconnect }: { bridge: RootBridge; disconnected: boolean; reconnecting: boolean; onReconnect: () => void }) {
  const notify=useNotify();
  const [cacheLimit,reviewCache]=useState('');
  const bridgeRef = useRef(bridge); bridgeRef.current = bridge;
  const [worlds, setWorlds] = useState<World[]>([]); const [views, setViews] = useState<View[]>([]); const [selectedWorld, setSelectedWorld] = useState<string | null>(null);
  const [setup,welcome]=useState(false);
  const extensions=useExtensions(views);
  const [renderer,chooseRenderer]=useState(readRenderer);
  const custom=selectOffer(extensions.themes,renderer);
  const rendererRef=useRef(custom);rendererRef.current=custom;
  const choicesRef=useRef(extensions.themes);choicesRef.current=extensions.themes;
  const [profile,updateProfile]=useState(loadProfile);
  const [editProfile,showProfile]=useState(false);
  const profileReply=useRef<((value:ReturnType<typeof loadProfile>)=>void)|null>(null);
  function closeProfile(){
    showProfile(false);
    profileReply.current?.(loadProfile());
    profileReply.current=null;
  }
  const routing=useRef({sections:extensions.sections,views});
  routing.current={sections:extensions.sections,views};
  const finishSetup=()=>{welcome(false);try{localStorage.setItem('rintawa.ui.welcome','done')}catch{}};
  const [reviewDelete,deletePrompt]=useState<World|null>(null);
  const [editingId,editWorld]=useState<string|null>(null);

  const [destination,navigate]=useState<{key:RestoreKey;activation:string;state?:ViewState}|null>(null);
  const [creationProfiles,profileOptions]=useState<TemplateProfile[]>([]);

  const locale = useLocale(selectedWorld);
  useLocale();
  const tr = (english: string, params?: Record<string, string | number>) => t(english, params, locale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useLayoutEffect(() => { setActiveLocaleScope(selectedWorld); }, [selectedWorld]);
  const [baseTheme, setTheme] = useState(readThemePreference);
  const [sceneColor,setSceneColor]=useState<string|null>(null);
  const [system,setSystem]=useState(systemPalette);
  useEffect(()=>{
    const refresh=()=>setSystem(systemPalette());
    let disposed=false, pending=false, last:string|null=null;
    async function followDesktop(){
      if(disposed||document.hidden||pending)return;
      pending=true;
      try{
        const value=await bridge.client.request('ui.desktop.colors') as string|null;
        if(disposed||value===last)return;
        last=value;
        Object.assign(window,{rtwPalette:value?.split(',').map(c=>'#'+c)});
        refresh();
      }catch{/* The runtime can be restarting. */}
      finally{pending=false}
    }
    refresh();
    window.addEventListener('rtw-palette',refresh);
    const linux=/Linux/.test(navigator.userAgent)&&!/Android/.test(navigator.userAgent);
    const timer=linux?window.setInterval(followDesktop,2000):undefined;
    if(linux){
      void followDesktop();
      document.addEventListener('visibilitychange',followDesktop);
    }
    return ()=>{
      disposed=true;
      clearInterval(timer);
      window.removeEventListener('rtw-palette',refresh);
      document.removeEventListener('visibilitychange',followDesktop);
    };
  },[bridge]);
  const theme=useMemo(()=>{
    const customTheme=parseThemePreference(custom?.theme);
    if(customTheme)return customTheme;
    const material=readMaterial();
    if(!sceneColor&&!material.system)return baseTheme;
    const source=sceneColor?{seed:sceneColor,style:material.style}:material;
    return {...baseTheme,palette:{...baseTheme.palette,...materialPalette(baseTheme.mode,source,system)}};
  },[baseTheme,custom?.theme,sceneColor,system]);
  const [viewer,setViewer]=useState<ViewerImage|null>(null);
  const [coverPreview,setCoverPreview]=useState('');
  useEffect(()=>bridge.onImagePreview((preview,source)=>setViewer(current=>current??{preview,source})),[bridge]);
  useEffect(()=>{if(disconnected)setViewer(null);},[disconnected,bridge]);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  useEffect(()=>{if(!coverFile||!IMAGE_TYPES.includes(coverFile.type)||coverFile.size>MAX_PREVIEW_BYTES){setCoverPreview('');return;}const url=URL.createObjectURL(coverFile);setCoverPreview(url);return()=>URL.revokeObjectURL(url);},[coverFile]);
  const [description,describe]=useState('');
  const [searching,setSearching]=useState(false);
  const [query,setQuery]=useState('');
  useEffect(()=>{
    const find=(event:KeyboardEvent)=>{
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!selectedWorld&&!setup&&!document.querySelector('dialog:modal')){
        event.preventDefault();setQuery('');setSearching(true);
      }
    };
    window.addEventListener('keydown',find);
    return ()=>window.removeEventListener('keydown',find);
  },[setup,selectedWorld]);
  const [templates, setTemplates] = useState<Template[]>([]); const [template, setTemplate] = useState(''); const [templateInfo, setTemplateInfo] = useState<TemplateInfo | null>(null); const [approved, setApproved] = useState(false);
  const [entryByWorld, setEntryByWorld] = useState(new Map<string, { instanceId: string; componentId: string } | null>());
  const selectedRef = useRef(selectedWorld);
  const fileInput = useRef<HTMLInputElement>(null); const uploadAbort = useRef<AbortController | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false); const [uploadProgress, setUploadProgress] = useState('');
  useEffect(() => () => uploadAbort.current?.abort(), []);
  const chooserPending = useRef(false);
  const [createOpen, setCreateOpen] = useState(false); const [worldName, setWorldName] = useState('');
  const pendingCreation = useRef<{worldId:string;title:string;description:string;cover:AssetRef|null|undefined;profiles:TemplateProfile[]}|null>(null);
  const creationInFlight = useRef(false);
  const [creationUnconfirmed,setCreationUnconfirmed] = useState(false);
  const [creationPermissions,setCreationPermissions]=useState<CreationPermission[]>([]);const [accessReady,setAccessReady]=useState(false);
  const [readError, setReadError] = useState<unknown>(null);
  const [permissionRequest, setPermissionRequest] = useState<{ view: View; request: PermissionReview; lifetime: AbortSignal } | null>(null);
  const [secretDialog, setSecretDialog] = useState<{reference?:string}|null>(null);
  const [updateReview,setUpdateReview]=useState<UpdateReview|null>(null);
  const consentPending = useRef(false);
  const applyingUpdate = useRef(false);
  useEffect(()=>bridge.onSecretPromptEnded(reference=>setSecretDialog(current=>{if(current?.reference===reference){consentPending.current=false;return null;}return current;})),[bridge]);
  useEffect(() => bridge.onSecretPrompt(reference => { if(consentPending.current)return false;consentPending.current=true;setSecretDialog({reference});return true; }), [bridge]);
  const closePermissions = useCallback(() => { setPermissionRequest(null); consentPending.current = false; }, []);
  useEffect(() => bridge.onPermissionRequest((view, request, lifetime) => {
    if (consentPending.current) return false;
    consentPending.current = true; setPermissionRequest({ view, request, lifetime }); return true;
  }), [bridge]);
  useLayoutEffect(() => {
    const signal = permissionRequest?.lifetime;
    if (!signal) return;
    if (signal.aborted) return closePermissions();
    signal.addEventListener('abort', closePermissions, { once: true });
    return () => signal.removeEventListener('abort', closePermissions);
  }, [permissionRequest, closePermissions]);
  const [viewDialog,setViewDialogState]=useState<DialogPresentation|null>(null);
  const dialogRef=useRef<DialogPresentation|null>(null);
  const setViewDialog=useCallback((value:DialogPresentation|null)=>{dialogRef.current=value;setViewDialogState(value);},[]);
  const [scopePicker,pickScope]=useState<string|null>(null);
  const [scoped,showScoped]=useState<{worldId:string;state:ViewState}|null>(null);
  const [homePresentation,setHomePresentation]=useState<{key:RestoreKey;activation:string;state?:ViewState}|null>(null);
  const activeHomeApp=homePresentation?resolveView(homePresentation.key,views):null;
  const inManage=useRef(false);
  inManage.current=selectedWorld===null&&!!activeHomeApp?.provides.some(p=>p.id===SETTINGS_RENDERER&&p.selected);

  const [notice, setNotice] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false); const initialized=useRef(false);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const lastActiveWorlds = useRef(new Set<string>()); const catalogRefreshUntil = useRef(0);
  const catalogWatch=useRef<Observation|null>(null),catalogValue=useRef<{catalog:View[];worlds:World[]}|null>(null);
  useEffect(()=>{
    const watch=observeResource({client:bridge.client,
      interval: import.meta.env.VITE_RTWKIT_WATCH === '1' ? 1000 : 5000,
      read:async()=>({catalog:await bridge.list(),worlds:await readHost(bridge,'world-sessions.list-worlds') as World[],initialState:initialized.current?undefined:await bridge.client.getState()}),
      apply:value=>{
        const shell=selectedView(value.catalog,null,'rintawa.host.shell');
        if (!applyingUpdate.current && loadedShell && shell && shell.id !== loadedShell) {
          location.replace('/');
          return;
        }
        if(!initialized.current){
          const id=value.initialState?.selectedWorld;
          const selected=value.worlds.some(world=>world.worldId===id)?id!:null;
          selectedRef.current=selected;setSelectedWorld(selected);
          initialized.current=true;setLoaded(true);
          try{if(!value.worlds.length&&!localStorage.getItem('rintawa.ui.welcome'))welcome(true);}catch{}
        }
        if(value.worlds.some(world=>world.active&&!lastActiveWorlds.current.has(world.worldId)))catalogRefreshUntil.current=Date.now()+3000;
        lastActiveWorlds.current=new Set(value.worlds.filter(world=>world.active).map(world=>world.worldId));
        catalogValue.current=value;setViews(value.catalog);setWorlds(value.worlds);setReadError(null);
      },failed:error=>setReadError(error)});
    catalogWatch.current=watch;return()=>{watch.close();catalogWatch.current=null;};
  },[bridge]);
  const refresh=useCallback(async()=>{await catalogWatch.current!.refresh();return catalogValue.current!;},[]);
  useLayoutEffect(() => { bridge.theme(theme); }, [bridge, theme]);
  useEffect(() => {
    setReadError(null);
    setError(current=>current===userError("channel-closed")||current===userError("unavailable")?"":current);
    return bridge.onDisconnect(() => {
      setSecretDialog(null);setPermissionRequest(null);consentPending.current=applyingUpdate.current;
      if(dialogRef.current?.target.kind==='view')setViewDialog(null);
      setViews([]);setReadError(null);
    });
  }, [bridge,setViewDialog]);
  useEffect(() => {
    if (!worlds.some(world => world.pendingActive !== null) && Date.now() >= catalogRefreshUntil.current) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { await refresh(); }
      catch (failure) {
        // Lifecycle work can delay the pump; view publication can follow activation.
        // Reconcile status/catalog through reads, never repeat set-active.
        if (!(failure instanceof BridgeError) || !['unavailable', 'limit-exceeded'].includes(failure.code)) {
          if (!cancelled) setError(errorText(failure));
          cancelled = true;
        }
      }
      finally { if (!cancelled && (worlds.some(world => world.pendingActive !== null) || Date.now() < catalogRefreshUntil.current)) timer = setTimeout(() => void poll(), 500); }
    };
    timer = setTimeout(() => void poll(), 500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [worlds, refresh]);
  // Serialize absolute preference writes; each queued closure captures its own World.
  const enqueue = useCallback((write: (client: RootBridge) => Promise<unknown>) => {
    const result = writes.current.then(() => write(bridgeRef.current));
    writes.current = result.catch(() => {});
    return result;
  }, []);
  const worldActive=worlds.some(world=>world.worldId===selectedWorld&&world.active&&world.pendingActive!==false);
  function present(view:View,state?:ViewState,sectionId?:string){
    if(view.worldId!==selectedRef.current)return;
    const route={key:view.restoreKey,activation:view.activation,state};
    if(view.worldId===null){
      const current=routing.current;
      const candidates=current.sections.filter(s=>s.view.id===view.id&&s.view.activation===view.activation
        &&(!sectionId||s.id===sectionId));
      const section=candidates.length===1?candidates[0]:null;
      const manage=selectedView(current.views,null,SETTINGS_RENDERER);
      if(section&&manage){
        const initial={...state,section:section.id};
        if(!viewState(initial)){setError(tr('View unavailable'));return}
        setHomePresentation({key:manage.restoreKey,activation:manage.activation,state:initial});
      }else setHomePresentation(route);
    }
    else navigate(route);
  }
  useEffect(()=>bridge.onOpenView((view,request)=>{
    if(view.worldId!==selectedRef.current)throw new BridgeError('unavailable','not-started');
    if(request.presentation==='dialog'){
      if(dialogRef.current||consentPending.current||chooserPending.current||document.querySelector('dialog:modal'))throw new BridgeError('limit-exceeded','not-started');
      return ()=>{
        if(view.worldId===selectedRef.current&&!dialogRef.current&&!consentPending.current&&!chooserPending.current&&!document.querySelector('dialog:modal'))setViewDialog(exactDialog(view,request.state));
      };
    }
    return ()=>{if(dialogRef.current?.target.kind==='view')setViewDialog(null);present(view,request.state)};
  }),[bridge,setViewDialog]);
  useEffect(() => {
    if (!createOpen || creationUnconfirmed || uploadBusy || templates.length) return;
    const controller = new AbortController();
    templateMetadata<Template[]>(bridge.client, 'catalog', controller.signal).then(catalog => {
      if (controller.signal.aborted) return;
      setTemplates(catalog);
    }).catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [bridge, createOpen, creationUnconfirmed, uploadBusy, templates.length]);
  useEffect(() => {
    setTemplateInfo(null); setApproved(false); setCreationPermissions([]);profileOptions([]);setAccessReady(false);
    if (!createOpen || creationUnconfirmed || uploadBusy || !template || template==='blank' || !templates.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    templateMetadata<TemplateInfo>(bridge.client, { digest: template }, signal).then(async info => {
      if (signal.aborted) return;
      const permissions = await creationAccess(bridge, info.components);
      if (signal.aborted) return;
      const requested:TemplateProfile[]=[];
      for(const component of info.components){
        if(signal.aborted)return;
        if(!component.enabled)continue;
        const access=await profileRequests(bridge.client,component.artifact);
        for(const componentId of access.components)requested.push({artifact:component.artifact,slot:component.slot,defaultSlot:component.defaultSlot,componentId,subject:component.packageId??component.slot});
      }
      if(signal.aborted)return;
      profileOptions(requested);setTemplateInfo(info); setCreationPermissions(permissions); setAccessReady(true);
    }).catch(error => { if (!signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [bridge, createOpen, template, creationUnconfirmed, uploadBusy, templates.length]);
  useEffect(() => {
    if (!selectedWorld) return;
    let cancelled = false; let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try { const value = await readHost(bridge, 'world-sessions.entry', { worldId: selectedWorld }); if (!cancelled) setEntryByWorld(previous => new Map(previous).set(selectedWorld, value as { instanceId: string; componentId: string } | null)); }
      catch (error) { if (!cancelled) { setReadError(error); if (error instanceof BridgeError && ['unavailable', 'limit-exceeded'].includes(error.code)) timer = setTimeout(() => void read(), 500); } }
    };
    void read(); return () => { cancelled = true; clearTimeout(timer); };
  }, [bridge, selectedWorld]);
  const action = async (work: () => Promise<unknown>) => { setBusy(true); setError(''); try { await work(); await refresh().catch(error => setReadError(error)); } catch (error) { setError(errorText(error)); } finally { setBusy(false); } };
  const selectWorld = (id: string | null) => {
    if (selectedRef.current === id) return;

    navigate(null);
    setViewDialog(null);
    selectedRef.current = id; setSelectedWorld(id);
    void enqueue(async client=>{
      for(let attempt=0;selectedRef.current===id;attempt++){
        try{return await client.client.setState({selectedWorld:id??''})}
        catch(error){
          if(attempt>=4||!(error instanceof BridgeError)||error.code!=='limit-exceeded')throw error;
          await new Promise(resolve=>setTimeout(resolve,100*(attempt+1)));
        }
      }
    }).catch(error => setError(t('Workspace selection save failed: {error}', {error:formatError(error, undefined, t)})));
  };
  const [coverRemoved,removeCover]=useState(false);
  const defaultCover=coverRemoved?null:templateInfo?.cover;
  function chooseTemplate(digest:string,catalog:Template[]){
    setTemplates(catalog);
    setTemplate(digest);
    setTemplateInfo(null);
    setAccessReady(false);
    setWorldName(catalog.find(row=>row.digest===digest)?.name??'');
    setCoverFile(null);
    removeCover(false);
    setApproved(false);
    setError('');
  }
  const importTemplate = async (file: File) => {
    uploadAbort.current?.abort();
    const abort = new AbortController(); uploadAbort.current = abort; setUploadBusy(true); setError(''); setUploadProgress('Uploading template…');
    try {
      const digest = await uploadPackage(bridge.client, file, abort.signal, percent => setUploadProgress(percent === 100 ? 'Checking package…' : `Uploading template… ${percent}%`));
      const catalog = await templateMetadata<Template[]>(bridge.client, 'catalog', abort.signal);
      const selected = catalog.find(row => row.digest === digest);
      if (!selected || selected.invalidReason) throw new Error(selected?.invalidReason ?? 'This RTW is not a World template.');
      if (!abort.signal.aborted) {
        chooseTemplate(digest,catalog);
      }
    } catch (failure) { if (!abort.signal.aborted) setError(errorText(failure)); }
    finally { if (uploadAbort.current === abort) { uploadAbort.current = null; setUploadBusy(false); setUploadProgress(''); } }
  };
  const openCreate = () => {
    if (chooserPending.current) return;
    chooserPending.current = true;
    if (!pendingCreation.current) {
      setTemplates([]);setTemplate('');describe('');setWorldName('');setCoverFile(null);
      setApproved(false); setTemplateInfo(null); setAccessReady(false); setError('');
    }
    setCreateOpen(true);
  };
  const closeCreate = () => {
    if (busy) return;
    uploadAbort.current?.abort(); uploadAbort.current = null; setUploadBusy(false); setUploadProgress('');
    chooserPending.current = false; setCreateOpen(false);
  };
  const removeWorld=async(id:string)=>{
    if(selectedRef.current===id)selectWorld(null);
    setEntryByWorld(previous=>{const next=new Map(previous);next.delete(id);return next});
  };
  const readWorlds = async () => await readHost(bridge,'world-sessions.list-worlds') as World[];
  const completeCreation = async (world: World, attempt: NonNullable<typeof pendingCreation.current>) => {
    // The durable World is known even if optional artwork or activation fails.
    pendingCreation.current=null;setCreationUnconfirmed(false);setCoverFile(null);
    setWorlds(rows=>[...rows.filter(row=>row.worldId!==world.worldId),world]);
    selectWorld(world.worldId);chooserPending.current=false;setCreateOpen(false);setWorldName('');
    let coverError='';
    // Template slot names are not instance IDs. Resolve each approved component
    // against the committed composition before starting the world.
    for(const grant of attempt.profiles){
      try{
        await grantInstalled(bridge.client,'world:'+world.worldId,
          {artifact:grant.artifact,subject:grant.subject,slot:grant.defaultSlot?null:grant.slot,previous:null},
          [{componentId:grant.componentId,enabled:true}]);
      }catch{notify?.({level:'error',message:tr('Could not save profile access.')})}
    }
    if(attempt.cover!==undefined||attempt.description||attempt.title!==world.title)try {
      const updated=await bridge.client.request('world-sessions.set-metadata',{worldId:world.worldId,title:attempt.title,description:attempt.description||world.description||null,cover:attempt.cover===undefined?world.cover??null:attempt.cover}) as World;
      setWorlds(rows=>rows.map(row=>row.worldId===world.worldId?updated:row));
    } catch(error) { coverError=t('World created; artwork could not be confirmed. {error}', {error:formatError(error, undefined, t)}); }
    if(!world.active&&!world.pendingActive)await setWorldActive(world);
    notify?.(coverError?{level:'error',message:coverError}:{level:'success',message:tr('World created')});
  };
  const createWorld = async () => {
    if(creationInFlight.current)return;
    creationInFlight.current=true;
    try { await action(async()=>{
      if(pendingCreation.current){
        const attempt=pendingCreation.current;
        const world=await findCreatedWorld(attempt.worldId,readWorlds);
        if(world)await completeCreation(world,attempt);
        else setError('Creation is not confirmed. Check again or close to review Worlds. Do not repeat the request.');
        return;
      }
      if(!worldName.trim()||new TextEncoder().encode(worldName.trim()).length>256)throw new Error('Enter a World name of up to 256 UTF-8 bytes.');
      if(template!=='blank' && (templateInfo?.requestedGrants.length||creationPermissions.length||creationProfiles.length) && !approved)throw new Error('Allow the listed permissions in this World');
      if(uploadBusy || !template || (template!=='blank'&&(!accessReady||!templateInfo)))throw new Error('Choose an installed template.');
      const cover=coverFile?await uploadImage(bridge.client,coverFile):coverRemoved?null:undefined;
      if(template==='blank'){
        // The empty-world operation allocates its own ID. Never retry an uncertain write.
        let world:World;
        try{world=await bridge.client.request('world-sessions.create',{}) as World}
        catch(failure){
          if(!(failure instanceof BridgeError&&failure.outcome==='not-started')){
            chooserPending.current=false;setCreateOpen(false);
            setNotice(tr('Any World created by the previous attempt remains in your Worlds.'));
            void refresh().catch(setReadError);
          }
          throw failure;
        }
        await completeCreation(world,{worldId:world.worldId,title:worldName.trim(),cover,description:description.trim(),profiles:[]});
        return;
      }
      const attempt={worldId:crypto.randomUUID(),title:worldName.trim(),cover,description:description.trim(),profiles:approved ? creationProfiles : []};
      pendingCreation.current=attempt;
      try {
        const world=await createWorldOnce(attempt.worldId,()=>bridge.client.request('world-sessions.create-from-template-with-permissions',{
          request:{worldId:attempt.worldId,digest:template,title:attempt.title,approveRuntimePermissions:approved,permissions:creationPermissions.map(({label:_,...permission})=>permission)}
        }) as Promise<World>,readWorlds);
        if(world)await completeCreation(world,attempt);
        else {setCreationUnconfirmed(true);setError('Creation is not confirmed. Check the saved World before starting another.');}
      } catch(error) {
        // The helper only propagates known not-started errors from admission.
        pendingCreation.current=null;setCreationUnconfirmed(false);throw error;
      }
    }); } finally { creationInFlight.current=false; }
  };
  const discardCreationReview = () => {
    if(busy)return;
    pendingCreation.current=null;setCreationUnconfirmed(false);setError('');setNotice('Any World created by the previous attempt remains in your Worlds.');
    setWorldName('');setCoverFile(null);setCreateOpen(false);chooserPending.current=false;
  };
  const setWorldActive = async (world: World) => {
    setError('');
    // Retain a reconciliation obligation even if the admission reply is lost.
    // A successful read replaces this local pending hint with authoritative state.
    setWorlds(rows => rows.map(row => row.worldId === world.worldId ? { ...row, pendingActive: !world.active } : row));
    try { await bridge.client.request('world-sessions.set-active', { worldId: world.worldId, active: !world.active }); }
    catch (error) {
      if (error instanceof BridgeError && error.outcome === 'unknown') setNotice('Checking World status…');
      else setError(errorText(error));
    }
    finally { void refresh().catch(error=>setReadError(error)); }
  };
  useEffect(()=>bridge.onIntent(async(method,args,source,visible)=>{
    const selectedTheme=rendererRef.current;
    const themed=selectedTheme?.home ? selectedTheme.view : undefined;
    const provides=(id:string)=>(id==='rintawa.ui.home.renderer'&&themed ? source.id===themed.id&&source.activation===themed.activation : source.provides.some(p=>p.id===id&&p.version===1&&p.selected));
    if(method==='ui.notice'){
      if(!visible()||typeof args.message!=='string'||args.message.length>4096||!['error','warning','info','success'].includes(String(args.level)))
        throw new BridgeError('invalid-request','not-started');
      notify?.({level:args.level as 'error'|'warning'|'success'|'info',message:source.title+' · '+args.message});
      return null;
    }
    if(method==='ui.cache.get'||method==='ui.cache.put'){
      if(typeof args.key!=='string'||!args.key||args.key.length>256)throw new BridgeError('invalid-request','not-started');
      if(method==='ui.cache.get')return cached(source.restoreKey,args.key);
      if(!(args.blob instanceof Blob)||!args.blob.size||args.blob.size>32*1024*1024)
        throw new BridgeError('invalid-request','not-started');
      return cached(source.restoreKey,args.key,args.blob);
    }
    if(method==='ui.cache.stats'||method==='ui.cache.manage'){
      if(!visible()||source.worldId!==null||!routing.current.sections.some(s=>s.view.id===source.id&&s.view.activation===source.activation))
        throw new BridgeError('permission-denied','not-started');
      const {state}=await cacheAction({kind:'stats'});
      if(method==='ui.cache.manage'&&visible())reviewCache(state.limit);
      const quota=await navigator.storage?.estimate().catch(()=>undefined);
      return {...state,quota:quota?.quota};
    }
    if(method==='ui.settings.scope'){
      if(!visible()||Object.keys(args).some(k=>k!=='offerId')||(args.offerId!==undefined&&typeof args.offerId!=='string'))
        throw new BridgeError('invalid-request','not-started');
      const candidates=routing.current.sections.filter(s=>s.view.id===source.id&&s.view.activation===source.activation
        &&(args.offerId===undefined||s.localId===args.offerId));
      const section=candidates.length===1?candidates[0]:null;
      if(source.worldId!==null){
        showScoped(null);
        if(selectedRef.current!==null)manage(selectedRef.current);
      }else if(section?.localId){
        pickScope(section.localId);
      }else throw new BridgeError('unavailable','not-started');
      return null;
    }
    if(method==='ui.profile.read')return readProfile(bridge.client,source,args);
    if(method==='ui.theme.list'&&source.worldId===null&&provides(SETTINGS_RENDERER)){
      return {systemPalette:systemPalette(),material:readMaterial(),selected:selectedTheme?.key??''};
    }
    if(method==='ui.theme.list'||method==='ui.theme.select'){
      if(source.worldId!==null||!provides('rintawa.ui.appearance'))throw new BridgeError('permission-denied','not-started');
      const items=choicesRef.current.map(item=>({id:item.key,label:contributionLabel(item)}));
      if(method==='ui.theme.list')return {items,selected:selectedTheme?.key??'',systemPalette:systemPalette(),material:readMaterial()};
      if(typeof args.id!=='string'||(args.id!==''&&!items.some(i=>i.id===args.id)))throw new BridgeError('invalid-request','not-started');
      localStorage.setItem(rendererSetting,args.id);chooseRenderer(args.id);return null;
    }
    if (method === 'ui.profile.snapshot' || method === 'ui.profile.setup' || method === 'ui.profile.edit' || method === 'ui.web-runtime.settings' || method === 'ui.web-runtime.apply') {
      if (source.worldId !== null || source.restoreKey.componentId !== 'settings')
        throw new BridgeError('permission-denied','not-started');
      const shell = await bridge.client.request('runtime-context.selected-providers', { id: 'rintawa.host.shell', version: 1 }) as Caller[];
      if (shell.length !== 1 || shell[0].instanceId !== source.restoreKey.instanceId)
        throw new BridgeError('permission-denied','not-started');
      if(method==='ui.profile.snapshot')return loadProfile();
      if(method==='ui.profile.edit'||method==='ui.profile.setup'){
        if(!visible()||profileReply.current||document.querySelector('dialog:modal'))throw new BridgeError('unavailable','not-started');
        if(method==='ui.profile.setup'){
          setHomePresentation(null);selectWorld(null);welcome(true);return null;
        }
        return new Promise(resolve=>{profileReply.current=resolve;showProfile(true)});
      }
      if (method === 'ui.web-runtime.settings') return bridge.client.request(method,args);

      const result = await bridge.client.request(method,args) as { changed: boolean; actualPort?: number; bootstrap?: string | null };
      if (!result.changed) return bridge.client.request('ui.web-runtime.settings');
      const {actualPort, bootstrap} = result;
      if (typeof actualPort !== 'number' || !Number.isInteger(actualPort) || actualPort < 1 || actualPort > 65535 ||
          (args.privateUrl ? typeof bootstrap !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(bootstrap) : bootstrap !== null))
        throw new BridgeError('protocol-error','unknown');
      const address = new URL(`http://127.0.0.1:${actualPort}/${bootstrap ? '#' + bootstrap : ''}`);
      if (address.origin === location.origin) {
        // A fragment-only navigation would leave the old browser bridge mounted.
        history.replaceState(null, '', address);
        location.reload();
      } else {
        location.replace(address);
      }
      return null;
    }
    if(method==='ui.review-update'){
      if(consentPending.current)throw new BridgeError('limit-exceeded','not-started');
      consentPending.current=true;
      try {
        const review=await inspectUpdate(bridge,source,args);
        const {promise,resolve}=Promise.withResolvers<boolean>();
        const cancel=()=>{if(!applyingUpdate.current)resolve(false)};
        const timer=setTimeout(cancel,100000);
        const unsubscribe=bridge.onDisconnect(cancel);
        setUpdateReview({...review,begin:()=>{applyingUpdate.current=true},decide:resolve});
        try {return await promise;}
        finally {clearTimeout(timer);unsubscribe();}
      } finally {applyingUpdate.current=false;setUpdateReview(null);consentPending.current=false;}
    }
    if(method==='ui.world-cover.set'){
      if(!source.worldId||source.worldId!==selectedRef.current||!source.launchable||Object.keys(args).join(',')!=='cover')throw new BridgeError('invalid-request','not-started');
      const catalog=await readHost(bridge,'world-sessions.list-worlds') as World[];
      const world=catalog.find(w=>w.worldId===source.worldId);if(!world)throw new BridgeError('invalid-request','not-started');
      await bridge.client.request('world-sessions.set-metadata',{worldId:world.worldId,title:world.title,description:world.description??null,cover:args.cover});
      await refresh();return null;
    }
    if(method==='ui.css-snippets'){
      if(source.worldId !== null || !provides('rintawa.ui.appearance')) throw new BridgeError('invalid-request','not-started');
      return cssSnippetIntent(args);
    }
    if(method==='ui.theme.preset'){
      if(source.worldId!==null||!provides(SETTINGS_RENDERER)||selectedTheme||typeof args.section!=='string'||typeof args.index!=='number'||!Number.isInteger(args.index))
        throw new BridgeError('permission-denied','not-started');
      const {items}=collectViews(indexOffers(await bridge.list(),null),'rintawa/ui/settings/sections/v1','title');
      const row=items.find(item=>item.id===args.section&&item.view.activation===args.activation&&item.view.worldId===null&&
        item.view.provides.some(p=>p.id==='rintawa.ui.appearance'&&p.version===1&&p.selected));
      const preset=row?.presets?.[args.index];
      const auto=!!row?.presets?.length&&args.index===-1&&args.preview==='system';
      if(!auto&&(!preset||JSON.stringify(preset)!==args.preview))throw new BridgeError('unavailable','not-started');
      if(!visible())throw new BridgeError('unavailable','not-started');
      const material={...readMaterial(),system:auto,seed:preset?.accent??orbit.seed};
      const {mode,design}=readThemePreference();
      const next=parseThemePreference({mode,palette:materialPalette(mode,material,systemPalette()),design});
      if(!next)throw new BridgeError('invalid-request','not-started');
      writeThemePreference(next,material);setTheme(next);return null;
    }
    if(method==='ui.theme.set'){
      if (source.worldId !== null || !provides('rintawa.ui.appearance') ||
          Object.keys(args).some(k=>!['theme','material'].includes(k))) throw new BridgeError('invalid-request', 'not-started');
      const theme = parseThemePreference(args.theme);
      if (!theme) throw new BridgeError('invalid-request', 'not-started');
      if(args.material!==undefined){
        if(!isMaterial(args.material))throw new BridgeError('invalid-request','not-started');
        Object.assign(theme.palette,materialPalette(theme.mode,args.material,systemPalette()));
      }
      writeThemePreference(theme,args.material);
      setTheme(theme); return null;
    }
    if(method==='ui.locale.set'){
      if(!provides('rintawa.ui.appearance')||Object.keys(args).join(',')!=='locale'||!(args.locale===null||typeof args.locale==='string'&&normalizeLocale(args.locale)===args.locale))throw new BridgeError('invalid-request','not-started');
      setLocalePreference(source.worldId,args.locale as ReturnType<typeof normalizeLocale>);return null;
    }
    if(method==='ui.create-world'){
      const homeRenderer=provides('rintawa.ui.home.renderer');
      // A section mounted by Manage is visible through its parent slot.
      const toolVisible=()=>source.launchable&&visible()&&selectedRef.current===null;
      const visibleTool=toolVisible();
      if(source.worldId!==null||(!homeRenderer&&!visibleTool)||Object.keys(args).some(key=>key!=='template')||(args.template!==undefined&&(typeof args.template!=='string'||!/^sha256:[0-9a-f]{64}$/.test(args.template))))throw new BridgeError('invalid-request','not-started');
      if(chooserPending.current)throw new BridgeError('limit-exceeded','not-started');
      chooserPending.current=true;
      try{
        if(typeof args.template==='string'){
          const catalog=await templateMetadata<Template[]>(bridge.client, 'catalog');
          if(!catalog.some(row=>row.digest===args.template&&!row.invalidReason))throw new BridgeError('invalid-request','not-started');
          if(!homeRenderer&&!toolVisible())throw new BridgeError('unavailable','not-started');
          chooseTemplate(args.template,catalog);
        } else {chooseTemplate('',[]);}
        describe('');
        setApproved(false);setTemplateInfo(null);setAccessReady(false);setCreateOpen(true);return null;
      }catch(error){chooserPending.current=false;throw error;}
    }
    if(source.worldId!==null||!provides('rintawa.ui.home.renderer'))throw new BridgeError('invalid-request','not-started');
    if(method==='ui.world-power'){
      const shell=selectedView(routing.current.views,null,'rintawa.host.shell');
      if(source.restoreKey.instanceId!==shell?.restoreKey.instanceId||source.restoreKey.componentId!=='home'
        ||typeof args.worldId!=='string'||typeof args.active!=='boolean')throw new BridgeError('invalid-request','not-started');
      const {worlds}=await refresh();
      const world=worlds.find(row=>row.worldId===args.worldId);
      if(!visible()||!world)throw new BridgeError('unavailable','not-started');
      if(world.pendingActive===null&&world.active!==args.active)await setWorldActive(world);
      return null;
    }
    if(['ui.open-world','ui.configure-world','ui.review-delete-world'].includes(method)&&Object.keys(args).join(',')==='worldId'&&typeof args.worldId==='string'){
      const {worlds}=await refresh();
      if(!worlds.some(world=>world.worldId===args.worldId))throw new BridgeError('invalid-request','not-started');
      if(method==='ui.review-delete-world'){deletePrompt(worlds.find(w=>w.worldId===args.worldId)!);return null;}
      const world=worlds.find(w=>w.worldId===args.worldId)!;
      if(method==='ui.configure-world'){
        if(!visible())return null;
        // Only an explicit selection inside Manage opens the metadata editor.
        if(inManage.current)editWorld(world.worldId);
        else manage(world.worldId);
        return null;
      }
      selectWorld(world.worldId);
      if(!world.active&&world.pendingActive===null)await setWorldActive(world);
      return null;
    }
    throw new BridgeError('invalid-request','not-started');
  }),[bridge,refresh,notify]);
  const selected = worlds.find(world => world.worldId === selectedWorld);
  const scopedWorld=worlds.find(world=>world.worldId===scoped?.worldId&&world.active&&world.pendingActive!==false);
  const managed=worlds.find(world=>world.worldId===editingId);
  const savedWorld=(updated:World)=>{
    setWorlds(rows=>rows.map(row=>row.worldId===updated.worldId?updated:row));
    void refresh().catch(setReadError);
  };
  const entry=selectedWorld?entryByWorld.get(selectedWorld):undefined;
  const {sections,current,state}=worldPresentation(views,selectedWorld,worldActive,entry,destination);
  const navigation = useMemo(() => navigationPlan(selectedWorld), [selectedWorld]);
  const byView = useMemo(() => navigation(views), [navigation,views]);
  const panelTitle = (view: View | null) => {
    const src = view && byView.get(view.id)?.titleImage;
    return view && src ? <TitleImage src={src} label={tr(view.title)}/> : undefined;
  };
  const immersive=!!current && byView.get(current.id)?.presentation==='stage';
  const tools=sections.map(view=>({view,nav:byView.get(view.id)??null})).sort((a,b)=>(a.nav?.order??1001)-(b.nav?.order??1001));
  const homeRenderer = custom?.home ? custom.view : selectedView(views, null, 'rintawa.ui.home.renderer');
  const home = selectedWorld === null;
  const ready=loaded;
  const homeApps = views.filter(view => view.worldId === null && view.launchable);
  const primary=extensions.navigation.filter(item=>!item.view.provides.some(p=>p.id===SETTINGS_RENDERER&&!p.selected));
  const extra=homeApps.filter(view=>![...primary,...extensions.sections].some(item=>item.view.id===view.id));
  const openApp=(view:View)=>present(view);
  const utility=primary.find(item=>item.view.provides.some(p=>p.id===SETTINGS_RENDERER&&p.selected));
  const globalSettings=selectedView(views,null,SETTINGS_RENDERER);
  // Keep swipes on the tab bar. Content gestures belong to each view (maps, carousels, sliders).
  const swipe=useRef<React.Touch|null>(null);
  const tabGestures={
    onTouchStart(event:ReactTouchEvent<HTMLElement>){
      const bar=event.currentTarget;
      swipe.current=event.touches.length===1&&bar.scrollWidth<=bar.clientWidth?event.touches[0]:null;
    },
    onTouchCancel(){swipe.current=null},
    onTouchEnd(event:ReactTouchEvent<HTMLElement>){
      const start=swipe.current,end=event.changedTouches[0];
      swipe.current=null;
      if(!start||!end||start.identifier!==end.identifier)return;
      const dx=end.clientX-start.clientX;
      if(Math.abs(dx)<42||Math.abs(dx)<2*Math.abs(end.clientY-start.clientY))return;
      const tabs=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const active=tabs.findIndex(button=>button.getAttribute('aria-current')==='page');
      if(active>=0)tabs[active+(dx<0?1:-1)]?.click();
    }
  };
  const nav=<nav {...tabGestures} className="home-apps" aria-label={tr('Home apps')}>
    <button aria-current={!activeHomeApp?'page':undefined} onClick={()=>setHomePresentation(null)}><Icon name="world"/>{tr('Worlds')}</button>
    {primary.map(item=><button key={item.id} aria-current={activeHomeApp?.id===item.view.id?'page':undefined} onClick={()=>openApp(item.view)}>
      <Icon name={item.icon??'grid'}/>{contributionLabel(item)}</button>)}
    {globalSettings&&!utility&&<button aria-current={activeHomeApp?.id===globalSettings.id?'page':undefined} onClick={()=>openApp(globalSettings)}>{tr('Manage')}</button>}
  </nav>;
  const matches = searchTerms(query);
  const foundWorlds = searching ? worlds.filter(w=>matches([w.title,w.description??''])) : [];
  const showCreate = searching && home && matches([tr('New World'), tr('Create a world')]);
  const foundViews = searching ? [
    ...(globalSettings ? extensions.sections : []),
    ...primary.filter(app=>!extensions.sections.some(section=>section.view.id===app.view.id)),
    ...extra.map((view):ViewContribution=>({id:view.id,view,label:view.title,order:0})),
  ].filter(contributionMatches(query,locale)) : [];
  const settingsWorld = selected?.active && selected.pendingActive !== false ? selected : null;
  const { view: dialogView, canPresent } =
    resolveDialog(viewDialog, views, selectedWorld, settingsWorld != null, worldActive);
  const shellRenderer = selectedView(views, null, 'rintawa.host.shell');
  const {attach,change,returnToStage,panels}=useWorldPanels(bridge,views,setSceneColor);
  const focusedPanel=panels.find(p=>p.expanded&&!p.hidden);
  const ownsHomeRenderer = homeRenderer && homeRenderer.restoreKey.instanceId === shellRenderer?.restoreKey.instanceId;
  const backing=useRef(false);
  useEffect(()=>{
    const back=(event:Event)=>{
      if(event.defaultPrevented)return;
      const modal=!!document.querySelector('dialog:modal');
      const panel=focusedPanel??panels.filter(p=>!p.hidden).at(-1);
      if(!modal&&!bridge.panelModalOpen&&home&&!activeHomeApp&&!setup){
        if(dismissLayer())event.preventDefault();
        return;
      }
      if(setup&&!modal&&!bridge.panelModalOpen&&!document.querySelector('.welcome [data-rtw-back],.welcome iframe'))return;
      event.preventDefault();
      if(backing.current)return;
      backing.current=true;
      void (async()=>{
        if(await bridge.back(panel?.view?.id??(home?activeHomeApp:current)?.id))return;
        if(dismissLayer()||modal||setup)return;
        if(panel)change(panel.id,'close',panel.view);
        else if(home)setHomePresentation(null);
        else {setHomePresentation(null);selectWorld(null)}
      })().finally(()=>{backing.current=false});
    };
    window.addEventListener('rtw-back',back);
    return ()=>window.removeEventListener('rtw-back',back);
  });
  function manage(id:string){
    const section=routing.current.sections.find(row=>row.view.provides.some(p=>p.id==='rintawa.ui.home.renderer'&&p.selected));
    const settings=selectedView(routing.current.views,null,SETTINGS_RENDERER);
    if(!settings){setError(tr('View unavailable'));return}
    editWorld(null);
    selectWorld(null);
    present(settings,section?{section:section.id,worldId:id}:{});
  }
  const worldTools=extensions.sections.filter(item=>item.view.launchable&&item.view.id!==globalSettings?.id);
  function openTool(view:View,id:string){
    editWorld(null);selectWorld(null);present(view,{scopeId:'world:'+id});
  }
  function openProfile(){
    const account=views.find(v=>v.worldId===null&&v.restoreKey.instanceId===shellRenderer?.restoreKey.instanceId&&v.restoreKey.componentId==='settings');
    if(!account){setError(tr('View unavailable'));return}
    if(!globalSettings){present(account);return}
    setHomePresentation({key:globalSettings.restoreKey,activation:globalSettings.activation,state:{sectionView:account.id}});
  }
  const toolLabel=(view:View)=>{
    const item=[...primary,...extensions.sections].find(item=>item.view.id===view.id);
    return {id:view.id,title:item?contributionLabel(item):view.title,icon:item?.icon};
  };
  const creation = creationUnconfirmed?<section><p>{tr('The creation request may already have saved a World. Check its exact identity before creating another.')}</p>{error&&<Status error>{tr(error)}</Status>}<footer><Button disabled={busy} onClick={closeCreate}>{tr('Close and review Worlds')}</Button><Button disabled={busy} onClick={discardCreationReview}>{tr('Discard this review')}</Button><Button className="primary" disabled={busy} onClick={()=>void createWorld()}>{tr('Check created world')}</Button></footer></section>:!template?<div className="template-picker">
      <input ref={fileInput} className="template-file" type="file" accept=".rtw" hidden disabled={uploadBusy || busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importTemplate(file); }} />
      <button className="orbit-row" disabled={uploadBusy} onClick={()=>chooseTemplate('blank',templates)}>
        <span className="orbit-tile"><Icon name="world"/></span><span><b>{tr('Blank world')}</b><small>{tr('Choose extensions yourself')}</small></span><Icon name="chevronRight" size={18}/>
      </button>
      <h3>{tr('From a template')}</h3>
      <div className="orbit-group">
      <TemplatePicker bridge={bridge} sources={primary.filter(item=>item.worldSource)} templates={templates} disabled={uploadBusy}
        choose={chooseTemplate}/>
      <button className="orbit-row" onClick={()=>fileInput.current?.click()} disabled={uploadBusy}>
        <span className="orbit-tile"><Icon name="upload"/></span><span><b>{tr('Open an RTW file')}</b><small>.rtw</small></span><Icon name="chevronRight" size={18}/>
      </button>
      </div>
      {uploadProgress && <Status>{uploadProgress.startsWith('Uploading template… ')?tr('Uploading template… {percent}%',{percent:parseInt(uploadProgress.slice('Uploading template… '.length),10)}):tr(uploadProgress)}</Status>}
      {error&&<Status error>{tr(error)}</Status>}
    </div>:<form className="world-create" data-template={template} onSubmit={event=>{event.preventDefault();void createWorld()}}>
      <Button disabled={busy} data-rtw-back="" className="template-source" title={tr('Change template')} onClick={()=>{setTemplate('');setError('')}}><Icon name="arrowLeft"/>{template==='blank'?tr('Blank world'):templates.find(t=>t.digest===template)?.name}<Icon name="check" size={18}/></Button>
      <div className="world-identity">
      <label>{tr('World name')}<Input id="world-name" value={worldName} onChange={event=>setWorldName(event.target.value)} placeholder={tr('Give your world a name')} autoFocus disabled={busy}/></label>
      <div className="cover-choice">
        {coverPreview&&coverFile?<button type="button" className="world-cover-preview" onClick={()=>setViewer({preview:{blob:coverFile,name:coverFile.name}})}>
          <img src={coverPreview} alt={tr('World cover')}/>
        </button>:defaultCover?<span className="world-cover-preview"><AssetImage client={bridge.client} reference={defaultCover} alt={tr('World cover')}/></span>:<span className="world-cover-empty"><Icon name="image" size={32}/></span>}
        <label className="rtw-button"><Icon name="upload"/>{tr('Choose cover')}<input type="file" accept={IMAGE_TYPES.join(',')} disabled={busy} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file){setCoverFile(file);removeCover(false)}}}/></label>
        {coverFile||defaultCover?<button type="button" className="icon-button" disabled={busy} aria-label={tr('Remove cover')} onClick={()=>{setCoverFile(null);removeCover(true)}}><Icon name="trash"/></button>:null}
        {templateInfo?.cover&&(coverRemoved||coverFile)&&<Button disabled={busy} onClick={()=>{setCoverFile(null);removeCover(false)}}>{tr('Restore cover')}</Button>}
      </div>
      </div>
      <label>{tr('Description')}<textarea disabled={busy} value={description} rows={2} onChange={event=>describe(event.target.value)}/></label>
      {template!=='blank'&&!templateInfo&&!error&&<progress className="template-loading" aria-label={tr('Included extensions and permissions')}/>}
      <div className="creation-access">
      {templateInfo && <details className="template-requirements"><summary>{tr('Included extensions and permissions')} <span>{templateInfo.components.length}</span></summary>{templateInfo.components.map(slot => <p key={slot.slot}>{slot.packageId ?? slot.slot} {slot.version}</p>)}<ul>{creationProfiles.map(g=><li key={JSON.stringify(g)}>{g.slot}/{g.componentId} · {tr(permissionLabels['profile-read'])}</li>)}{templateInfo.requestedGrants.map(grant => <li key={`${grant.slot}/${grant.componentId}/${grant.permission}`}>{grant.slot}/{grant.componentId}: {grant.permission}{grant.permission==='published-preference-write'&&tr(' (changes shared settings for all worlds)')}</li>)}{creationPermissions.flatMap(p=>[...p.httpOrigins.map(origin=><li key={`${p.slot}/${p.componentId}/http/${origin}`}>{p.slot}/{p.componentId}: {tr('connect to {origin}',{origin})}</li>),...p.secretRead.map(path=><li key={`${p.slot}/${p.componentId}/secret/${path}`}>{p.slot}/{p.componentId}: {tr('read saved credential {path}',{path})}</li>)])}</ul></details>}
      {(!!templateInfo?.requestedGrants.length||!!creationPermissions.length||!!creationProfiles.length) && <label className="template-approval"><span>{tr('Allow the listed permissions in this World')}</span><input className="manage-switch" type="checkbox" checked={approved} disabled={busy} onChange={event => setApproved(event.target.checked)} /></label>}
      </div>
      {error && <Status error>{tr(error)}</Status>}<footer><Button disabled={busy} onClick={closeCreate}>{tr('Cancel')}</Button><Button type="submit" className="primary" disabled={busy || uploadBusy || !worldName.trim() || (template!=='blank'&&(!templateInfo || !accessReady || ((!!templateInfo.requestedGrants.length || !!creationPermissions.length||!!creationProfiles.length) && !approved)))}>{tr('Create world')}</Button></footer></form>;
  const controls = <><UpdateIndicator bridge={bridge} views={views}/><WorldActions power={selected&&!home?()=>void setWorldActive(selected):undefined} pending={busy} hostTools={selectedWorld?worldTools.map(({view})=>({...toolLabel(view),open:()=>openTool(view,selectedWorld)})):[]} bridge={bridge} world={home ? null : selected ?? null} reviewDelete={reviewDelete} reviewed={()=>deletePrompt(null)} settings={()=>selectedWorld?manage(selectedWorld):globalSettings&&openApp(globalSettings)} refresh={refresh} deleted={removeWorld} stopping={id => setWorlds(rows => rows.map(row => row.worldId === id ? { ...row, pendingActive: false } : row))} fail={failure => setError(errorText(failure))} /></>;
  return <main className="shell" data-rtw-view="shell">
    <section className="shell-body">
      {ready && home && setup && <Welcome bridge={bridge} profile={profile} steps={extensions.steps} save={updateProfile} finish={finishSetup} />}
      {!ready&&<div className="orbit-loading"><Planet/></div>}
      {ready && home && !setup && <section className="home-page" aria-label={tr('Home')}><header className="home-topbar">
        <button className="profile-link" title={profile?.name || tr('Local profile')} aria-label={tr('Local profile')} onClick={openProfile}>
          <span className="orbit-avatar">{profile?.avatar?<img src={profile.avatar} alt=""/>:<Icon name="user"/>}</span>
          <span>{profile?.name || tr('Local profile')}</span>
        </button>
        {nav}
        <div className="world-actions">
          <button className="global-search" aria-label={tr('Search')} title={tr('Search')+' · Ctrl K'} onClick={()=>{setQuery('');setSearching(true)}}><Icon name="search"/><span>{tr('Search')}</span></button>
          <LaunchControls bridge={bridge}/>
          {bridge.access==='private'&&<button className="icon-button" title={tr('Log out')} onClick={()=>void bridge.logout().then(()=>location.reload())}><Icon name="logout"/></button>}
          {controls}
        </div></header>
        <Surface bridge={bridge} view={activeHomeApp ?? homeRenderer} onFrame={!activeHomeApp && ownsHomeRenderer ? bindHomeTheme : undefined} label={activeHomeApp?.title ?? tr('Home')} state={activeHomeApp&&activeHomeApp.activation===homePresentation?.activation?homePresentation.state:undefined} onClose={activeHomeApp?()=>setHomePresentation(null):undefined}/>
      </section>}
      {home&&managed&&<Dialog open title={managed.title} onClose={()=>editWorld(null)}>
        <WorldDetails key={managed.worldId} bridge={bridge} world={managed} saved={savedWorld}
          onDelete={()=>{editWorld(null);deletePrompt(managed)}}>
          <Button onClick={()=>{editWorld(null);selectWorld(managed.worldId);if(!managed.active&&managed.pendingActive===null)void setWorldActive(managed)}}><Icon name="arrowUpRight"/>{tr('Open world')}</Button>
          {worldTools.map(item=><Button key={item.id} onClick={()=>openTool(item.view,managed.worldId)}><Icon name={item.icon??'package'}/>{contributionLabel(item)}</Button>)}
          {managed.active&&selectedView(views,managed.worldId,SETTINGS_RENDERER)&&<Button onClick={()=>{editWorld(null);showScoped({worldId:managed.worldId,state:{scopeTitle:managed.title}})}}><Icon name="settings"/>{tr('Extension settings')}</Button>}
        </WorldDetails>
      </Dialog>}
      {!home&&<section className={immersive?"world-stage immersive":"world-stage"} data-focused={!!focusedPanel} data-rtw-view="workspace" data-view-title={current?.title}>
        <header className="world-topbar" hidden={panels.some(p=>!p.view&&!p.hidden&&!p.expanded&&p.side==='popup')}>
          <div className="world-origin">
            <button className="icon-button home-button" aria-label={tr('Worlds')} title={tr('Worlds')} onClick={()=>{setHomePresentation(null);selectWorld(null)}}><Icon name="arrow"/></button>
            <button className="world-title" disabled={!selected} title={tr('World settings')} onClick={()=>selected&&manage(selected.worldId)}>
              {selected?.cover&&<AssetImage client={bridge.client} reference={selected.cover} viewable={false} alt=""/>}
              <strong>{selected?.title??tr('World unavailable')}</strong><Icon name="settings" size={16}/>
            </button>
            {controls}
          </div>
          {sections.length>1&&<nav {...tabGestures} className="world-sections" aria-label={selected?.title}>
            {tools.map(({view,nav})=><button key={view.id} aria-label={tr(view.title)} title={tr(view.title)} aria-current={(focusedPanel?focusedPanel.view?.id:current?.id)===view.id?'page':undefined}
              aria-pressed={nav?.presentation==='drawer'?panels.some(p=>p.view&&p.id===view.id&&!p.hidden):undefined}
              onClick={event=>{
                if(current?.id===view.id){if(focusedPanel)returnToStage();return;}
                if(nav?.presentation==='drawer')change(view.id,'toggle',view);
                else if(nav?.presentation==='dialog')setViewDialog(exactDialog(view,{editor:'true'}));
                else present(view);
                event.currentTarget.scrollIntoView({block:'nearest',inline:'nearest'});
              }}>
              {nav?<Icon name={nav.icon}/>:<PanelLabel title={tr(view.title)} icon={view.icon} fallback={<Icon name="grid"/>}/>}
            </button>)}
          </nav>}
        </header>
        <Notice level="error" message={selected?.lastError??''}/>
        {current?<Surface bridge={bridge} view={current} state={state} label={current.title} inert={!!focusedPanel?.view} onFrame={attach}
          onClose={()=>{const other=sections.find(v=>v.id!==current.id);if(other)present(other);else selectWorld(null)}}/>:
          <div className="world-empty">
            {selected?.cover&&<AssetImage client={bridge.client} reference={selected.cover} viewable={false} alt=""/>}
            <Status>{tr(!selected?'World unavailable':selected.pendingActive!==null||entry===undefined?'Working…':selected.active?'No active views in this world.':'Not running')}</Status>
            {selected&&selected.pendingActive===null&&<Button className="primary" onClick={()=>selected.active?manage(selected.worldId):void setWorldActive(selected)}>{tr(selected.active?'World settings':'Start World')}</Button>}
          </div>}
        {panels.map(panel=>panel.view&&
          <StageDrawer key={panel.id} panel={panel} className="tool-drawer" title={tr(panel.view.title)} titleContent={panelTitle(panel.view)}
            expand={()=>change(panel.id,'expand',panel.view)} close={()=>change(panel.id,'close',panel.view)}>
            <Surface bridge={bridge} view={panel.view} label={tr(panel.view.title)} state={panel.state}
              onClose={()=>change(panel.id,'close',panel.view)}/>
          </StageDrawer>)}
      </section>}
      <Notice message={tr(notice)}/>
      {(disconnected || reconnecting) ? <>
        <Notice level={reconnecting?'info':'error'} message={tr(reconnecting ? "Connection closed. Reconnecting…" : "Connection closed. Reconnect to restore saved work.")}/>
        <Button className="shell-progress" disabled={reconnecting} onClick={onReconnect}>{tr(reconnecting?"Reconnecting…":"Reconnect")}</Button>
      </> : readError ? (
        ((readError instanceof Error && readError.message==='channel-closed') && (!error || error===userError('channel-closed'))) || (!error && readError instanceof BridgeError && ['unavailable', 'limit-exceeded'].includes(readError.code) && worlds.some(world=>world.pendingActive!==null))
          ? <div className="shell-progress" role="status">{tr(readError instanceof Error && readError.message==='channel-closed'?'Restoring connection…':'World is starting or stopping. Checking status…')}</div>
          : <><Notice level="error" message={formatError(readError,locale,t)}/>{readError&&<button className="shell-progress" onClick={()=>void refresh().catch(failure=>setReadError(failure))}>{tr('Retry reads')}</button>}</>
      ) : null}
    </section>
    <Notice level="error" message={!createOpen && !disconnected && !reconnecting && error !== userError('channel-closed') ? tr(error) : ''} />
    {viewDialog&&<ViewDialog bridge={bridge} view={dialogView} title={tr(viewDialog.title)} titleContent={panelTitle(dialogView)} state={viewDialog.state}
      onClose={()=>setViewDialog(null)} onPresent={canPresent&&dialogView&&dialogView.launchable?()=>{present(dialogView,viewDialog.state);setViewDialog(null)}:undefined}
      />}
    {scopePicker&&<Dialog open title={tr('Manage in')} onClose={()=>pickScope(null)}>
      <div className="orbit-group">
        <button className="orbit-row" onClick={()=>pickScope(null)}><span className="orbit-tile"><Icon name="globe"/></span>
          <span><b>{tr('General settings')}</b><small>Rintawa</small></span><Icon name="check"/>
        </button>
        <h3>{tr('Worlds')}</h3>
        {worlds.map(world=><button key={world.worldId} className="orbit-row" disabled={world.pendingActive!==null} onClick={()=>{
          if(!world.active){void setWorldActive(world);return}
          showScoped({worldId:world.worldId,state:{sectionName:scopePicker,scopeTitle:Array.from(world.title).slice(0,64).join('')}});
          pickScope(null);
        }}><span className="orbit-tile"><Icon name="world"/></span><span><b>{world.title}</b><small>{tr(world.pendingActive!==null?'Working…':world.active?'Active':'Start to configure')}</small></span>
          <Icon name={world.active?'chevronRight':'power'}/></button>)}
      </div>
    </Dialog>}
    {scoped&&scopedWorld&&<ViewDialog bridge={bridge} view={selectedView(views,scopedWorld.worldId,SETTINGS_RENDERER)}
      state={scoped.state} title={scopedWorld.title} onClose={()=>showScoped(null)}/>}
    {editProfile&&<Dialog open title={tr('Local profile')} onClose={closeProfile}>
      <ProfileForm profile={profile} done={value=>{updateProfile(value);closeProfile()}}/>
      {editProfile&&<ProfileAccess bridge={bridge} views={views} worlds={worlds}/>}

    </Dialog>}
    {secretDialog && <Secrets bridge={bridge} reference={secretDialog.reference} close={()=>{setSecretDialog(null);consentPending.current=false;}} />}
    {updateReview && <UpdatePermissions bridge={bridge} review={updateReview} current={()=>bridgeRef.current} failed={scope=>setError(scope?scope+' · '+tr('Update not confirmed. Earlier changes may have been saved.'):t('Could not confirm permissions. Check the installed build and its access.'))}/>}
    {permissionRequest && <Permissions bridge={bridge} source={permissionRequest} scopeTitle={permissionRequest.view.worldId ? worlds.find(w => w.worldId === permissionRequest.view.worldId)?.title ?? permissionRequest.view.worldId : tr('Home')} close={closePermissions} />}
    {searching&&<Dialog open title={tr('Search')} onClose={()=>setSearching(false)}>
      <div className="search-results">
        <input autoFocus className="rtw-input" type="search" placeholder={tr('Worlds, settings and apps')}
          aria-label={tr('Worlds, settings and apps')} value={query} onChange={e=>setQuery(e.currentTarget.value)}
          onKeyDown={e=>{
            if(e.key==='Enter'&&!e.nativeEvent.isComposing&&query.trim()&&foundWorlds.length+foundViews.length+Number(showCreate)===1)
              e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.orbit-row')?.click();
          }}/>
        {showCreate&&<div className="orbit-group"><button className="orbit-row" disabled={busy}
          onClick={()=>{setSearching(false);openCreate()}}>
          <span className="orbit-tile"><Icon name="plus"/></span>{tr('New World')}
        </button></div>}
        {!!foundWorlds.length&&<div className="orbit-group">
          {foundWorlds.map(w=><button key={w.worldId} className="orbit-row" onClick={()=>{
            setSearching(false);setHomePresentation(null);selectWorld(w.worldId);
            if(!w.active&&w.pendingActive===null)void setWorldActive(w);
          }}><span className="orbit-tile"><AssetImage client={bridge.client} reference={w.cover} viewable={false} alt="" fallback={<Icon name="world"/>}/></span>
            <span><b>{w.title}</b><small>{tr('Worlds')}</small></span><Icon name="chevronRight"/></button>)}
        </div>}
        {!!foundViews.length&&<div className="orbit-group">
          {foundViews.map(item=><button className="orbit-row" key={item.id} onClick={()=>{
            setSearching(false);present(item.view,undefined,item.id);
          }}>
            <span className="orbit-tile" data-tone={item.icon}><Icon name={item.icon??'grid'}/></span>
            <span><b>{contributionLabel(item)}</b><small>{extensions.sections.some(section=>section===item)?tr('Manage'):tr('Home apps')}
              {item.summary&&' · '+contributionLabel(item.summary)}</small></span><Icon name="chevronRight"/>
          </button>)}
        </div>}
        {!showCreate&&!foundWorlds.length&&!foundViews.length&&<Status>{tr('No results')}</Status>}
      </div>
    </Dialog>}
    <Dialog open={createOpen} title={tr('Create a world')} onClose={closeCreate}>{createOpen&&creation}</Dialog>
    {cacheLimit&&<CacheDialog limit={cacheLimit} close={()=>reviewCache('')}/>}
    {viewer&&<ImageViewerPopup image={viewer} onClose={()=>setViewer(null)}/>}
  </main>;
}
