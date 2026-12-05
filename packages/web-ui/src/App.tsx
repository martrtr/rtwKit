import { Secrets } from './Secrets';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { DockviewReact, themeDark, themeLight, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps, type IDockviewPanelHeaderProps, type AddPanelPositionOptions } from 'dockview-react';
import { BridgeError, RootBridge, resolveView, type View, type Theme, type ViewState, type PermissionRequest, type AssetRef } from '@rintawa/bridge';
import { observeResource, type Observation } from '@rintawa/domain';
import { AssetImage, uploadImage, Button, Dialog, Icon, Input, Status, userError } from '@rintawa/ui';
import logo from './assets/logo.png';
import { WorldActions } from './WorldActions';
import { Surface, selectedView } from './Surface';
import { creationAccess, type CreationPermission, type TemplateComponent } from './creation-access';
import { createWorldOnce, findCreatedWorld } from './world-creation';
import { Permissions } from './Permissions';
import { uploadPackage } from '@rintawa/ui/packages';
import { readLayout, type SavedPanel, type SavedLayout } from './layout';
import { PanelLabel } from './PanelLabel';
import { shelfDrop, type ShelfDrop } from './shelf-drop';

type Template = { digest: string; name: string; description: string; invalidReason: string | null };
type TemplateInfo = { components: TemplateComponent[]; composition: { requestedGrants: { slot: string; componentId: string; permission: string }[] }; hostRequirements: { artifact: string; componentId: string; target: string }[] };
type World = { worldId: string; title: string; description?: string | null; cover?: AssetRef | null; active: boolean; pendingActive: boolean | null; lastError: string | null };
type Workspace = { bridge: RootBridge; entries: Map<string, SavedPanel>; views: View[]; selectedWorld: string | null; initialStates: Map<string, ViewState>; liveWorlds: Set<string>; panelIcons: Map<string, NonNullable<View['icon']>> };
const Context = createContext<Workspace | null>(null);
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
  const workspace = useContext(Context)!; const container = useRef<HTMLDivElement>(null); const [failure, setFailure] = useState(''); const [attempt, setAttempt] = useState(0);
  const entry = workspace.entries.get(api.id); const view = entry ? resolveView(entry.restoreKey, workspace.views) : null;
  const matches = !!entry && entry.restoreKey.worldId === workspace.selectedWorld;
  const live = !!entry?.restoreKey.worldId && workspace.liveWorlds.has(entry.restoreKey.worldId);
  useEffect(() => {
    if (!view || !matches || !live || !container.current) return;
    const abort = new AbortController(); let disposed = false; let mounted: { close: () => Promise<void> } | undefined; setFailure('');
    workspace.bridge.mount(view.id, container.current, () => { if (!disposed) setFailure('This view closed its channel.'); }, workspace.initialStates.get(api.id), abort.signal).then(binding => {
      if (disposed) void binding.close().catch(() => {}); else mounted = binding;
    }).catch(error => { if (!disposed) setFailure(errorText(error)); });
    return () => { disposed = true; abort.abort(); void mounted?.close().catch(() => {}); };
  }, [workspace.bridge, view?.id, matches, live, attempt, workspace.initialStates.get(api.id)]);
  return <div className="extension-panel"><div ref={container} className="frame-container" />{(!view || !matches || !live || failure) && <div className="panel-placeholder">
    <h2>{!matches ? 'Another World' : !live ? 'World stopped' : !view ? 'View unavailable' : 'View disconnected'}</h2>
    <p>{!matches ? 'Select the saved World to open this view.' : !live ? 'Start this World to reopen its views.' : !view ? 'The saved component is missing, inactive or ambiguous.' : failure}</p>
    {!!view && matches && live && <Button onClick={() => setAttempt(value => value + 1)}>Reopen view</Button>}
  </div>}</div>;
}
function WorkspaceTab({api,tabLocation}: IDockviewPanelHeaderProps) {
  const workspace=useContext(Context)!;
  const entry=workspace.entries.get(api.id);
  const view=entry?resolveView(entry.restoreKey,workspace.views):null;
  const title=view?.title ?? api.title ?? 'Panel';
  return <div className="workspace-tab" data-panel-id={api.id} title={title} aria-label={title}
    onPointerDown={event=>{if(event.button===1)event.preventDefault();}}
    onAuxClick={event=>{if(event.button===1){event.preventDefault();event.stopPropagation();api.close();}}}>
    <PanelLabel title={title} icon={view?.icon ?? (entry&&workspace.panelIcons.get(entry.restoreKey.instanceId))} showTitle={tabLocation==='headerOverflow'}/>
  </div>;
}
const PANEL_DRAG = 'application/x-rintawa-workspace-view';
const components = { extension: ExtensionPanel };
export function App({ bridge, disconnected, reconnecting, onReconnect }: { bridge: RootBridge; disconnected: boolean; reconnecting: boolean; onReconnect: () => void }) {
  const bridgeRef = useRef(bridge); bridgeRef.current = bridge;
  const [worlds, setWorlds] = useState<World[]>([]); const [views, setViews] = useState<View[]>([]); const [selectedWorld, setSelectedWorld] = useState<string | null>(null);
  const [entries, setEntries] = useState(new Map<string, SavedPanel>()); const entriesRef = useRef(entries); const [theme, setTheme] = useState<Theme>({ mode: 'dark' });
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]); const [template, setTemplate] = useState(''); const [templateInfo, setTemplateInfo] = useState<TemplateInfo | null>(null); const [approved, setApproved] = useState(false);
  const [entryByWorld, setEntryByWorld] = useState(new Map<string, { instanceId: string; componentId: string } | null>());
  const [initialStates, setInitialStates] = useState(new Map<string, ViewState>());
  const openRef = useRef<(view: View, position?: AddPanelPositionOptions, state?: ViewState) => void>(() => {});
  const viewsRef=useRef(views);viewsRef.current=views;
  const dragView=useRef<View | null>(null);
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
  const startDrag=(event:React.DragEvent,view:View)=>{
    if(!ready.current||owner.current!==view.worldId){event.preventDefault();return;}
    dragView.current=view;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData(PANEL_DRAG,view.id);setDragging(true);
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
  const [permissionRequest, setPermissionRequest] = useState<{ view: View; request: PermissionRequest } | null>(null);
  const [secretDialog, setSecretDialog] = useState<{reference?:string}|null>(null);
  const consentPending = useRef(false);
  useEffect(()=>bridge.onSecretPromptEnded(reference=>setSecretDialog(current=>{if(current?.reference===reference){consentPending.current=false;return null;}return current;})),[bridge]);
  useEffect(() => bridge.onSecretPrompt(reference => { if(consentPending.current)return false;consentPending.current=true;setSecretDialog({reference});return true; }), [bridge]);
  const closePermissions = useCallback(() => { setPermissionRequest(null); consentPending.current = false; }, []);
  useEffect(() => bridge.onPermissionRequest((view, request) => {
    if (consentPending.current) return false;
    consentPending.current = true; setPermissionRequest({ view, request }); return true;
  }), [bridge]);
  const [settings, setSettings] = useState<{ scope: string | null } | null>(null);
  const [homeApp, setHomeApp] = useState<string | null>(null);
  const homeAppRef=useRef(homeApp);homeAppRef.current=homeApp;
  const [notice, setNotice] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const dock = useRef<DockviewApi | null>(null);
  const ready = useRef(false); const dirty = useRef(false); const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loaded, setLoaded] = useState(false); const initialized=useRef(false);
  const [layoutWorld, setLayoutWorld] = useState<string | null>(null);
  const [panelIcons,setPanelIcons]=useState(new Map<string,NonNullable<View['icon']>>());
  const owner = useRef<string | null>(null);
  const saved = useRef<SavedLayout | null>(null);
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
      read:async()=>({catalog:await bridge.list(),worlds:await readHost(bridge,'world-sessions.list-worlds') as World[],initialState:initialized.current?undefined:await bridge.client.getState()}),
      apply:value=>{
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
  useEffect(() => { bridge.theme(theme); }, [bridge, theme]);
  useEffect(() => {
    setReadError(null);
    setError(current=>current===userError("channel-closed")||current===userError("unavailable")?"":current);
    return bridge.onDisconnect(() => {
      setSecretDialog(null);setPermissionRequest(null);consentPending.current=false;
      setViews([]);setReadError(null);
    });
  }, [bridge]);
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
    const value = readLayout({ version: 1, panels, dockview: api.toJSON() }, world);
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
      setError(`Layout save failed: ${errorText(error)}`); if (owner.current === world) { setNotice(''); dirty.current = true; }
    });
  }, [enqueue]);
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
    endDrag(); generation.current++; dock.current = null; owner.current = null; ready.current = false; dirty.current = false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setDockReady(false); setLayoutWorld(null); setPanelIcons(new Map()); setLayoutFailure(''); setNotice(''); saved.current = null;
    updateEntries(new Map()); setInitialStates(new Map());
  }, [updateEntries,endDrag]);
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
        layouts.current.set(world, layout); saved.current = layout;
        updateEntries(new Map(layout?.panels.map(panel=>[panel.panelId,panel])));
        owner.current = world; setLayoutFailure(''); setLayoutWorld(world);
      } catch (error) {
        if (!cancelled && selectedRef.current === world && generation.current === epoch) setLayoutFailure(errorText(error));
      }
    };
    void restore();
    return () => { cancelled = true; };
  }, [bridge, selectedWorld, layoutAttempt, updateEntries]);
  const panelInstances=[...new Set([...entries.values()].map(panel=>panel.restoreKey.instanceId))].sort().join(',');
  const worldActive=worlds.some(world=>world.worldId===selectedWorld&&world.active);
  useEffect(()=>{
    if(!selectedWorld||layoutWorld!==selectedWorld||!panelInstances)return;
    const world=selectedWorld,epoch=generation.current;
    let cancelled=false;
    void bridge.panelIcons(world,panelInstances.split(',')).then(icons=>{
      if(!cancelled&&selectedRef.current===world&&generation.current===epoch)setPanelIcons(new Map(Object.entries(icons)));
    }).catch(()=>{ /* Missing presentation never blocks layout restoration. */ });
    return()=>{cancelled=true;};
  },[bridge,selectedWorld,layoutWorld,panelInstances,worldActive]);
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
    ready.current = true; setDockReady(true);
    const current = () => dock.current === api && owner.current === world && generation.current === epoch;
    api.onDidActivePanelChange(() => { if (current()) scheduleSave(); });
    api.onDidRemovePanel(panel => {
      if (!current()) return;
      autoOpenedEntries.current.add(world);
      const entries = new Map(entriesRef.current); entries.delete(panel.id); updateEntries(entries); scheduleSave();
    });
    api.onDidLayoutChange(() => { if (current()) scheduleSave(); });
    if (unsavedLayouts.current.has(world)) scheduleSave();
  }, [selectedWorld, epoch, scheduleSave, updateEntries,endDrag]);
  const open = (view: View, position?: AddPanelPositionOptions, state?: ViewState, duplicate = false) => {
    const api = dock.current; if (!api || !ready.current || owner.current !== view.worldId || view.worldId !== selectedRef.current) return;
    if (!duplicate) {
      const existing = api.panels.find(panel => { const key = entriesRef.current.get(panel.id)?.restoreKey; return key?.worldId === view.restoreKey.worldId && key.instanceId === view.restoreKey.instanceId && key.componentId === view.restoreKey.componentId; });
      if (existing) { if (state) setInitialStates(previous => new Map(previous).set(existing.id, state)); existing.api.setActive(); return; }
    }
    if (api.panels.length >= 32) { setError('The workspace supports up to 32 panels.'); return; }
    const panelId = crypto.randomUUID(); const entries = new Map(entriesRef.current); entries.set(panelId, { panelId, restoreKey: view.restoreKey }); updateEntries(entries);
    if (state) setInitialStates(previous => new Map(previous).set(panelId, state));
    api.addPanel({ id: panelId, title: view.title, component: 'extension', renderer: 'always', ...(position ? {position} : {}) }); scheduleSave();
  };
  const shelfSource=(event:React.DragEvent)=>{
    const source=dragView.current;
    if(!source||!ready.current||source.worldId!==owner.current||source.worldId!==selectedRef.current||
      !event.dataTransfer.types.includes(PANEL_DRAG))return null;
    return viewsRef.current.find(view=>view.id===source.id&&view.activation===source.activation&&view.worldId===source.worldId&&view.launchable)??null;
  };
  const overShelfDrop=(event:React.DragEvent<HTMLDivElement>)=>{
    if(!shelfSource(event)||!dock.current)return;
    event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='move';
    const result=shelfDrop(dock.current,event.currentTarget,event.clientX,event.clientY);
    setDropPreview(result?.preview??null);
  };
  const commitShelfDrop=(event:React.DragEvent<HTMLDivElement>)=>{
    const view=shelfSource(event),api=dock.current;
    if(!view||!api||event.dataTransfer.getData(PANEL_DRAG)!==view.id)return;
    event.preventDefault();event.stopPropagation();
    const result=shelfDrop(api,event.currentTarget,event.clientX,event.clientY);
    endDrag();if(result)open(view,result.position);
  };
  openRef.current = open;
  useEffect(() => bridge.onNavigate((view, state, source) => {
    if (view.worldId !== selectedRef.current) return;
    const current = dock.current?.activePanel;
    const key = current && entriesRef.current.get(current.id)?.restoreKey;
    openRef.current(view, undefined, state);
    const entry=source.worldId?entryByWorld.get(source.worldId):null;
    if (entry?.instanceId===source.restoreKey.instanceId && entry.componentId===source.restoreKey.componentId && current && key?.worldId === source.worldId && key.instanceId === source.restoreKey.instanceId && key.componentId === source.restoreKey.componentId && source.id !== view.id) dock.current?.removePanel(current);
  }), [bridge, entryByWorld]);
  useEffect(() => {
    if (!createOpen||creationUnconfirmed) return;
    let cancelled = false; setTemplateInfo(null); setApproved(false);
    readHost(bridge, 'world-sessions.list-templates').then(rows => { if (!cancelled) { const catalog = rows as Template[]; setTemplates(catalog); setTemplate(previous => catalog.some(row => row.digest === previous && !row.invalidReason) ? previous : catalog.find(row => !row.invalidReason)?.digest ?? ''); } }).catch(error => { if (!cancelled) setError(errorText(error)); });
    return () => { cancelled = true; };
  }, [bridge, createOpen, creationUnconfirmed]);
  useEffect(() => {
    let cancelled = false; setTemplateInfo(null); setApproved(false);setCreationPermissions([]);setAccessReady(false);
    if (createOpen && !creationUnconfirmed && template) readHost(bridge, 'world-sessions.template-info', { digest: template }).then(async value => { const info=value as TemplateInfo;const permissions=await creationAccess(bridge,info.components);if(!cancelled){setTemplateInfo(info);setCreationPermissions(permissions);setAccessReady(true);} }).catch(error => { if (!cancelled) setError(errorText(error)); });
    return () => { cancelled = true; };
  }, [bridge, createOpen, template, creationUnconfirmed]);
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
    if (!dockReady || owner.current !== selectedWorld || !selectedWorld || saved.current !== null || autoOpenedEntries.current.has(selectedWorld) || !worlds.some(world => world.worldId === selectedWorld && world.active) || [...entriesRef.current.values()].some(panel => panel.restoreKey.worldId === selectedWorld)) return;
    const entry = entryByWorld.get(selectedWorld); if (!entry) return;
    const view = resolveView({ worldId: selectedWorld, ...entry }, views);
    if (view) { autoOpenedEntries.current.add(selectedWorld);openRef.current(view); return; }
    const timer = setInterval(() => void refresh().catch(error => setReadError(error)), 500);
    return () => clearInterval(timer);
  }, [dockReady, selectedWorld, worlds, views, entryByWorld, refresh]);
  const action = async (work: () => Promise<unknown>) => { setBusy(true); setError(''); try { await work(); await refresh().catch(error => setReadError(error)); } catch (error) { setError(errorText(error)); } finally { setBusy(false); } };
  const selectWorld = (id: string | null) => {
    if (selectedRef.current === id) return;
    flushLayout();
    detachWorkspace();
    selectedRef.current = id; setSelectedWorld(id);
    void enqueue(client => client.client.setState({ selectedWorld: id ?? '' })).catch(error => setError(`Workspace selection save failed: ${errorText(error)}`));
  };
  const importTemplate = async (file: File) => {
    const abort = new AbortController(); uploadAbort.current = abort; setUploadBusy(true); setError(''); setUploadProgress('Uploading template…');
    try {
      const digest = await uploadPackage(bridge.client, file, abort.signal, percent => setUploadProgress(percent === 100 ? 'Checking package…' : `Uploading template… ${percent}%`));
      const catalog = await readHost(bridge, 'world-sessions.list-templates') as Template[];
      const selected = catalog.find(row => row.digest === digest);
      if (!selected || selected.invalidReason) throw new Error(selected?.invalidReason ?? 'This RTW is not a World template.');
      if (!abort.signal.aborted) { setTemplates(catalog); setTemplate(digest); setApproved(false); }
    } catch (failure) { if (!abort.signal.aborted) setError(errorText(failure)); }
    finally { if (uploadAbort.current === abort) uploadAbort.current = null; setUploadBusy(false); setUploadProgress(''); }
  };
  const openCreate = () => { if(chooserPending.current)return;chooserPending.current=true;if(!pendingCreation.current){setApproved(false);setTemplateInfo(null);setAccessReady(false);}setCreateOpen(true); };
  const closeCreate = () => { if (busy) return; uploadAbort.current?.abort(); chooserPending.current=false;setCreateOpen(false); };
  const removeWorldPanels = async (id: string) => {
    if (selectedRef.current === id) selectWorld(null);
    autoOpenedEntries.current.delete(id);
    await enqueue(client => client.resetLayout(id));
    layouts.current.delete(id); unsavedLayouts.current.delete(id);
    await refresh();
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
    } catch(error) { coverError='World created; artwork could not be confirmed. '+errorText(error); }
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
      if(!template||!templateInfo)throw new Error('Choose an installed template.');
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
    if(method==='ui.world-cover.set'){
      if(!source.worldId||source.worldId!==selectedRef.current||!source.launchable||Object.keys(args).join(',')!=='cover')throw new BridgeError('invalid-request','not-started');
      const catalog=await readHost(bridge,'world-sessions.list-worlds') as World[];
      const world=catalog.find(w=>w.worldId===source.worldId);if(!world)throw new BridgeError('invalid-request','not-started');
      await bridge.client.request('world-sessions.set-metadata',{worldId:world.worldId,title:world.title,description:world.description??null,cover:args.cover});
      await refresh();return null;
    }
    if(method==='ui.theme.set'){
      if(!provides('rintawa.ui.appearance')||Object.keys(args).join(',')!=='theme'||!args.theme||typeof args.theme!=='object'||Object.keys(args.theme).join(',')!=='mode'||!['dark','light'].some(mode=>(args.theme as Theme).mode===mode))throw new BridgeError('invalid-request','not-started');
      setTheme({mode:(args.theme as Theme).mode});return null;
    }
    if(method==='ui.create-world'){
      const homeRenderer=provides('rintawa.ui.home.renderer');
      const visibleTool=source.launchable&&homeAppRef.current===source.id&&selectedRef.current===null;
      if(source.worldId!==null||(!homeRenderer&&!visibleTool)||Object.keys(args).some(key=>key!=='template')||(args.template!==undefined&&(typeof args.template!=='string'||!/^sha256:[0-9a-f]{64}$/.test(args.template))))throw new BridgeError('invalid-request','not-started');
      if(chooserPending.current)throw new BridgeError('limit-exceeded','not-started');
      chooserPending.current=true;
      try{
        if(typeof args.template==='string'){
          const catalog=await readHost(bridge,'world-sessions.list-templates') as Template[];
          if(!catalog.some(row=>row.digest===args.template&&!row.invalidReason))throw new BridgeError('invalid-request','not-started');
          if(!homeRenderer&&(homeAppRef.current!==source.id||selectedRef.current!==null))throw new BridgeError('unavailable','not-started');
          setTemplates(catalog);setTemplate(args.template);
        }
        setApproved(false);setTemplateInfo(null);setAccessReady(false);setCreateOpen(true);return null;
      }catch(error){chooserPending.current=false;throw error;}
    }
    if(source.worldId!==null||!provides('rintawa.ui.home.renderer'))throw new BridgeError('invalid-request','not-started');
    if(method==='ui.open-world'&&Object.keys(args).join(',')==='worldId'&&typeof args.worldId==='string'){
      const catalog=await readHost(bridge,'world-sessions.list-worlds') as World[];if(!catalog.some(w=>w.worldId===args.worldId))throw new BridgeError('invalid-request','not-started');
      await refresh();selectWorld(args.worldId);return null;
    }
    throw new BridgeError('invalid-request','not-started');
  }),[bridge,refresh]);
  const selected = worlds.find(world => world.worldId === selectedWorld); const available = views.filter(view => view.launchable && view.worldId === selectedWorld && selectedWorld !== null);
  const home = selectedWorld === null;
  const homeApps = views.filter(view => view.worldId === null && view.launchable);
  const activeHomeApp = homeApps.find(view => view.id === homeApp) ?? null;
  const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  const worldPanels = [...entries.values()].filter(panel => panel.restoreKey.worldId === selectedWorld);
  // The template entry coordinates onboarding and redirects to the actual app.
  // It is not a separate app to reopen or split in the workspace.
  const entry = selectedWorld ? entryByWorld.get(selectedWorld) : null;
  const workspaceViews = available.filter(view =>
    !(entry && view.restoreKey.instanceId === entry.instanceId && view.restoreKey.componentId === entry.componentId));
  const navigationViews = workspaceViews.filter(view=>!worldPanels.some(panel=>
    panel.restoreKey.instanceId===view.restoreKey.instanceId&&panel.restoreKey.componentId===view.restoreKey.componentId))
    .sort((a,b)=>a.title.localeCompare(b.title)||a.restoreKey.instanceId.localeCompare(b.restoreKey.instanceId));
  const controls = <WorldActions canCloseView={worldPanels.length>0} closeView={()=>{
    const api=dock.current;if(!api)return;
    const active=api.activePanel;
    const panel=active&&entriesRef.current.get(active.id)?.restoreKey.worldId===selectedRef.current?active:api.panels.find(p=>entriesRef.current.get(p.id)?.restoreKey.worldId===selectedRef.current);
    if(panel)api.removePanel(panel);
  }} bridge={bridge} world={home ? null : selected ?? null} settings={() => setSettings({ scope: selectedWorld })} refresh={refresh} deleted={removeWorldPanels} stopping={id => setWorlds(rows => rows.map(row => row.worldId === id ? { ...row, pendingActive: false } : row))} fail={failure => setError(errorText(failure))} reset={async () => {
          const id=selectedRef.current;if(!id)return;
          flushLayout();detachWorkspace();autoOpenedEntries.current.delete(id);
          try { await enqueue(client => client.resetLayout(id)); layouts.current.set(id,null);unsavedLayouts.current.delete(id);setNotice('Layout reset'); }
          finally { if(selectedRef.current===id)setLayoutAttempt(value=>value+1); }
        }} />;
  return <Context.Provider value={{ bridge, entries, views, selectedWorld, initialStates, panelIcons, liveWorlds: new Set(worlds.filter(world => world.active && world.pendingActive !== false).map(world => world.worldId)) }}><main className="shell">
    <nav className="world-rail" aria-label="Worlds">
      <button className={`home-button rail-button${home ? ' selected' : ''}`} aria-label="Home" title="Home" disabled={!loaded} onClick={() => selectWorld(null)}><img src={logo} alt="Rintawa" /></button>
      <div className="rail-divider" />
      <div className="rail-worlds">{worlds.map(world => <button key={world.worldId} title={world.title} aria-label={`Open world ${world.title}`} aria-current={selectedWorld === world.worldId ? 'page' : undefined} disabled={!loaded} className={`world-button rail-button${selectedWorld === world.worldId ? ' selected' : ''}`} onClick={() => selectWorld(world.worldId)}><span><AssetImage client={bridge.client} reference={world.cover} alt="" className="world-cover" fallback={initials(world.title) || <Icon name="world" />} /></span>{world.pendingActive!==null ? <i className="active-dot pending" aria-label={world.pendingActive?"Starting":"Stopping"} /> : world.active && <i className="active-dot" aria-label="Active" />}</button>)}</div>
      <button className="rail-button add-world" title="New World" aria-label="New World" disabled={!loaded || busy} onClick={openCreate}><Icon name="plus" size={24} /></button>
      <div className="rail-bottom"><button className="rail-button utility" aria-label="Log out" title="Log out" onClick={() => void bridge.logout().then(() => location.reload())}><Icon name="logout" /></button></div>
    </nav>
    <section className="shell-body">
      {home && <section className="home-page" aria-label="Home"><header className="home-topbar"><nav className="home-apps" aria-label="Home apps"><button aria-current={!activeHomeApp?'page':undefined} onClick={()=>setHomeApp(null)}>Worlds</button>{homeApps.map(view=><button key={view.id} aria-current={activeHomeApp?.id===view.id?'page':undefined} onClick={()=>setHomeApp(view.id)}>{view.title}</button>)}</nav><div className="world-actions">{controls}</div></header>
        <Surface bridge={bridge} view={activeHomeApp ?? selectedView(views,null,'rintawa.ui.home.renderer')} label={activeHomeApp?.title ?? 'Home'}/>
      </section>}
      <section className={`world-workspace${home ? ' hidden-workspace' : ''}${dragging ? ' workspace-dragging' : ''}`} aria-hidden={home}>
        <header className="world-topbar"><div className="world-title"><Icon name="world" size={18} /><strong>{selected?.title ?? 'World unavailable'}</strong></div><nav className="world-apps" aria-label="Available panels">{navigationViews.map(view => <button className="workspace-shelf-tab" key={view.id} title={`Open ${view.title}`} aria-label={`Open ${view.title}`} disabled={!dockReady} draggable={dockReady} onDragStart={event=>startDrag(event,view)} onDragEnd={endDrag} onClick={() => open(view)}><PanelLabel title={view.title} icon={view.icon}/></button>)}</nav><div className="world-actions">{selected && <button className={`world-power${selected.active ? ' running' : ''}`} title={selected.active ? 'Stop World; unfinished work may be discarded' : 'Start World'} disabled={busy || selected.pendingActive !== null} onClick={() => void setWorldActive(selected)}><Icon name="power" size={15} />{selected.pendingActive !== null ? 'Working…' : selected.active ? 'Stop World' : 'Start World'}</button>}{!home && controls}</div></header>
        {selected?.lastError && <Status error>{selected.lastError}</Status>}
        <div className="dock-area" data-layout-status={notice==='Layout saved'?'saved':notice==='Saving layout…'?'saving':undefined} onDragOverCapture={overShelfDrop} onDropCapture={commitShelfDrop} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setDropPreview(null);}}>{loaded && selectedWorld && layoutWorld === selectedWorld && <DockviewReact key={`${selectedWorld}:${epoch}`} components={components} defaultTabComponent={WorkspaceTab} onReady={onReady} theme={theme.mode === 'dark' ? themeDark : themeLight} defaultRenderer="always" disableFloatingGroups getTabContextMenuItems={({panel})=>{
          const entry=entriesRef.current.get(panel.id);
          const view=entry?resolveView(entry.restoreKey,viewsRef.current):null;
          return view?['close',{label:'Duplicate to right',action:()=>open(view,{referencePanel:panel.id,direction:'right'},undefined,true)}]:['close'];
        }} getTabGroupChipContextMenuItems={() => ['close']} />}{dragging&&dragView.current&&<div className="workspace-drop-shield"/>}{dropPreview&&<div className="workspace-drop-preview" style={dropPreview}/>}</div>
        {!home && layoutFailure && <div className="world-welcome"><Status error>{layoutFailure}</Status><Button onClick={()=>{detachWorkspace();setLayoutAttempt(value=>value+1);}}>Retry layout</Button></div>}
        {!home && !layoutFailure && !worldPanels.length && <div className="world-welcome"><div className="empty-symbol"><Icon name="world" size={34} /></div><h1>{selected?.title ?? 'World unavailable'}</h1><p>{selected?.pendingActive === true ? 'Starting this World…' : selected?.active ? (dockReady ? 'Click or drag a panel from the header.' : 'Restoring workspace…') : 'Start this world to open its chats and characters.'}</p>{selected?.active ? (!available.length&&<Status>Waiting for World apps…</Status>) : selected && <Button className="primary" disabled={busy || selected.pendingActive !== null} onClick={() => void setWorldActive(selected)}><Icon name="power" size={16} />{selected.pendingActive !== null ? 'Working…' : 'Start World'}</Button>}</div>}
      </section>
      {(disconnected || reconnecting) ? <div className={reconnecting?"shell-progress":"shell-error"} role={reconnecting?"status":"alert"}><span>{reconnecting ? "Connection closed. Reconnecting…" : "Connection closed. Reconnect to restore saved work."}</span><button disabled={reconnecting} onClick={onReconnect}>{reconnecting?"Reconnecting…":"Reconnect"}</button></div> : error || readError ? (
        ((readError instanceof Error && readError.message==='channel-closed') && (!error || error===userError('channel-closed'))) || (!error && readError instanceof BridgeError && ['unavailable', 'limit-exceeded'].includes(readError.code) && worlds.some(world=>world.pendingActive!==null))
          ? <div className="shell-progress" role="status">{readError instanceof Error && readError.message==='channel-closed'?'Restoring connection…':'World is starting or stopping. Checking status…'}</div>
          : <div className="shell-error" role="alert"><span>{error || errorText(readError)}</span><button onClick={() => { setError(''); setReadError(null); }} aria-label="Dismiss error"><Icon name="close" size={16} /></button>{!!readError && <button onClick={() => void refresh().catch(failure=>setReadError(failure))}>Retry reads</button>}</div>
      ) : null}
    </section>
    {settings && <div className="settings-overlay"><Dialog open title="Settings" onClose={()=>setSettings(null)}><Surface bridge={bridge} view={selectedView(views,settings.scope,'rintawa.ui.settings.renderer')} label="Settings"/></Dialog></div>}
    {secretDialog && <Secrets bridge={bridge} reference={secretDialog.reference} close={()=>{setSecretDialog(null);consentPending.current=false;}} />}
    {permissionRequest && <Permissions bridge={bridge} source={permissionRequest} scopeTitle={permissionRequest.view.worldId ? worlds.find(w => w.worldId === permissionRequest.view.worldId)?.title ?? permissionRequest.view.worldId : 'Home'} close={closePermissions} />}
    <Dialog open={createOpen} title="Create a world" onClose={closeCreate}>{creationUnconfirmed?<section><p>The creation request may already have saved a World. Check its exact identity before creating another.</p>{error&&<Status error>{error}</Status>}<footer><Button disabled={busy} onClick={closeCreate}>Close and review Worlds</Button><Button disabled={busy} onClick={discardCreationReview}>Discard this review</Button><Button className="primary" disabled={busy} onClick={()=>void createWorld()}>Check created world</Button></footer></section>:<form onSubmit={event => { event.preventDefault(); void createWorld(); }}><label htmlFor="world-template">TEMPLATE</label><input ref={fileInput} className="template-file" type="file" accept=".rtw" hidden disabled={uploadBusy || busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importTemplate(file); }} /><select id="world-template" value={template} disabled={busy || uploadBusy} onChange={event => { if (event.target.value === '__file__') fileInput.current?.click(); else setTemplate(event.target.value); }}>{!templates.length && <option value="">No installed templates</option>}{templates.map(row => <option key={row.digest} value={row.digest} disabled={!!row.invalidReason}>{row.name}{row.invalidReason ? ' · unavailable' : ''}</option>)}<option value="__file__">From file (.rtw)…</option></select>{uploadProgress && <Status>{uploadProgress}</Status>}
      {templateInfo && <details className="template-requirements"><summary>Included extensions and permissions</summary>{templateInfo.components.map(slot => <p key={slot.slot}>{slot.packageId ?? slot.slot} {slot.version}</p>)}<ul>{templateInfo.composition.requestedGrants.map(grant => <li key={`${grant.slot}/${grant.componentId}/${grant.permission}`}>{grant.slot}/{grant.componentId}: {grant.permission}{grant.permission==='published-preference-write'&&' (changes shared settings for all worlds)'}</li>)}{creationPermissions.flatMap(p=>[...p.httpOrigins.map(origin=><li key={`${p.slot}/${p.componentId}/http/${origin}`}>{p.slot}/{p.componentId}: connect to {origin}</li>),...p.secretRead.map(path=><li key={`${p.slot}/${p.componentId}/secret/${path}`}>{p.slot}/{p.componentId}: read saved credential {path}</li>)])}</ul></details>}
      {(!!templateInfo?.composition.requestedGrants.length||!!creationPermissions.length) && <label className="template-approval"><input type="checkbox" checked={approved} disabled={busy} onChange={event => setApproved(event.target.checked)} /> Allow the listed permissions in this World</label>}
      <label>Cover (PNG)<input type="file" accept="image/png" disabled={busy} onChange={event=>setCoverFile(event.target.files?.[0]??null)} /></label><label htmlFor="world-name">WORLD NAME</label><Input id="world-name" value={worldName} onChange={event => setWorldName(event.target.value)} placeholder="Give your world a name" autoFocus disabled={busy} />{error && <Status error>{error}</Status>}<footer><Button disabled={busy} onClick={closeCreate}>Cancel</Button><Button type="submit" className="primary" disabled={busy || uploadBusy || !worldName.trim() || !templateInfo || !accessReady || ((!!templateInfo.composition.requestedGrants.length || !!creationPermissions.length) && !approved)}>Create world</Button></footer></form>}</Dialog>
  </main></Context.Provider>;
}
