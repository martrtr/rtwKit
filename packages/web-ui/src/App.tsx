import { ImageViewerPopup, type ViewerImage } from './ImageViewer';
import { UpdateIndicator } from './UpdateIndicator';
import { LaunchControls } from './LaunchControls';
import { Secrets } from './Secrets';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DockviewReact, themeDark, themeLight, type DockviewApi, type DockviewGroupPanel, type DockviewReadyEvent, type IDockviewPanelProps, type IDockviewPanelHeaderProps, type IDockviewHeaderActionsProps, type AddPanelPositionOptions } from 'dockview-react';
import { BridgeError, RootBridge, resolveView, setActiveLocaleScope, setLocalePreference, normalizeLocale, type Caller, type View, type ViewState, type RestoreKey, type WorkspaceView, type ComponentReference, type PermissionReview, type AssetRef } from '@rintawa/bridge';
import { observeResource, type Observation } from '@rintawa/domain';
import { FileInput, AssetImage, uploadImage, MAX_PREVIEW_BYTES, Button, Dialog, Icon, Input, Notice, Status, formatError, userError } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import { Logo } from '@rintawa/ui/logo';
import { WorldActions } from './WorldActions';
import { WorldHome, WorldSettings, type World } from './WorldHome';
import { Surface, ViewDialog } from './Surface';
import { exactDialog, resolveDialog, selectedView, type DialogPresentation } from './presentation';
import { SettingsScopePicker } from './SettingsScopePicker';
import { creationAccess, type CreationPermission, type TemplateComponent } from './creation-access';
import { createWorldOnce, findCreatedWorld } from './world-creation';
import { inspectUpdate, UpdatePermissions, type UpdateReview } from './UpdatePermissions';
import { Permissions } from './Permissions';
import { templateMetadata, uploadPackage } from '@rintawa/ui/packages';
import { parseThemePreference, readThemePreference, writeThemePreference } from './theme-preference';
import { MAX_WORKSPACE_PANELS, WORLD_TABS, isWorldTab, readLayout, type SavedPanel, type SavedLayout } from './layout';
import { cssSnippetIntent } from './css-snippets';
import { bindHomeTheme } from './home-theme';
import { PanelLabel } from './PanelLabel';
import { PanelLauncher, type PanelCandidate, type LauncherItem } from './PanelLauncher';
import { shelfDrop, type ShelfDrop } from './shelf-drop';

type Template = { digest: string; name: string; description: string; invalidReason: string | null };
type TemplateInfo = { components: TemplateComponent[]; requestedGrants: { slot: string; componentId: string; permission: string }[]; hostRequirements: { artifact: string; componentId: string; target: string }[] };
// RootBridge.connect() replaces the address with / during authentication.
// Remember the runtime-issued shell ID before that happens.
const loadedShell = location.pathname.match(/^\/shell\/([^/]+)\//)?.[1];
const SETTINGS_RENDERER = 'rintawa.ui.settings.renderer';
type Launcher = { views: LauncherItem[]; ready: boolean; onOpen: (view: PanelCandidate, position?: AddPanelPositionOptions) => void; onDragStart: (event: React.DragEvent, view: PanelCandidate) => void; onDragEnd: () => void; onShown:()=>void };
type Workspace = { settingsIcon?: View['icon']; showingWorldPage: boolean; showTabTitles: boolean; pinnedPanels: ReadonlySet<string>; launcher: Launcher; bridge: RootBridge; entries: Map<string, SavedPanel>; views: View[]; selectedWorld: string | null; initialStates: Map<string, ViewState>; liveWorlds: Set<string>; panelMetadata: Map<string, WorkspaceView> };
const Context = createContext<Workspace | null>(null);
const componentKey=(reference:ComponentReference)=>JSON.stringify([reference.instanceId,reference.componentId]);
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
function ExtensionPanel({ api }: IDockviewPanelProps) {
  useLocale();
  const workspace=useContext(Context)!;
  const entry=workspace.entries.get(api.id),view=entry?resolveView(entry.restoreKey,workspace.views):null;
  const matches=!!entry&&entry.restoreKey.worldId===workspace.selectedWorld;
  const live=!!entry?.restoreKey.worldId&&workspace.liveWorlds.has(entry.restoreKey.worldId);
  const unavailable=!matches?{title:t('Another World'),description:t('Select the saved World to open this view.')}:!live?{title:t('World stopped'),description:t('Start this World to reopen its views.')}: {title:t('View unavailable'),description:t('The saved component is missing, inactive or ambiguous.')};
  return <Surface inert={workspace.showingWorldPage} bridge={workspace.bridge} view={matches&&live?view:null} label={api.title??t('Panel')} state={workspace.initialStates.get(api.id)} unavailable={unavailable} onClose={()=>api.close()}/>;
}
function WorkspaceTab({api,tabLocation}: IDockviewPanelHeaderProps) {
  useLocale();
  const workspace=useContext(Context)!;
  const entry=workspace.entries.get(api.id);
  const view=entry?resolveView(entry.restoreKey,workspace.views):null;
  const metadata=entry&&workspace.panelMetadata.get(componentKey(entry.restoreKey));
  const worldTab = isWorldTab(api.id) ? WORLD_TABS[api.id] : null;
  const pinned = !!worldTab || workspace.pinnedPanels.has(api.id);
  const title = t(worldTab?.title ?? view?.title ?? metadata?.title ?? api.title ?? 'Panel');
  const icon = worldTab ? (api.id === 'world-settings' ? workspace.settingsIcon : undefined) : view?.icon ?? metadata?.icon;
  return <div className="workspace-tab" data-panel-id={api.id} data-world-tab={worldTab ? api.id : undefined} data-pinned={pinned || undefined} title={title} aria-label={title}
    onPointerDown={event=>{if(event.button===1)event.preventDefault();}}
    onAuxClick={event=>{
      if(event.button!==1)return;
      event.preventDefault();event.stopPropagation();
      if(!pinned)api.close();
    }}>
    <PanelLabel title={title} icon={icon} fallback={worldTab && <Icon name={worldTab.icon} size={19}/>}
      showTitle={workspace.showTabTitles || tabLocation === 'headerOverflow'}/>
  </div>;
}
function WorkspaceLauncher({group}: IDockviewHeaderActionsProps) {
  const {launcher}=useContext(Context)!;
  return <PanelLauncher {...launcher} onOpen={view=>launcher.onOpen(view,{referenceGroup:group,direction:'within',index:group.panels.length})}/>;
}
const PANEL_DRAG = 'application/x-rintawa-workspace-view';
// The World panels use ordinary Dockview tabs. Their surface spans the grid.
const components = { extension: ExtensionPanel, world: () => null };
function orderPinnedTabs(group: DockviewGroupPanel, isPinned: (id: string) => boolean) {
  const tabs = group.panels;
  tabs.filter(panel => isPinned(panel.id)).forEach((panel, index) => {
    if (group.panels[index] !== panel) panel.api.moveTo({ index, skipSetActive: true });
  });
}
export function App({ bridge, disconnected, reconnecting, onReconnect }: { bridge: RootBridge; disconnected: boolean; reconnecting: boolean; onReconnect: () => void }) {
  const bridgeRef = useRef(bridge); bridgeRef.current = bridge;
  const [worlds, setWorlds] = useState<World[]>([]); const [views, setViews] = useState<View[]>([]); const [selectedWorld, setSelectedWorld] = useState<string | null>(null);
  const [activePanelId, setActivePanelId] = useState<string>();
  const [extensionSettings, setExtensionSettings] = useState(false);
  const [pinnedPanels, setPinnedPanels] = useState(new Set<string>());
  const pins = useRef(pinnedPanels);
  const updatePins = useCallback((value: Set<string>) => { pins.current = value; setPinnedPanels(value); }, []);
  const isPinned = useCallback((id: string) => isWorldTab(id) || pins.current.has(id), []);
  const dockArea = useRef<HTMLDivElement>(null);
  const locale = useLocale(selectedWorld);
  useLocale();
  const tr = (english: string, params?: Record<string, string | number>) => t(english, params, locale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useLayoutEffect(() => { setActiveLocaleScope(selectedWorld); }, [selectedWorld]);
  const [entries, setEntries] = useState(new Map<string, SavedPanel>()); const entriesRef = useRef(entries); const [theme, setTheme] = useState(readThemePreference);
  const [viewer,setViewer]=useState<ViewerImage|null>(null);
  const [coverPreview,setCoverPreview]=useState('');
  useEffect(()=>bridge.onImagePreview((preview,source)=>setViewer(current=>current??{preview,source})),[bridge]);
  useEffect(()=>{if(disconnected)setViewer(null);},[disconnected,bridge]);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  useEffect(()=>{if(!coverFile||coverFile.type!=='image/png'||coverFile.size>MAX_PREVIEW_BYTES){setCoverPreview('');return;}const url=URL.createObjectURL(coverFile);setCoverPreview(url);return()=>URL.revokeObjectURL(url);},[coverFile]);
  const [templates, setTemplates] = useState<Template[]>([]); const [template, setTemplate] = useState(''); const [templateInfo, setTemplateInfo] = useState<TemplateInfo | null>(null); const [approved, setApproved] = useState(false);
  const [entryByWorld, setEntryByWorld] = useState(new Map<string, { instanceId: string; componentId: string } | null>());
  const [initialStates, setInitialStates] = useState(new Map<string, ViewState>());
  const openRef = useRef<(view: PanelCandidate, position?: AddPanelPositionOptions, state?: ViewState, duplicate?: boolean, inactive?: boolean) => boolean>(() => false);
  const viewsRef=useRef(views);viewsRef.current=views;
  const dragView=useRef<PanelCandidate | null>(null);
  const launcherViewsRef=useRef<LauncherItem[]>([]);
  const [dragging,setDragging]=useState(false);
  const [dropPreview,setDropPreview]=useState<ShelfDrop['preview']|null>(null);
  const endDrag=useCallback(()=>{dragView.current=null;setDragging(false);setDropPreview(null);},[]);
  useEffect(()=>{
    // Dockview may stop propagation of an internal drop. Retire the drag
    // after the target's synchronous drop handler, even in that case.
    let cleanup: ReturnType<typeof setTimeout>|undefined;
    const dropped=()=>{clearTimeout(cleanup);cleanup=setTimeout(endDrag,0);};
    const started=(event:DragEvent)=>{
      if(event.target instanceof Element&&event.target.closest('.dock-area .dv-tabs-and-actions-container'))setDragging(true);
    };
    window.addEventListener('dragstart',started,true);
    window.addEventListener('dragend',endDrag);
    window.addEventListener('drop',dropped,true);
    return()=>{clearTimeout(cleanup);window.removeEventListener('dragstart',started,true);window.removeEventListener('dragend',endDrag);window.removeEventListener('drop',dropped,true);};
  },[endDrag]);
  const startDrag=(event:React.DragEvent,view:PanelCandidate)=>{
    if(!ready.current||owner.current!==view.worldId){event.preventDefault();return;}
    dragView.current=view;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData(PANEL_DRAG,componentKey(view.restoreKey));setDragging(true);
  };
  const selectedRef = useRef(selectedWorld);
  const [dockReady, setDockReady] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null); const uploadAbort = useRef<AbortController | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false); const [uploadProgress, setUploadProgress] = useState('');
  useEffect(() => () => uploadAbort.current?.abort(), []);
  const chooserPending = useRef(false);
  const [createOpen, setCreateOpen] = useState(false); const [worldName, setWorldName] = useState('');
  const pendingCreation = useRef<{worldId:string;title:string;cover:AssetRef|null}|null>(null);
  const creationInFlight = useRef(false);
  const [creationUnconfirmed,setCreationUnconfirmed] = useState(false);
  const [creationPermissions,setCreationPermissions]=useState<CreationPermission[]>([]);const [accessReady,setAccessReady]=useState(false);
  const [readError, setReadError] = useState<unknown>(null);
  const [permissionRequest, setPermissionRequest] = useState<{ view: View; request: PermissionReview } | null>(null);
  const [secretDialog, setSecretDialog] = useState<{reference?:string}|null>(null);
  const [updateReview,setUpdateReview]=useState<UpdateReview|null>(null);
  const consentPending = useRef(false);
  useEffect(()=>bridge.onSecretPromptEnded(reference=>setSecretDialog(current=>{if(current?.reference===reference){consentPending.current=false;return null;}return current;})),[bridge]);
  useEffect(() => bridge.onSecretPrompt(reference => { if(consentPending.current)return false;consentPending.current=true;setSecretDialog({reference});return true; }), [bridge]);
  const closePermissions = useCallback(() => { setPermissionRequest(null); consentPending.current = false; }, []);
  useEffect(() => bridge.onPermissionRequest((view, request) => {
    if (consentPending.current) return false;
    consentPending.current = true; setPermissionRequest({ view, request }); return true;
  }), [bridge]);
  const [viewDialog,setViewDialogState]=useState<DialogPresentation|null>(null);
  const dialogRef=useRef<DialogPresentation|null>(null);
  const setViewDialog=useCallback((value:DialogPresentation|null)=>{dialogRef.current=value;setViewDialogState(value);},[]);
  const [homePresentation,setHomePresentation]=useState<{key:RestoreKey;activation:string;state?:ViewState}|null>(null);
  const activeHomeApp=homePresentation?resolveView(homePresentation.key,views):null;
  const homeAppRef=useRef<string|null>(null);homeAppRef.current=activeHomeApp?.id??null;
  const [notice, setNotice] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const dock = useRef<DockviewApi | null>(null);

  const ready = useRef(false); const dirty = useRef(false); const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loaded, setLoaded] = useState(false); const initialized=useRef(false);
  const [layoutWorld, setLayoutWorld] = useState<string | null>(null);
  const [storedCatalog,setStoredCatalog]=useState<{worldId:string;views:WorkspaceView[]}|null>(null);
  const storedRequest=useRef<{worldId:string;epoch:number;bridge:RootBridge}|null>(null);
  const owner = useRef<string | null>(null);
  const saved = useRef<SavedLayout | null>(null);
  const hadSavedLayout = useRef(false);
  const lastWorkspacePanel = useRef<string | undefined>(undefined);
  const focusWorkspacePanel = useCallback(() => {
    const panels = dock.current?.panels ?? [];
    const panel = panels.find(panel => panel.id === lastWorkspacePanel.current) ?? panels.find(panel => !isWorldTab(panel.id));
    panel?.api.setActive();
    return !!panel;
  }, []);
  const layouts = useRef(new Map<string, SavedLayout | null>());
  const unsavedLayouts = useRef(new Set<string>());
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const [layoutAttempt, setLayoutAttempt] = useState(0);
  const [layoutFailure, setLayoutFailure] = useState('');
  const generation = useRef(0);
  const autoOpenedEntries=useRef(new Set<string>());
  const lastActiveWorlds = useRef(new Set<string>()); const catalogRefreshUntil = useRef(0);
  const updateEntries = useCallback((value: Map<string, SavedPanel>) => { entriesRef.current = value; setEntries(value); }, []);
  const catalogWatch=useRef<Observation|null>(null),catalogValue=useRef<{catalog:View[];worlds:World[]}|null>(null);
  useEffect(()=>{
    const watch=observeResource({client:bridge.client,
      interval: import.meta.env.VITE_RTWKIT_WATCH === '1' ? 1000 : 5000,
      read:async()=>({catalog:await bridge.list(),worlds:await readHost(bridge,'world-sessions.list-worlds') as World[],initialState:initialized.current?undefined:await bridge.client.getState()}),
      apply:value=>{
        const shell=selectedView(value.catalog,null,'rintawa.host.shell');
        if (loadedShell && shell && shell.id !== loadedShell) {
          location.replace('/');
          return;
        }
        if(!initialized.current){
          const id=value.initialState?.selectedWorld;
          const selected=value.worlds.some(world=>world.worldId===id)?id!:null;
          selectedRef.current=selected;setSelectedWorld(selected);
          initialized.current=true;setLoaded(true);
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
      setSecretDialog(null);setPermissionRequest(null);consentPending.current=false;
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
  const flushLayout = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const api = dock.current, world = owner.current;
    if (!ready.current || !dirty.current || !api || !world) return;
    const panels = api.panels.map(panel => entriesRef.current.get(panel.id)).filter((p): p is SavedPanel => !!p);
    const dockview = api.toJSON();
    for (const [id, panel] of Object.entries(dockview.panels)) {
      if (isPinned(id)) panel.pinned = true;
    }
    const value = readLayout({ version: 1, panels, dockview }, world);
    if (!value) { setError('Layout could not be validated.'); return; }
    dirty.current = false;
    saved.current = value;
    layouts.current.set(world, value); unsavedLayouts.current.add(world);
    void enqueue(client => client.setLayout(world, value)).then(() => {
      if (layouts.current.get(world) !== value) return;
      unsavedLayouts.current.delete(world);
      if (owner.current === world && !dirty.current) setNotice('Layout saved');
    }).catch(error => {
      if (layouts.current.get(world) !== value) return;
      setError(t('Layout save failed: {error}', {error:formatError(error, undefined, t)})); if (owner.current === world) { setNotice(''); dirty.current = true; }
    });
  }, [enqueue, isPinned]);
  const scheduleSave = useCallback(() => {
    if (!ready.current || !dock.current || !owner.current) return;
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    setNotice('Saving layout…');
    timer.current = setTimeout(flushLayout, 350);
  }, [flushLayout]);
  useEffect(() => {
    const leave = () => flushLayout();
    const hidden = () => { if (document.visibilityState === 'hidden') leave(); };
    window.addEventListener('pagehide', leave); document.addEventListener('visibilitychange', hidden);
    return () => { window.removeEventListener('pagehide', leave); document.removeEventListener('visibilitychange', hidden); flushLayout(); };
  }, [flushLayout]);
  useEffect(() => { if (!disconnected && dirty.current) scheduleSave(); }, [bridge, disconnected, scheduleSave]);
  const detachWorkspace = useCallback(() => {
    // Retire the API before React/Dockview disposes it. Its callbacks become inert.
    setActivePanelId(undefined); setExtensionSettings(false); lastWorkspacePanel.current = undefined;
    endDrag(); generation.current++; dock.current = null; owner.current = null; ready.current = false; dirty.current = false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setDockReady(false); setLayoutWorld(null); storedRequest.current=null;setStoredCatalog(null); setLayoutFailure(''); setNotice(''); saved.current = null;
    updateEntries(new Map()); updatePins(new Set()); setInitialStates(new Map());
  }, [updateEntries,updatePins,endDrag]);
  useEffect(() => {
    if (!selectedWorld || owner.current === selectedWorld) return;
    const world = selectedWorld, epoch = generation.current;
    let cancelled = false;
    const restore = async () => {
      try {
        // Reset/delete operations may already be queued. Do not read a pre-reset value.
        await writes.current;
        const raw = layouts.current.has(world) ? layouts.current.get(world) : await bridge.getLayout(world);
        const layout = raw === null ? null : readLayout(raw, world);
        if (raw !== null && !layout) throw new Error('Saved layout is unsupported. Reset it to start fresh.');
        if (cancelled || selectedRef.current !== world || generation.current !== epoch) return;
        layouts.current.set(world, layout); saved.current = layout; hadSavedLayout.current = layout !== null;
        updateEntries(new Map(layout?.panels.map(panel=>[panel.panelId,panel])));
        owner.current = world; setLayoutFailure(''); setLayoutWorld(world);
      } catch (error) {
        if (!cancelled && selectedRef.current === world && generation.current === epoch) setLayoutFailure(errorText(error));
      }
    };
    void restore();
    return () => { cancelled = true; };
  }, [bridge, selectedWorld, layoutAttempt, updateEntries]);
  const worldActive=worlds.some(world=>world.worldId===selectedWorld&&world.active&&world.pendingActive!==false);
  const enterOnStart = useRef<string | null>(null);
  useLayoutEffect(() => {
    const api = dock.current;
    if (!api) return;
    if (!worldActive && api.activePanel && !isWorldTab(api.activePanel.id)) api.getPanel('world-overview')?.api.setActive();
    if (worldActive && enterOnStart.current === selectedWorld) {
      enterOnStart.current = null;
      if (api.activePanel?.id === 'world-overview') focusWorkspacePanel();
    }
  }, [worldActive, selectedWorld, focusWorkspacePanel]);
  const refreshStoredCatalog=useCallback(()=>{
    const world=selectedRef.current,epoch=generation.current;
    if(!world||owner.current!==world)return;
    const pending=storedRequest.current;
    if(pending?.worldId===world&&pending.epoch===epoch&&pending.bridge===bridge)return;
    const token={worldId:world,epoch,bridge};storedRequest.current=token;
    void bridge.workspaceViews(world).then(rows=>{
      if(storedRequest.current===token&&selectedRef.current===world&&generation.current===epoch){
        setStoredCatalog({worldId:world,views:rows.filter(row=>row.worldId===world&&row.restoreKey.worldId===world)});
      }
    }).catch(()=>{ /* Optional inert metadata never blocks existing layouts; retry on next launcher open. */ }).finally(()=>{
      if(storedRequest.current===token)storedRequest.current=null;
    });
  },[bridge]);
  useEffect(()=>{
    if(selectedWorld&&layoutWorld===selectedWorld)refreshStoredCatalog();
  },[selectedWorld,layoutWorld,worldActive,refreshStoredCatalog]);
  const epoch = generation.current;
  const onReady = useCallback(({ api }: DockviewReadyEvent) => {
    const world = selectedWorld;
    if (!world || selectedRef.current !== world || owner.current !== world || generation.current !== epoch) return;
    dock.current = api;
    if (saved.current) {
      try { api.fromJSON(saved.current.dockview); }
      catch {
        // Do not replace a corrupt persisted layout with a partial/default layout.
        dock.current = null; ready.current = false; api.clear();
        setLayoutFailure('Saved layout could not be restored. Reset it to start fresh.');
        setDockReady(false); return;
      }
    }
    const previous = api.activePanel;
    if (previous && !isWorldTab(previous.id)) lastWorkspacePanel.current = previous.id;
    const restoredPanels = saved.current?.dockview.panels ?? {};
    updatePins(new Set(Object.keys(restoredPanels).filter(id => !isWorldTab(id) && restoredPanels[id].pinned)));
    for (const [index, [id, tab]] of Object.entries(WORLD_TABS).entries()) {
      if (api.getPanel(id)) continue;
      const group = api.getPanel('world-overview')?.group ?? api.getPanel('world-settings')?.group ?? api.groups[0];
      api.addPanel({ id, title: tab.title, component: 'world', inactive: true,
        ...(group && {position:{referenceGroup:group,direction:'within',index}}) });
    }
    const initial = previous && (worldActive || isWorldTab(previous.id)) ? previous : api.getPanel('world-overview');
    initial?.api.setActive();
    setActivePanelId(api.activePanel?.id);
    ready.current = true; setDockReady(true);
    const current = () => dock.current === api && owner.current === world && generation.current === epoch;
    api.onDidActivePanelChange(({panel}) => {
      if (!current()) return;
      if (panel && !isWorldTab(panel.id)) lastWorkspacePanel.current = panel.id;
      setActivePanelId(panel?.id); scheduleSave();
    });
    api.onWillDragPanel(({panel,nativeEvent}) => { if (isWorldTab(panel.id)) nativeEvent.preventDefault(); });
    api.onWillDragGroup(({group,nativeEvent}) => { if (group.panels.some(panel => isWorldTab(panel.id))) nativeEvent.preventDefault(); });
    api.onDidMovePanel(({to}) => queueMicrotask(() => { if (current()) orderPinnedTabs(to, isPinned); }));
    api.onDidRemovePanel(panel => {
      if (!current()) return;
      autoOpenedEntries.current.add(world);
      const entries = new Map(entriesRef.current); entries.delete(panel.id); updateEntries(entries);
      if (pins.current.has(panel.id)) { const next = new Set(pins.current); next.delete(panel.id); updatePins(next); }
      setInitialStates(previous=>{if(!previous.has(panel.id))return previous;const next=new Map(previous);next.delete(panel.id);return next;});scheduleSave();
    });
    api.onDidLayoutChange(() => { if (current()) scheduleSave(); });
    if (unsavedLayouts.current.has(world)) scheduleSave();
  }, [selectedWorld, epoch, worldActive, scheduleSave, updateEntries, updatePins, isPinned]);
  const open = (view: PanelCandidate, position?: AddPanelPositionOptions, state?: ViewState, duplicate = false, inactive = false) => {
    const api = dock.current; if (!api || !ready.current || owner.current !== view.worldId || view.worldId !== selectedRef.current) return false;
    if (!duplicate || view.pinned) {
      const existing = api.panels.find(panel => { const key = entriesRef.current.get(panel.id)?.restoreKey; return key?.worldId === view.restoreKey.worldId && key.instanceId === view.restoreKey.instanceId && key.componentId === view.restoreKey.componentId; });
      if (existing) { if (state) setInitialStates(previous => new Map(previous).set(existing.id, state)); if (!inactive) existing.api.setActive(); return true; }
    }
    if (entriesRef.current.size >= MAX_WORKSPACE_PANELS) { setError(t('The workspace supports up to {count} panels.', { count: MAX_WORKSPACE_PANELS })); return false; }
    const panelId = crypto.randomUUID(); const entries = new Map(entriesRef.current); entries.set(panelId, { panelId, restoreKey: view.restoreKey }); updateEntries(entries);
    if (state) setInitialStates(previous => new Map(previous).set(panelId, state));
    const panel = api.addPanel({ id: panelId, title: view.title, component: 'extension', renderer: 'always', inactive, ...(position ? {position} : {}) });
    if (view.pinned) updatePins(new Set(pins.current).add(panelId));
    orderPinnedTabs(panel.group, isPinned);
    scheduleSave(); return true;
  };
  const shelfSource=(event:React.DragEvent)=>{
    const source=dragView.current;
    if(!source||!ready.current||source.worldId!==owner.current||source.worldId!==selectedRef.current||
      !event.dataTransfer.types.includes(PANEL_DRAG))return null;
    return launcherViewsRef.current.find(view=>!view.alreadyOpen&&componentKey(view.restoreKey)===componentKey(source.restoreKey)&&view.activation===source.activation&&view.worldId===source.worldId&&view.launchable)??null;
  };
  const overShelfDrop=(event:React.DragEvent<HTMLDivElement>)=>{
    if(!shelfSource(event)||!dock.current)return;
    event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='move';
    const result=shelfDrop(dock.current,event.currentTarget,event.clientX,event.clientY);
    setDropPreview(result?.preview??null);
  };
  const commitShelfDrop=(event:React.DragEvent<HTMLDivElement>)=>{
    const view=shelfSource(event),api=dock.current;
    if(!view||!api||event.dataTransfer.getData(PANEL_DRAG)!==componentKey(view.restoreKey))return;
    event.preventDefault();event.stopPropagation();
    const result=shelfDrop(api,event.currentTarget,event.clientX,event.clientY);
    endDrag(); if (result) open(view,result.position);
  };
  openRef.current = open;
  const openPanelPresentation=(view:View,state?:ViewState,entryRedirect=false)=>{
    if(view.worldId!==selectedRef.current)return false;
    if(view.worldId===null){setHomePresentation({key:view.restoreKey,activation:view.activation,state});return true;}
    const current = dock.current?.activePanel;
    return openRef.current(view,undefined,state,false,entryRedirect && !!current && isWorldTab(current.id));
  };
  const openPresentationRef=useRef(openPanelPresentation);openPresentationRef.current=openPanelPresentation;
  useEffect(()=>bridge.onOpenView((view,request,source)=>{
    if(view.worldId!==selectedRef.current)throw new BridgeError('unavailable','not-started');
    if(request.presentation==='dialog'){
      if(dialogRef.current||consentPending.current||chooserPending.current||document.querySelector('dialog:modal'))throw new BridgeError('limit-exceeded','not-started');
      return ()=>{
        if(view.worldId===selectedRef.current&&!dialogRef.current&&!consentPending.current&&!chooserPending.current&&!document.querySelector('dialog:modal'))setViewDialog(exactDialog(view,request.state));
      };
    }
    const api=dock.current;
    if(view.worldId!==null&&(!ready.current||owner.current!==view.worldId||!api))throw new BridgeError('unavailable','not-started');
    if(api&&view.worldId!==null&&entriesRef.current.size>=MAX_WORKSPACE_PANELS&&!api.panels.some(panel=>{
      const key=entriesRef.current.get(panel.id)?.restoreKey;
      return key?.instanceId===view.restoreKey.instanceId&&key.componentId===view.restoreKey.componentId;
    }))throw new BridgeError('limit-exceeded','not-started');
    return ()=>{
      if(view.worldId!==selectedRef.current)return;
      const api = dock.current;
      const entry = source.worldId ? entryByWorld.get(source.worldId) : null;
      const fromEntry = !!entry && componentKey(entry) === componentKey(source.restoreKey);
      const entryPanel = fromEntry && source.id !== view.id ? api?.panels.find(panel => {
        const key = entriesRef.current.get(panel.id)?.restoreKey;
        return key?.worldId === source.worldId && componentKey(key) === componentKey(source.restoreKey)
          && (isPinned(panel.id) || panel === api.activePanel);
      }) : undefined;
      if (openPresentationRef.current(view,request.state,fromEntry) && entryPanel) api?.removePanel(entryPanel);
    };
  }),[bridge,entryByWorld,setViewDialog,isPinned]);
  useEffect(() => {
    if (!createOpen || creationUnconfirmed || uploadBusy || templates.length) return;
    const controller = new AbortController();
    templateMetadata<Template[]>(bridge.client, 'catalog', controller.signal).then(catalog => {
      if (controller.signal.aborted) return;
      setTemplates(catalog);
      setTemplate(previous => catalog.some(row => row.digest === previous && !row.invalidReason)
        ? previous : catalog.find(row => !row.invalidReason)?.digest ?? '');
    }).catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [bridge, createOpen, creationUnconfirmed, uploadBusy, templates.length]);
  useEffect(() => {
    setTemplateInfo(null); setApproved(false); setCreationPermissions([]); setAccessReady(false);
    if (!createOpen || creationUnconfirmed || uploadBusy || !template || !templates.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    templateMetadata<TemplateInfo>(bridge.client, { digest: template }, signal).then(async info => {
      if (signal.aborted) return;
      const permissions = await creationAccess(bridge, info.components);
      if (signal.aborted) return;
      setTemplateInfo(info); setCreationPermissions(permissions); setAccessReady(true);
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
  useEffect(() => {
    if (!dockReady || owner.current !== selectedWorld || !selectedWorld || hadSavedLayout.current || autoOpenedEntries.current.has(selectedWorld) || !worlds.some(world => world.worldId === selectedWorld && world.active) || entriesRef.current.size) return;
    const entry = entryByWorld.get(selectedWorld); if (!entry) return;
    const view = resolveView({ worldId: selectedWorld, ...entry }, views);
    if (view) { autoOpenedEntries.current.add(selectedWorld);openRef.current(view); return; }
    const timer = setInterval(() => void refresh().catch(error => setReadError(error)), 500);
    return () => clearInterval(timer);
  }, [dockReady, selectedWorld, worlds, views, entryByWorld, refresh]);
  const action = async (work: () => Promise<unknown>) => { setBusy(true); setError(''); try { await work(); await refresh().catch(error => setReadError(error)); } catch (error) { setError(errorText(error)); } finally { setBusy(false); } };
  const selectWorld = (id: string | null) => {
    if (selectedRef.current === id) return;
    enterOnStart.current = null;
    flushLayout();
    detachWorkspace();
    setViewDialog(null);
    selectedRef.current = id; setSelectedWorld(id);
    void enqueue(client => client.client.setState({ selectedWorld: id ?? '' })).catch(error => setError(t('Workspace selection save failed: {error}', {error:formatError(error, undefined, t)})));
  };
  const importTemplate = async (file: File) => {
    uploadAbort.current?.abort();
    const abort = new AbortController(); uploadAbort.current = abort; setUploadBusy(true); setError(''); setUploadProgress('Uploading template…');
    try {
      const digest = await uploadPackage(bridge.client, file, abort.signal, percent => setUploadProgress(percent === 100 ? 'Checking package…' : `Uploading template… ${percent}%`));
      const catalog = await templateMetadata<Template[]>(bridge.client, 'catalog', abort.signal);
      const selected = catalog.find(row => row.digest === digest);
      if (!selected || selected.invalidReason) throw new Error(selected?.invalidReason ?? 'This RTW is not a World template.');
      if (!abort.signal.aborted) {
        setTemplates(catalog); setTemplate(digest); setApproved(false);
      }
    } catch (failure) { if (!abort.signal.aborted) setError(errorText(failure)); }
    finally { if (uploadAbort.current === abort) { uploadAbort.current = null; setUploadBusy(false); setUploadProgress(''); } }
  };
  const openCreate = () => {
    if (chooserPending.current) return;
    chooserPending.current = true;
    if (!pendingCreation.current) {
      setTemplates([]);
      setApproved(false); setTemplateInfo(null); setAccessReady(false); setError('');
    }
    setCreateOpen(true);
  };
  const closeCreate = () => {
    if (busy) return;
    uploadAbort.current?.abort(); uploadAbort.current = null; setUploadBusy(false); setUploadProgress('');
    chooserPending.current = false; setCreateOpen(false);
  };
  const removeWorldPanels = async (id: string) => {
    if (selectedRef.current === id) selectWorld(null);
    autoOpenedEntries.current.delete(id);
    await enqueue(client => client.resetLayout(id));
    layouts.current.delete(id); unsavedLayouts.current.delete(id);
  };
  const readWorlds = async () => await readHost(bridge,'world-sessions.list-worlds') as World[];
  const completeCreation = async (world: World, attempt: NonNullable<typeof pendingCreation.current>) => {
    // The durable World is known even if optional artwork or activation fails.
    pendingCreation.current=null;setCreationUnconfirmed(false);setCoverFile(null);
    setWorlds(rows=>[...rows.filter(row=>row.worldId!==world.worldId),world]);
    selectWorld(world.worldId);chooserPending.current=false;setCreateOpen(false);setWorldName('');
    let coverError='';
    if(attempt.cover)try {
      const updated=await bridge.client.request('world-sessions.set-metadata',{worldId:world.worldId,title:world.title,description:world.description??null,cover:attempt.cover}) as World;
      setWorlds(rows=>rows.map(row=>row.worldId===world.worldId?updated:row));
    } catch(error) { coverError=t('World created; artwork could not be confirmed. {error}', {error:formatError(error, undefined, t)}); }
    if(!world.active&&!world.pendingActive)await setWorldActive(world);
    if(coverError)setNotice(coverError);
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
      if(uploadBusy || !accessReady || !template || !templateInfo)throw new Error('Choose an installed template.');
      const cover=coverFile?await uploadImage(bridge.client,coverFile):null;
      const attempt={worldId:crypto.randomUUID(),title:worldName.trim(),cover};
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
  useEffect(()=>bridge.onIntent(async(method,args,source)=>{
    const provides=(id:string)=>source.provides.some(p=>p.id===id&&p.version===1&&p.selected);
    if (method === 'ui.web-runtime.settings' || method === 'ui.web-runtime.apply') {
      if (source.worldId !== null || source.restoreKey.componentId !== 'settings')
        throw new BridgeError('permission-denied','not-started');
      const shell = await bridge.client.request('runtime-context.selected-providers', { id: 'rintawa.host.shell', version: 1 }) as Caller[];
      if (shell.length !== 1 || shell[0].instanceId !== source.restoreKey.instanceId)
        throw new BridgeError('permission-denied','not-started');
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
        const cancel=()=>resolve(false);
        const timer=setTimeout(cancel,100000);
        const unsubscribe=bridge.onDisconnect(cancel);
        setUpdateReview({...review,decide:resolve});
        try {return await promise;}
        finally {clearTimeout(timer);unsubscribe();}
      } finally {setUpdateReview(null);consentPending.current=false;}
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
    if(method==='ui.theme.set'){
      if (source.worldId !== null || !provides('rintawa.ui.appearance') ||
          Object.keys(args).join(',') !== 'theme') throw new BridgeError('invalid-request', 'not-started');
      const theme = parseThemePreference(args.theme);
      if (!theme) throw new BridgeError('invalid-request', 'not-started');
      writeThemePreference(theme);
      setTheme(theme); return null;
    }
    if(method==='ui.locale.set'){
      if(!provides('rintawa.ui.appearance')||Object.keys(args).join(',')!=='locale'||!(args.locale===null||typeof args.locale==='string'&&normalizeLocale(args.locale)===args.locale))throw new BridgeError('invalid-request','not-started');
      setLocalePreference(source.worldId,args.locale as ReturnType<typeof normalizeLocale>);return null;
    }
    if(method==='ui.create-world'){
      const homeRenderer=provides('rintawa.ui.home.renderer');
      const toolVisible=()=>{const target=dialogRef.current?.target;return source.launchable&&(homeAppRef.current===source.id&&selectedRef.current===null||target?.kind==='host-tool'&&target.key.worldId===null&&target.key.instanceId===source.restoreKey.instanceId&&target.key.componentId===source.restoreKey.componentId&&target.activation===source.activation);};
      const visibleTool=toolVisible();
      if(source.worldId!==null||(!homeRenderer&&!visibleTool)||Object.keys(args).some(key=>key!=='template')||(args.template!==undefined&&(typeof args.template!=='string'||!/^sha256:[0-9a-f]{64}$/.test(args.template))))throw new BridgeError('invalid-request','not-started');
      if(chooserPending.current)throw new BridgeError('limit-exceeded','not-started');
      chooserPending.current=true;
      try{
        if(typeof args.template==='string'){
          const catalog=await templateMetadata<Template[]>(bridge.client, 'catalog');
          if(!catalog.some(row=>row.digest===args.template&&!row.invalidReason))throw new BridgeError('invalid-request','not-started');
          if(!homeRenderer&&!toolVisible())throw new BridgeError('unavailable','not-started');
          setTemplates(catalog);setTemplate(args.template);
        } else setTemplates([]);
        setApproved(false);setTemplateInfo(null);setAccessReady(false);setCreateOpen(true);return null;
      }catch(error){chooserPending.current=false;throw error;}
    }
    if(source.worldId!==null||!provides('rintawa.ui.home.renderer'))throw new BridgeError('invalid-request','not-started');
    if(method==='ui.open-world'&&Object.keys(args).join(',')==='worldId'&&typeof args.worldId==='string'){
      const {worlds}=await refresh();
      if(!worlds.some(world=>world.worldId===args.worldId))throw new BridgeError('invalid-request','not-started');
      selectWorld(args.worldId);return null;
    }
    throw new BridgeError('invalid-request','not-started');
  }),[bridge,refresh]);
  const selected = worlds.find(world => world.worldId === selectedWorld);
  const storedViews=storedCatalog?.worldId===selectedWorld?storedCatalog?.views??[]:[];
  const panelMetadata=new Map(storedViews.map(view=>[componentKey(view.restoreKey),view]));
  useEffect(() => {
    if (!dockReady || layoutWorld !== selectedWorld) return;
    const metadata = new Map((worldActive ? views.filter(view => view.worldId === selectedWorld) : storedViews)
      .map(view => [componentKey(view.restoreKey), view]));
    const api = dock.current;
    const updated = new Set(pins.current);
    for (const panel of api?.panels ?? []) {
      const key = entriesRef.current.get(panel.id)?.restoreKey;
      const view = key && metadata.get(componentKey(key));
      if (view?.pinned) updated.add(panel.id);
      else if (view?.pinned === false) updated.delete(panel.id);
    }
    if (updated.size === pins.current.size && [...updated].every(id => pins.current.has(id))) return;
    updatePins(updated);
    api?.groups.forEach(group => orderPinnedTabs(group, isPinned));
    scheduleSave();
  }, [dockReady, layoutWorld, selectedWorld, worldActive, views, storedCatalog, isPinned, updatePins, scheduleSave]);
  const available:PanelCandidate[]=(worldActive?views:storedViews).filter(view=>view.launchable&&view.worldId===selectedWorld&&selectedWorld!==null);
  const home = selectedWorld === null;
  const homeApps = views.filter(view => view.worldId === null && view.launchable);
  const visibleHomeApps=activeHomeApp&&!activeHomeApp.launchable?[...homeApps,activeHomeApp]:homeApps;
  const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  const worldPanels = [...entries.values()].filter(panel => panel.restoreKey.worldId === selectedWorld);
  // A pinned entry can also be reopened while onboarding is incomplete.
  const entry = selectedWorld ? entryByWorld.get(selectedWorld) : null;
  const workspaceViews = available.filter(view =>
    view.pinned || !(entry && componentKey(view.restoreKey) === componentKey(entry)));
  const navigationViews:LauncherItem[]=workspaceViews.map(view=>({...view,alreadyOpen:worldPanels.some(panel=>
    componentKey(panel.restoreKey)===componentKey(view.restoreKey))}))
    .sort((a,b)=>a.title.localeCompare(b.title)||componentKey(a.restoreKey).localeCompare(componentKey(b.restoreKey)));
  launcherViewsRef.current=navigationViews;
  const launcher: Launcher = {views:navigationViews,ready:dockReady&&!!selectedWorld&&entryByWorld.has(selectedWorld),onOpen:(source,position)=>{
    const current=launcherViewsRef.current.find(view=>view.worldId===source.worldId&&componentKey(view.restoreKey)===componentKey(source.restoreKey)&&view.activation===source.activation);
    if(current?.launchable)open(current,position);
  },onDragStart:startDrag,onDragEnd:endDrag,onShown:()=>{if(!worldActive)refreshStoredCatalog();}};
  const settingsWorld = selected?.active && selected.pendingActive !== false ? selected : null;
  const { view: dialogView, canDock: canDockDialog, providerTarget, settingsScope } =
    resolveDialog(viewDialog, views, selectedWorld, settingsWorld != null, dockReady);
  const openDialogPanel=()=>{
    if(dialogView&&canDockDialog&&openPanelPresentation(dialogView,viewDialog?.state))setViewDialog(null);
  };
  const section = activePanelId === 'world-settings' ? 'settings'
    : !activePanelId || activePanelId === 'world-overview' ? 'overview' : null;
  const homeRenderer = selectedView(views, null, 'rintawa.ui.home.renderer');
  const shellRenderer = selectedView(views, null, 'rintawa.host.shell');
  const ownsHomeRenderer = homeRenderer && homeRenderer.restoreKey.instanceId === shellRenderer?.restoreKey.instanceId;
  const worldRenderer = settingsWorld ? selectedView(views, selectedWorld, SETTINGS_RENDERER) : null;
  const showWorldHome = !!selected && section !== null;
  function enterWorld() {
    if (!selected) return;
    if (!selected.active) {
      enterOnStart.current = selected.worldId;
      void setWorldActive(selected);
      return;
    }
    if (!focusWorkspacePanel()) dockArea.current?.querySelector<HTMLButtonElement>('.workspace-add-tab')?.click();
  }
  const activePanel = dock.current?.activePanel;
  const controls = <><UpdateIndicator bridge={bridge} views={views}/><WorldActions hostTools={selectedWorld?homeApps.map(view=>({id:view.id,title:view.title,open:()=>setViewDialog({target:{kind:'host-tool',key:view.restoreKey,activation:view.activation},title:view.title,state:{scopeId:'world:'+selectedWorld}})})):[]} canCloseView={!!activePanel && !isPinned(activePanel.id)} closeView={()=>{
    const current = dock.current?.activePanel;
    if (current && !isPinned(current.id)) current.api.close();
  }} bridge={bridge} world={home ? null : selected ?? null} settings={() => setViewDialog({target:{kind:'provider',contract:SETTINGS_RENDERER,scope:selectedWorld},title:'Settings'})} refresh={refresh} deleted={removeWorldPanels} stopping={id => setWorlds(rows => rows.map(row => row.worldId === id ? { ...row, pendingActive: false } : row))} fail={failure => setError(errorText(failure))} reset={async () => {
          const id=selectedRef.current;if(!id)return;
          flushLayout();detachWorkspace();autoOpenedEntries.current.delete(id);
          try { await enqueue(client => client.resetLayout(id)); layouts.current.set(id,null);unsavedLayouts.current.delete(id);setNotice('Layout reset'); }
          finally { if(selectedRef.current===id)setLayoutAttempt(value=>value+1); }
        }} /></>;
  return <Context.Provider value={{ showingWorldPage:showWorldHome, showTabTitles:theme.design['tab-labels'] === 'title', pinnedPanels, settingsIcon:worldRenderer?.icon ?? selectedView(views, null, SETTINGS_RENDERER)?.icon, launcher, bridge, entries, views, selectedWorld, initialStates, panelMetadata, liveWorlds: new Set(worlds.filter(world => world.active && world.pendingActive !== false).map(world => world.worldId)) }}><main className="shell" data-rtw-view="shell">
    <nav className="world-rail" aria-label={tr('Worlds')}>
      <button className={`home-button rail-button${home ? ' selected' : ''}`} aria-label={tr('Home')} title={tr('Home')} disabled={!loaded} onClick={() => selectWorld(null)}><Logo /></button>
      <div className="rail-divider" />
      <div className="rail-worlds">{worlds.map(world => <button key={world.worldId} title={world.title} aria-label={tr('Open world {name}',{name:world.title})} aria-current={selectedWorld === world.worldId ? 'page' : undefined} disabled={!loaded} className={`world-button rail-button${selectedWorld === world.worldId ? ' selected' : ''}`} onClick={() => selectWorld(world.worldId)}><span><AssetImage viewable={false} client={bridge.client} reference={world.cover} alt="" className="world-cover" fallback={initials(world.title) || <Icon name="world" />} /></span>{world.pendingActive!==null ? <i className="active-dot pending" aria-label={tr(world.pendingActive?'Starting':'Stopping')} /> : world.active && <i className="active-dot" aria-label={tr('Active')} />}</button>)}</div>
      <button className="rail-button add-world" title={tr('New World')} aria-label={tr('New World')} disabled={!loaded || busy} onClick={openCreate}><Icon name="plus" size={24} /></button>
      <div className="rail-bottom"><LaunchControls bridge={bridge} />{bridge.access === 'private' && <button className="rail-button utility" aria-label={tr('Log out')} title={tr('Log out')} onClick={() => void bridge.logout().then(() => location.reload())}><Icon name="logout" /></button>}</div>
    </nav>
    <section className="shell-body">
      {home && <section className="home-page" aria-label={tr('Home')}><header className="home-topbar"><nav className="home-apps" aria-label={tr('Home apps')}><button aria-current={!activeHomeApp?'page':undefined} onClick={()=>setHomePresentation(null)}>{tr('Worlds')}</button>{visibleHomeApps.map(view=><button key={view.id} aria-current={activeHomeApp?.id===view.id?'page':undefined} onClick={()=>setHomePresentation({key:view.restoreKey,activation:view.activation})}>{tr(view.title)}</button>)}</nav><div className="world-actions">{controls}</div></header>
        <Surface bridge={bridge} view={activeHomeApp ?? homeRenderer} onFrame={!activeHomeApp && ownsHomeRenderer ? bindHomeTheme : undefined} label={activeHomeApp?.title ?? tr('Home')} state={activeHomeApp&&activeHomeApp.activation===homePresentation?.activation?homePresentation.state:undefined} onClose={activeHomeApp?()=>setHomePresentation(null):undefined}/>
      </section>}
      <section className={`world-workspace${home ? ' hidden-workspace' : ''}${dragging ? ' workspace-dragging' : ''}`} data-rtw-view="workspace" aria-hidden={home}>
        <header className="world-topbar"><div className="world-title"><Icon name="world" size={18} /><strong>{selected?.title ?? tr('World unavailable')}</strong></div><div className="world-actions">{selected && <button hidden={section === 'overview' && !selected.active && selected.pendingActive === null} className={`world-power${selected.active ? ' running' : ''}`} title={tr(selected.active ? 'Stop World; unfinished work may be discarded' : 'Start World')} disabled={busy || selected.pendingActive !== null} onClick={() => void setWorldActive(selected)}><Icon name="power" size={15} />{tr(selected.pendingActive !== null ? 'Working…' : selected.active ? 'Stop World' : 'Start World')}</button>}{!home && controls}</div></header>
        <Notice level="error" message={selected?.lastError ?? ''} />
        <div className={`world-desk${showWorldHome ? ' showing-world-home' : ''}${dragging ? ' dragging' : ''}`}>
        <div className="dock-area" ref={dockArea} data-layout-status={notice==='Layout saved'?'saved':notice==='Saving layout…'?'saving':undefined} onDragOverCapture={overShelfDrop} onDropCapture={commitShelfDrop} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setDropPreview(null);}}>{loaded && selectedWorld && layoutWorld === selectedWorld && <DockviewReact key={`${selectedWorld}:${epoch}`} components={components} defaultTabComponent={WorkspaceTab} leftHeaderActionsComponent={WorkspaceLauncher} onReady={onReady} theme={theme.mode === 'dark' ? themeDark : themeLight} defaultRenderer="always" disableFloatingGroups getTabContextMenuItems={({panel})=>{
          if (isPinned(panel.id)) return [];
          const entry=entriesRef.current.get(panel.id);
          const view=entry?resolveView(entry.restoreKey,viewsRef.current):null;
          const stored=entry?panelMetadata.get(componentKey(entry.restoreKey)):null;
          const candidate=worldActive?view:stored?.launchable?stored:null;
          if(!candidate)return ['close'];
          return ['close',...(view&&worldActive?[{label:tr('Open as dialog'),action:()=>setViewDialog(exactDialog(view,initialStates.get(panel.id)))}]:[]),
            {label:tr('Duplicate to right'),action:()=>open(candidate,{referencePanel:panel.id,direction:'right'},undefined,true)}];
        }} />}{dragging&&dragView.current&&<div className="workspace-drop-shield"/>}{dropPreview&&<div className="workspace-drop-preview" style={dropPreview}/>}</div>
        {selected && section === 'overview' && <WorldHome key={`overview/${selected.worldId}`} bridge={bridge} world={selected}
          enter={enterWorld} canEnter={!busy && (!selected.active || launcher.ready || !!worldPanels.length)} />}
        {selected && <WorldSettings visible={section === 'settings'} key={`settings/${selected.worldId}`} bridge={bridge} world={selected}
          extensionSettings={extensionSettings} selectSettings={page => setExtensionSettings(page === 'extensions')} renderer={worldRenderer}
          start={() => void setWorldActive(selected)}
          saved={updated => { setWorlds(rows => rows.map(row => row.worldId === updated.worldId ? updated : row)); void refresh().catch(setReadError); }} />}
        {!home && layoutFailure && <div className="world-layout-error"><Status error>{tr(layoutFailure)}</Status><Button onClick={()=>{detachWorkspace();setLayoutAttempt(value=>value+1);}}>{tr('Retry layout')}</Button></div>}
        </div>
      </section>
      {(disconnected || reconnecting) ? <div className={reconnecting?"shell-progress":"shell-error"} role={reconnecting?"status":"alert"}><span>{tr(reconnecting ? "Connection closed. Reconnecting…" : "Connection closed. Reconnect to restore saved work.")}</span><button disabled={reconnecting} onClick={onReconnect}>{tr(reconnecting?"Reconnecting…":"Reconnect")}</button></div> : readError ? (
        ((readError instanceof Error && readError.message==='channel-closed') && (!error || error===userError('channel-closed'))) || (!error && readError instanceof BridgeError && ['unavailable', 'limit-exceeded'].includes(readError.code) && worlds.some(world=>world.pendingActive!==null))
          ? <div className="shell-progress" role="status">{tr(readError instanceof Error && readError.message==='channel-closed'?'Restoring connection…':'World is starting or stopping. Checking status…')}</div>
          : <div className="shell-error" role="alert"><span>{formatError(readError, locale, t)}</span><button onClick={() => setReadError(null)} aria-label={tr('Dismiss error')}><Icon name="close" size={16} /></button>{!!readError && <button onClick={() => void refresh().catch(failure=>setReadError(failure))}>{tr('Retry reads')}</button>}</div>
      ) : null}
    </section>
    <Notice level="error" message={!createOpen && !disconnected && !reconnecting && error !== userError('channel-closed') ? tr(error) : ''} />
    {viewDialog&&<ViewDialog bridge={bridge} view={dialogView} title={tr(viewDialog.title)} state={viewDialog.state}
      onClose={()=>setViewDialog(null)} onOpenPanel={canDockDialog?openDialogPanel:undefined}
      headerActions={providerTarget&&<SettingsScopePicker world={settingsWorld} scope={settingsScope} onChange={scope=>setViewDialog({...viewDialog,target:{...providerTarget,scope}})}/>}/>}
    {secretDialog && <Secrets bridge={bridge} reference={secretDialog.reference} close={()=>{setSecretDialog(null);consentPending.current=false;}} />}
    {updateReview && <UpdatePermissions bridge={bridge} review={updateReview} failed={()=>setError(t('Could not confirm permissions. Check the installed build and its access.'))}/>}
    {permissionRequest && <Permissions bridge={bridge} source={permissionRequest} scopeTitle={permissionRequest.view.worldId ? worlds.find(w => w.worldId === permissionRequest.view.worldId)?.title ?? permissionRequest.view.worldId : tr('Home')} close={closePermissions} />}
    <Dialog open={createOpen} title={tr('Create a world')} onClose={closeCreate}>{creationUnconfirmed?<section><p>{tr('The creation request may already have saved a World. Check its exact identity before creating another.')}</p>{error&&<Status error>{tr(error)}</Status>}<footer><Button disabled={busy} onClick={closeCreate}>{tr('Close and review Worlds')}</Button><Button disabled={busy} onClick={discardCreationReview}>{tr('Discard this review')}</Button><Button className="primary" disabled={busy} onClick={()=>void createWorld()}>{tr('Check created world')}</Button></footer></section>:<form onSubmit={event => { event.preventDefault(); void createWorld(); }}>
      <label htmlFor="world-template">{tr('Template')}</label><input ref={fileInput} className="template-file" type="file" accept=".rtw" hidden disabled={uploadBusy || busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importTemplate(file); }} /><select id="world-template" value={template} disabled={busy || uploadBusy} onChange={event => { if (event.target.value === '__file__') fileInput.current?.click(); else setTemplate(event.target.value); }}>{!templates.length && <option value="">{tr('No installed templates')}</option>}{templates.map(row => <option key={row.digest} value={row.digest} disabled={!!row.invalidReason}>{row.name}{templates.some(other=>other!==row && other.name===row.name) && ' · '+row.digest.slice(7,15)}{row.invalidReason ? tr(' · unavailable') : ''}</option>)}<option value="__file__">{tr('From file (.rtw)…')}</option></select>
      {uploadProgress && <Status>{uploadProgress.startsWith('Uploading template… ')?tr('Uploading template… {percent}%',{percent:parseInt(uploadProgress.slice('Uploading template… '.length),10)}):tr(uploadProgress)}</Status>}
      <label htmlFor="world-name">{tr('World name')}</label><Input id="world-name" value={worldName} onChange={event => setWorldName(event.target.value)} placeholder={tr('Give your world a name')} autoFocus disabled={busy} />
      <label>{tr('Cover (PNG)')}<FileInput accept="image/png" disabled={busy} onChange={event=>setCoverFile(event.target.files?.[0]??null)} /></label>{coverPreview&&coverFile&&<img className="world-cover-preview" src={coverPreview} alt={tr('World cover')} tabIndex={0} onClick={()=>setViewer({preview:{blob:coverFile,name:coverFile.name}})} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();setViewer({preview:{blob:coverFile,name:coverFile.name}});}}}/>}
      {templateInfo && <details className="template-requirements"><summary>{tr('Included extensions and permissions')}</summary>{templateInfo.components.map(slot => <p key={slot.slot}>{slot.packageId ?? slot.slot} {slot.version}</p>)}<ul>{templateInfo.requestedGrants.map(grant => <li key={`${grant.slot}/${grant.componentId}/${grant.permission}`}>{grant.slot}/{grant.componentId}: {grant.permission}{grant.permission==='published-preference-write'&&tr(' (changes shared settings for all worlds)')}</li>)}{creationPermissions.flatMap(p=>[...p.httpOrigins.map(origin=><li key={`${p.slot}/${p.componentId}/http/${origin}`}>{p.slot}/{p.componentId}: {tr('connect to {origin}',{origin})}</li>),...p.secretRead.map(path=><li key={`${p.slot}/${p.componentId}/secret/${path}`}>{p.slot}/{p.componentId}: {tr('read saved credential {path}',{path})}</li>)])}</ul></details>}
      {(!!templateInfo?.requestedGrants.length||!!creationPermissions.length) && <label className="template-approval"><input type="checkbox" checked={approved} disabled={busy} onChange={event => setApproved(event.target.checked)} /> {tr('Allow the listed permissions in this World')}</label>}
      {error && <Status error>{tr(error)}</Status>}<footer><Button disabled={busy} onClick={closeCreate}>{tr('Cancel')}</Button><Button type="submit" className="primary" disabled={busy || uploadBusy || !worldName.trim() || !templateInfo || !accessReady || ((!!templateInfo.requestedGrants.length || !!creationPermissions.length) && !approved)}>{tr('Create world')}</Button></footer></form>}</Dialog>
    {viewer&&<ImageViewerPopup image={viewer} onClose={()=>setViewer(null)}/>}
  </main></Context.Provider>;
}
