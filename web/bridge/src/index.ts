import {foregroundClip, stageLayout, type Region} from './layers.ts';
export { MAX_CSS_SNIPPET_BYTES, MAX_CSS_SNIPPET_NAME, type CssSnippet, type CssSnippetReply, type CssSnippetRequest } from './css-snippets.ts';
import { applyTheme, isResolvedTheme, resolveTheme, type Theme, type Palette, type ResolvedTheme } from './theme.ts';
import { clearPresentedLocale, getLocale, getLocalePreference, normalizeLocale, setPresentedLocale, subscribeLocale } from './locale.ts';
export { applyTheme, parseThemePreference, resolveTheme, type Theme, type Palette, type DesignTokens, type ResolvedTheme } from './theme.ts';
export { getLocale, getLocalePreference, normalizeLocale, setActiveLocaleScope, setLocalePreference, setSystemLocaleSource, subscribeLocale, supportedLocales, type Locale } from './locale.ts';
/** General Rintawa browser transport. A port binds authority; payloads never select it. */
export type Outcome = 'not-started' | 'unknown';
export class BridgeError extends Error {
  code: string;
  outcome: Outcome;
  constructor(code: string, outcome: Outcome = 'unknown') {
    super(code); this.name = 'BridgeError'; this.code = code; this.outcome = outcome;
  }
}
import { describeViews, OfferCache, type Offer } from './offer-cache.ts';
export type { Offer } from './offer-cache.ts';
export type RestoreKey = { worldId: string | null; instanceId: string; componentId: string };
/** Live component identity and presentation for one activation. */
export type View = { title: string; icon?: { media: "image/png" | "image/webp"; bytes: string; rendering: "auto" | "pixelated" } | null; launchable: boolean; worldId: string | null; restoreKey: RestoreKey; offers?: readonly Offer[]; id: string; activation: string; provides: { id: string; version: number; selected: boolean }[] };
export type Caller = { instanceId: string; componentId: string; activation: string };
export type SourcedReply = { provider: Caller; payload: Uint8Array };
export type InboundQuery = { handle: string; caller: Caller; payload: Uint8Array };
export const MAX_ASSET_BYTES = 512 * 1024 * 1024;
export const ASSET_READ_CHUNK_BYTES = 512 * 1024;
export type AssetRef = { digest: string; size: string; mediaType: string };
/** In-memory image preview, transferred directly over the bound frame port. */
export type ImagePreview = { blob: Blob; name?: string; reference?: AssetRef; url?: string };
export function imagePreview(value: unknown): ImagePreview {
  const invalid = () => new BridgeError('invalid-request', 'not-started');
  if (!record(value) || Object.keys(value).some(key => !['blob','name','reference','url'].includes(key)) ||
      !(value.blob instanceof Blob) || !['image/png','image/jpeg','image/webp','image/gif','image/avif'].includes(value.blob.type) ||
      !value.blob.size || value.blob.size > 64 * 1024 * 1024) throw invalid();
  if (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 255)) throw invalid();
  if (value.reference !== undefined) {
    const r = value.reference;
    if (!record(r) || Object.keys(r).sort().join(',') !== 'digest,mediaType,size' ||
        typeof r.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(r.digest) ||
        r.size !== String(value.blob.size) || r.mediaType !== value.blob.type) throw invalid();
  }
  if (value.url !== undefined) {
    if (typeof value.url !== 'string' || value.url.length > 4096) throw invalid();
    let url: URL; try { url = new URL(value.url); } catch { throw invalid(); }
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw invalid();
  }
  return value as ImagePreview;
}

/** Value-derived hints are opt-in. Zero or omission reveals no secret characters. */
export type CredentialDisplay = { suffixChars?: 0 | 1 | 2 | 3 | 4 };
export type CredentialEntry = { id: string; label: string; revision: number; suffix: string | null; owned?: boolean };
export type CredentialPage = { items: CredentialEntry[]; nextOffset: number; total: number; selected: string | null; selectedEntry: CredentialEntry | null };
export type CredentialAction =
  | { action: 'list'; offset: number }
  | { action: 'create'; label: string; value: string; automatic?: boolean; display?: CredentialDisplay }
  | { action: 'edit'; id: string; revision: number; label: string; value?: string | null; display?: CredentialDisplay }
  | { action: 'delete'; id: string; revision: number }
  | { action: 'select'; id: string }
  | { action: 'clear' };
export type ResourceRef = { id: string; size: string; mediaType: string; name: string | null };
export type ViewState = Record<string, string>;
export type ViewPresentation = 'panel' | 'dialog';
export type ComponentReference = Pick<RestoreKey, 'instanceId' | 'componentId'>;
export type ViewReference = ComponentReference & { activation?: string };
export type OpenViewOptions = { presentation?: ViewPresentation; state?: ViewState };
export type OpenViewRequest = ViewReference & { presentation: ViewPresentation; state: ViewState };
export function viewState(value: unknown): value is ViewState {
  return record(value) && Object.keys(value).length <= 8 && Object.entries(value).every(([key, value]) => asciiId(key) && typeof value === 'string' && new TextEncoder().encode(value).length <= 256) && new TextEncoder().encode(JSON.stringify(value)).length <= 1024;
}
export type PermissionRequest = { componentId: string; runtime: string[]; httpOrigins: string[]; secretRead: string[]; builtinAction?: string };

export type PermissionReview = { components: PermissionRequest[]; reuseAcrossScopes: boolean };

export function permissionReview(args: Record<string, unknown>): PermissionReview {
  const invalid = () => new BridgeError('invalid-request', 'not-started');
  const { reuseAcrossScopes = false, ...body } = args;
  if (typeof reuseAcrossScopes !== 'boolean') throw invalid();
  const grouped = 'components' in body;
  if (grouped && Object.keys(body).length !== 1) throw invalid();
  const components = grouped ? body.components : [body];
  if (!Array.isArray(components) || !components.length || components.length > 16) throw invalid();
  const seen = new Set<string>();
  let total = 0;
  const requests = components.map((item: unknown): PermissionRequest => {
    if (!record(item) || Object.keys(item).some(k => !['componentId', 'runtime', 'httpOrigins', 'secretRead','builtinAction'].includes(k))) throw invalid();
    const {componentId, runtime = [], httpOrigins = [], secretRead = [], builtinAction} = item;
    if (typeof componentId !== 'string' || !componentId || componentId.length > 128 || seen.has(componentId)) throw invalid();
    seen.add(componentId);
    const list = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 64
      && v.every(s => typeof s === 'string' && s.length > 0 && s.length <= 2048) && new Set(v).size === v.length;
    if (!list(runtime) || !list(httpOrigins) || !list(secretRead) || (reuseAcrossScopes && secretRead.length)) throw invalid();
    for (const value of httpOrigins) {
      let origin: URL;
      try { origin = new URL(value); } catch { throw invalid(); }
      if (origin.protocol !== 'http:' || origin.origin !== value || !(origin.hostname === 'localhost' || origin.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(origin.hostname))) throw invalid();
    }
    if (builtinAction !== undefined && (reuseAcrossScopes || !runtime.includes('native-action') ||
        typeof builtinAction !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(builtinAction))) throw invalid();
    total += runtime.length + httpOrigins.length + secretRead.length + (builtinAction ? 1 : 0);
    return {componentId, runtime, httpOrigins, secretRead, builtinAction};
  });
  if (total > 64) throw new BridgeError('limit-exceeded', 'not-started');
  return {components: requests, reuseAcrossScopes};
}

type Call = (method: string, args: Record<string, unknown>) => Promise<unknown>;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const asciiId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64 && /^[\x00-\x7f]+$/.test(value);
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export function handle(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value) || value.length > 20 || BigInt(value) > 18446744073709551615n) throw new BridgeError('protocol-error');
  return value;
}
export function encodeBytes(bytes: Uint8Array): string {
  let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export function decodeBytes(value: unknown): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string') throw new BridgeError('protocol-error');
  try { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); } catch { throw new BridgeError('protocol-error'); }
}
export function resolveView(key: RestoreKey, views: View[]): View | null {
  const matches = views.filter(v => v.restoreKey.worldId === key.worldId && v.restoreKey.instanceId === key.instanceId && v.restoreKey.componentId === key.componentId);
  return matches.length === 1 ? matches[0] : null;
}

/** Presentation is local to the trusted shell; a request cannot supply its own scope. */
export function openViewRequest(value: unknown): OpenViewRequest {
  const bounded = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 128;
  if (!record(value) || Object.keys(value).some(key => !['instanceId','componentId','activation','presentation','state'].includes(key)) ||
      !bounded(value.instanceId) || !bounded(value.componentId) || (value.activation !== undefined && !bounded(value.activation)) ||
      (value.presentation !== 'panel' && value.presentation !== 'dialog') || !viewState(value.state)) throw new BridgeError('invalid-request','not-started');
  return value as OpenViewRequest;
}
export function resolveOpenView(source: View, request: OpenViewRequest, catalog: View[]): { source: View; target: View } {
  const live = resolveView(source.restoreKey, catalog);
  const target = resolveView({ worldId: source.worldId, instanceId: request.instanceId, componentId: request.componentId }, catalog);
  if (!live || live.id !== source.id || live.activation !== source.activation || !target ||
      (request.activation !== undefined && request.activation !== target.activation)) throw new BridgeError('unavailable','not-started');
  return {source:live,target};
}

const longRequests = new Set([
  'asset-store.open-asset',
  'asset-store.finish-upload',
  'ui.open-link',
  'ui.asset-download',
  'ui.review-update',
  'ui.profile.edit',
  // A cold component load can delay the reply even after the selection was accepted.
  'runtime-policy.begin-selection',
]);

/** Shared connection correlator; the shell generates IDs independently of panel input IDs. */
export class Rpc {
  #send: (value: unknown) => void;
  #pending = new Map<string, { channel?: string; resolve: (value: unknown) => void; reject: (error: BridgeError) => void; timer: ReturnType<typeof setTimeout> }>();
  #sequence = 0n;
  #closed = false;
  #timeout: number;
  #onClose: () => void;
  constructor(send: (value: unknown) => void, timeout = 2000, onClose: () => void = () => {}) { this.#send = send; this.#timeout = timeout; this.#onClose = onClose; }
  request(method: string, args: Record<string, unknown>, channel?: string): Promise<unknown> {
    if (this.#closed) return Promise.reject(new BridgeError('channel-closed', 'not-started'));
    const own = [...this.#pending.values()].filter(p => p.channel === channel).length;
    if (this.#pending.size >= 64 || own >= 8) return Promise.reject(new BridgeError('limit-exceeded', 'not-started'));
    const id = (++this.#sequence).toString();
    if (!asciiId(id)) return Promise.reject(new BridgeError('limit-exceeded', 'not-started'));
    const message = { v: 1, id, ...(channel === undefined ? {} : { channel }), method, args };
    if (new TextEncoder().encode(JSON.stringify(message)).length > 96 * 1024) return Promise.reject(new BridgeError('message-too-large', 'not-started'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new BridgeError('unavailable')); },
        longRequests.has(method) ? Math.max(this.#timeout, 120_000) : this.#timeout);
      this.#pending.set(id, { channel, resolve, reject, timer });
      try { this.#send(message); } catch { clearTimeout(timer); this.#pending.delete(id); reject(new BridgeError('channel-closed')); }
    });
  }
  accept(value: unknown): void {
    if (!record(value) || value.v !== 1 || !asciiId(value.id) || typeof value.ok !== 'boolean') { this.close('protocol-error'); return; }
    const pending = this.#pending.get(value.id); if (!pending) return;
    if ((pending.channel !== undefined && value.channel !== pending.channel) || (pending.channel === undefined && 'channel' in value)) { this.close('protocol-error'); return; }
    clearTimeout(pending.timer); this.#pending.delete(value.id);
    if (value.ok) pending.resolve(value.value);
    else if (record(value.error) && typeof value.error.code === 'string' && ['not-started', 'unknown'].includes(String(value.error.outcome))) pending.reject(new BridgeError(value.error.code, value.error.outcome as Outcome));
    else pending.reject(new BridgeError('protocol-error'));
  }
  close(code = 'channel-closed'): void {
    if (this.#closed) return;
    this.#closed = true; for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(new BridgeError(code)); } this.#pending.clear(); this.#onClose();
  }
}

export type StagePanel = {id:string; side:'left'|'right'|'popup'; expanded:boolean; hidden:boolean};
export type StageAction = 'toggle'|'close'|'expand';
export type StageLayout = {left:number; right:number; panels:StagePanel[]};
export type WorldContext = {title:string;cover?:AssetRef|null;entry:ComponentReference|null};
export type MountedView = {
  close:()=>Promise<void>;
  layout:(layout:StageLayout,foreground:Region[]|null,inert:boolean)=>Promise<void>;
};
type Placement = {stage?:(id:string,action:StageAction)=>void;close?:()=>void};
type Navigation = (view:View, request:OpenViewRequest)=>void;

export class Client {
  #placements=new Map<string, Placement>();
  #navigation?: Navigation;
  onOpenView(handler:Navigation){
    this.#navigation=handler;
    return ()=>{if(this.#navigation===handler)this.#navigation=undefined};
  }
  present(view:View,request:OpenViewRequest){this.#navigation?.(view,request)}
  slotAction(slot:string,id?:string,action?:StageAction){
    const placement=this.#placements.get(slot);
    if(id&&action)placement?.stage?.(id,action);
    else placement?.close?.();
  }
  async returnHome(){await this.request('ui.return-home')}
  #stagePanels:StagePanel[]=[];
  #stageListeners=new Set<(panels:StagePanel[])=>void>();
  stagePanel(id:string,action:StageAction='toggle'):Promise<unknown>{
    return this.request('ui.stage-panel',{id,action});
  }
  onStagePanels(listener:(panels:StagePanel[])=>void){
    this.#stageListeners.add(listener);
    listener(this.#stagePanels);
    return ()=>{this.#stageListeners.delete(listener)};
  }
  stageLayout({left,right,panels}:StageLayout){
    document.documentElement.style.setProperty('--rtw-stage-left',left+'px');
    document.documentElement.style.setProperty('--rtw-stage-right',right+'px');
    this.#stagePanels=panels;
    for(const listener of this.#stageListeners)listener(panels);
  }
  #call: Call;
  #closed = false;
  #urls = new Set<string>();
  #stop = new AbortController();
  #policyListeners = new Set<() => void>();
  #visibilityListeners = new Set<() => void>();
  visible = true;
  onVisibilityChanged(handler: () => void): () => void { this.#visibilityListeners.add(handler); return () => { this.#visibilityListeners.delete(handler); }; }
  visibilityChanged(visible: boolean): void { if (this.visible === visible) return; this.visible = visible; for (const handler of this.#visibilityListeners) handler(); }
  #slotMessages = new Map<string,(value:ViewState)=>void>();
  #slots = new Map<string, () => void>();
  onPermissionsChanged(handler: () => void): () => void { this.#policyListeners.add(handler); return () => { this.#policyListeners.delete(handler); }; }
  permissionsChanged(): void { if (!this.#closed) for (const handler of this.#policyListeners) handler(); }
  readonly initialState: ViewState;
  readonly worldId: string | null;
  #workspace?:WorldContext;
  #workspaceListeners=new Set<(world:WorldContext)=>void>();
  get workspace(){return this.#workspace}
  onWorkspace(listener:(world:WorldContext)=>void){
    this.#workspaceListeners.add(listener);
    if(this.#workspace)listener(this.#workspace);
    return ()=>{this.#workspaceListeners.delete(listener)};
  }
  updateWorkspace(value:WorldContext){
    this.#workspace=value;
    for(const listener of this.#workspaceListeners)listener(value);
  }
  constructor(call: Call, initialState: ViewState = {}, worldId: string | null = null, workspace?: WorldContext) { this.#workspace=workspace; this.#call = call; this.initialState = initialState; this.worldId = worldId; }
  /** Web UI grant only. Copy into a draft, never retain a live link to the local identity. */
  async localProfile(): Promise<{name:string;avatar:File|null}|null> {
    const value=await this.request('ui.profile.read');
    if(value===null)return null;
    if(!record(value)||typeof value.name!=='string'||(value.avatar!==null&&typeof value.avatar!=='string'))throw new BridgeError('protocol-error');
    const avatar=value.avatar?new File([Uint8Array.from(atob(value.avatar.split(',')[1]),c=>c.charCodeAt(0))],'avatar.png',{type:'image/png'}):null;
    return {name:value.name,avatar};
  }
  async getState(): Promise<ViewState> { const state = await this.request('ui.state.get'); if (!viewState(state)) throw new BridgeError('invalid-stored-data'); return state; }
  async setState(state: ViewState): Promise<void> { if (!viewState(state)) throw new BridgeError('invalid-request', 'not-started'); await this.request('ui.state.set', { state }); }
  async openView(target: View | ViewReference, options: OpenViewOptions = {}): Promise<void> {
    const reference = 'restoreKey' in target ? {instanceId:target.restoreKey.instanceId,componentId:target.restoreKey.componentId,activation:target.activation} : target;
    const request = openViewRequest({...reference,presentation:options.presentation??'panel',state:options.state??{}});
    await this.request('ui.open-view', request);
  }
  async closeView(): Promise<void> { await this.request('ui.close-view'); }
  request(method: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return this.#closed ? Promise.reject(new BridgeError('channel-closed', 'not-started')) : this.#call(method, args);
  }
  async requestSecret(componentId: string, slot: string): Promise<string> {
    const admitted = await this.request('secrets.request-selection', {componentId, slot}) as {reference:string};
    try {
      for (;;) {
        let status: {status:string;result?:{outcome:string};code?:string};
        try {status = await this.request('secret-prompt.status', {reference:admitted.reference}) as typeof status;}
        catch(failure){if(failure instanceof BridgeError&&failure.code==='unavailable'){await delay(150);continue;}throw failure;}
        if (status.status === 'completed') return status.result!.outcome;
        if (status.status === 'failed') throw new BridgeError(status.code ?? 'unavailable');
        await delay(150);
      }
    } catch(failure) {
      if(failure instanceof BridgeError)return ['invalid-handle','not-found'].includes(failure.code)?'cancelled':failure.code==='permission-denied'?'stale':'unknown';
      return 'unavailable';
    } finally { await this.request('secret-prompt.release', {reference:admitted.reference}).catch(()=>{}); }
  }
  /** Write-only credential management restricted by Host to a sibling's exact slot. */
  async credential<T = unknown>(componentId: string, slot: string, credential: CredentialAction, signal?: AbortSignal): Promise<T> {
    const args = {componentId, slot, credential};
    if (new TextEncoder().encode(JSON.stringify(args)).length > 60 * 1024) throw new BridgeError('message-too-large', 'not-started');
    if (signal?.aborted) throw new BridgeError('channel-closed', 'not-started');
    const handle = await this.request('credentials.begin', args) as string;
    try {
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        if (signal?.aborted) throw new BridgeError('channel-closed');
        let status: {status:string;result?:T;code?:string};
        try { status = await this.request('credentials.status', {handle}) as typeof status; }
        catch (failure) { if (failure instanceof BridgeError && failure.code === 'unavailable') { await delay(100); continue; } throw failure; }
        if (status.status === 'completed') return status.result as T;
        if (status.status === 'failed') {
          const code = status.code ?? 'unavailable';
          throw new BridgeError(code, ['invalid-request', 'not-found', 'revision-conflict', 'quota-exceeded', 'stale'].includes(code) ? 'not-started' : 'unknown');
        }
        await delay(100);
      }
      throw new BridgeError('outcome-unknown');
    } finally { await this.request('credentials.release', {handle}).catch(()=>{}); }
  }
  private async beginQueryAdmission(method: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw new DOMException('Query observation stopped', 'AbortError');
      try { return handle(await this.request(method, args)); }
      catch (error) {
        // A received host admission rejection is definitely not dispatched.
        // A lost RPC response (unknown), however, may already have a handle.
        if (attempt >= 3 || !(error instanceof BridgeError) || error.outcome !== 'not-started' || !['unavailable', 'limit-exceeded'].includes(error.code)) throw error;
        await delay(50);
      }
    }
  }
  async beginQuery(point: string, payload: Uint8Array, signal?: AbortSignal): Promise<string> {
    if (payload.length > 65536) throw new BridgeError('message-too-large', 'not-started');
    return this.beginQueryAdmission('transport.begin-query', { point, payload: encodeBytes(payload) }, signal);
  }
  beginQueryTo(point: string, payload: Uint8Array, expected: Caller, signal?: AbortSignal): Promise<string> {
    return this.beginDirectedQuery('transport.begin-query-to', point, payload, expected, signal);
  }
  beginQueryPeer(point: string, payload: Uint8Array, expected: Caller, signal?: AbortSignal): Promise<string> {
    return this.beginDirectedQuery('transport.begin-query-peer', point, payload, expected, signal);
  }
  private async beginDirectedQuery(method: string, point: string, payload: Uint8Array, expected: Caller, signal?: AbortSignal): Promise<string> {
    if (payload.length > 65536) throw new BridgeError('message-too-large', 'not-started');
    if (!expected || typeof expected.instanceId !== 'string' || typeof expected.componentId !== 'string' || !expected.instanceId || !expected.componentId || expected.instanceId.length > 256 || expected.componentId.length > 256) throw new BridgeError('invalid-request', 'not-started');
    return this.beginQueryAdmission(method, { point, payload: encodeBytes(payload), expected: { instanceId: expected.instanceId, componentId: expected.componentId, activation: handle(expected.activation) } }, signal);
  }
  queryTo(point: string, payload: Uint8Array, expected: Caller, signal?: AbortSignal): Promise<Uint8Array[]> {
    return this.directedQuery(false, point, payload, expected, signal);
  }
  queryPeer(point: string, payload: Uint8Array, expected: Caller, signal?: AbortSignal): Promise<Uint8Array[]> {
    return this.directedQuery(true, point, payload, expected, signal);
  }
  private async directedQuery(peer: boolean, point: string, payload: Uint8Array, expected: Caller, signal?: AbortSignal): Promise<Uint8Array[]> {
    if (signal?.aborted) throw new DOMException('Query observation stopped', 'AbortError');
    const query = await (peer ? this.beginQueryPeer(point, payload, expected, signal) : this.beginQueryTo(point, payload, expected, signal));
    try {
      for (;;) {
        if (signal?.aborted) throw new DOMException('Query observation stopped', 'AbortError');
        const replies = await this.request('transport.poll-query-sourced', { handle: query });
        if (replies === null) { await delay(20); continue; }
        if (!Array.isArray(replies) || replies.some(reply => !record(reply) || !record(reply.provider) || reply.provider.instanceId !== expected.instanceId || reply.provider.componentId !== expected.componentId || reply.provider.activation !== expected.activation)) throw new BridgeError('unavailable');
        return replies.map(reply => decodeBytes(reply.payload));
      }
    } catch (error) {
      void this.closeQuery(query).catch(() => {});
      if (error instanceof BridgeError) throw new BridgeError(error.code, 'unknown');
      throw error;
    }
  }
  async pollQuery(query: string): Promise<Uint8Array[] | null> {
    const result = await this.request('transport.poll-query', { handle: handle(query) });
    if (result === null) return null;
    if (!Array.isArray(result)) throw new BridgeError('protocol-error');
    return result.map(decodeBytes);
  }
  closeQuery(query: string): Promise<unknown> { return this.request('transport.close-query', { handle: handle(query) }); }
  async query(point: string, payload: Uint8Array, signal?: AbortSignal): Promise<Uint8Array[]> {
    if (signal?.aborted) throw new DOMException('Query observation stopped', 'AbortError');
    const query = await this.beginQuery(point, payload, signal);
    try {
      for (;;) {
        if (signal?.aborted) throw new DOMException('Query observation stopped', 'AbortError');
        const result = await this.pollQuery(query);
        if (result !== null) return result;
        await delay(20);
      }
    } catch (error) {
      // Releasing a receiver does not cancel or retry the provider's effects.
      void this.closeQuery(query).catch(() => {});
      // The query was admitted. A later poll can be rejected before dispatch,
      // but that says nothing about the provider's already-accepted work.
      if (error instanceof BridgeError) throw new BridgeError(error.code, 'unknown');
      throw error;
    }
  }
  async querySourced(point: string, payload: Uint8Array, signal?: AbortSignal): Promise<SourcedReply[]> {
    if (signal?.aborted) throw new DOMException('Query observation stopped', 'AbortError');
    const query = await this.beginQuery(point, payload, signal);
    try {
      for (;;) {
        if (signal?.aborted) throw new DOMException('Query observation stopped', 'AbortError');
        const replies = await this.request('transport.poll-query-sourced', { handle: query });
        if (replies === null) { await delay(20); continue; }
        if (!Array.isArray(replies)) throw new BridgeError('protocol-error');
        return replies.map(reply => {
          if (!record(reply) || !record(reply.provider) || typeof reply.provider.instanceId !== 'string' || typeof reply.provider.componentId !== 'string') throw new BridgeError('protocol-error');
          return { provider: { instanceId: reply.provider.instanceId, componentId: reply.provider.componentId, activation: handle(reply.provider.activation) }, payload: decodeBytes(reply.payload) };
        });
      }
    } catch (error) {
      void this.closeQuery(query).catch(() => {});
      if (error instanceof BridgeError) throw new BridgeError(error.code, 'unknown');
      throw error;
    }
  }
  async views(): Promise<View[]> {
    const views = await this.request('ui.views') as View[];
    return views.some(view => 'navigation' in view || 'hasOffers' in view) ? describeViews(this, views) : views;
  }
  /** Parent channel of a root-mounted panel. Child slots always have non-empty IDs. */
  onParentMessage(handler:(value:ViewState)=>void) {
    this.#slotMessages.set('',handler);
    return ()=>{ if(this.#slotMessages.get('')===handler)this.#slotMessages.delete(''); };
  }
  slotMessage(slot:string,value:ViewState):void { this.#slotMessages.get(slot)?.(value); }
  slotClosed(slot: string): void { this.#slots.get(slot)?.(); this.#slots.delete(slot); }
  async mountView(view: View, element: HTMLElement, state: ViewState = {}, onClosed: () => void = () => {}, onMessage?: (value:ViewState)=>void, placement?:Placement): Promise<MountedView> {
    if (!viewState(state)) throw new BridgeError('invalid-request', 'not-started');
    const slot = [...crypto.getRandomValues(new Uint8Array(12))].map(v => v.toString(16).padStart(2, '0')).join('');
    const ancestors: HTMLElement[] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) ancestors.push(parent);
    const geometry = () => {
      const r = element.getBoundingClientRect();
      let left = 0, top = 0, right = innerWidth, bottom = innerHeight;
      for (const parent of ancestors) {
        const style = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
        if (/^(hidden|clip|auto|scroll)$/.test(style.overflowX)) { left = Math.max(left, bounds.left + parent.clientLeft); right = Math.min(right, bounds.left + parent.clientLeft + parent.clientWidth); }
        if (/^(hidden|clip|auto|scroll)$/.test(style.overflowY)) { top = Math.max(top, bounds.top + parent.clientTop); bottom = Math.min(bottom, bounds.top + parent.clientTop + parent.clientHeight); }
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') right = left;
      }
      return { rect: { x: r.x, y: r.y, width: r.width, height: r.height }, clip: { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) } };
    };
    let closed = false, scheduled = false, updating = false, dirty = false;
    let closing: Promise<unknown> | undefined;
    const closeSlot = () => closing ??= (async () => {
      for (let attempt = 0; ; attempt++) {
        try { return await this.request('ui.slot.close', { slot }); }
        catch (error) {
          if (this.#closed || (error instanceof BridgeError && error.code === 'channel-closed')) return;
          if (!(error instanceof BridgeError) || !['limit-exceeded', 'unavailable'].includes(error.code) || attempt >= 40) throw error;
          await delay(25);
        }
      }
    })();
    const update = () => {
      if (closed) return;
      dirty = true;
      if (scheduled || updating) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        if (closed) return;
        dirty = false; updating = true;
        void this.request('ui.slot.update', { slot, ...geometry() }).catch(() => {
          cleanup(); void closeSlot().catch(() => {});
        }).finally(() => { updating = false; if (dirty && !closed) update(); });
      });
    };
    const observer = new ResizeObserver(update);
    // A drawer can change sides without changing size. Follow its placement
    // without remounting its document or losing edits in the panel.
    const placementChanges = new MutationObserver(update);
    const moved=(event:Event)=>{
      if(event.target instanceof Element && event.target.contains(element))update();
    };
    const cleanup = () => { if (closed) return; closed = true; observer.disconnect(); placementChanges.disconnect(); window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); window.removeEventListener('animationend',moved,true); window.removeEventListener('transitionend',moved,true); this.#slots.delete(slot); this.#slotMessages.delete(slot); this.#placements.delete(slot); onClosed(); };
    this.#slots.set(slot, cleanup);
    if(onMessage)this.#slotMessages.set(slot,onMessage);
    if(placement)this.#placements.set(slot,placement);
    try {
      await this.request('ui.slot.mount', { slot, ...(placement?.stage?{stage:true}:{}), ...(placement?.close?{closable:true}:{}), reference: { instanceId: view.restoreKey.instanceId, componentId: view.restoreKey.componentId, activation: view.activation }, ...geometry(), state });
      if (closed || this.#closed) { void closeSlot().catch(() => {}); throw new BridgeError('channel-closed'); }
      window.addEventListener('animationend',moved,true);
      window.addEventListener('transitionend',moved,true);
      for (const node of [element, ...ancestors]) {
        observer.observe(node);
        if (node !== document.documentElement)
          placementChanges.observe(node, { attributes:true, attributeFilter:['class','open','hidden','style'] });
      }
      window.addEventListener('scroll', update, true);
      window.addEventListener('resize', update);
      return {
        close:async()=>{cleanup();await closeSlot()},
        layout:async(layout,foreground,inert)=>{
          if(!closed)await this.request('ui.slot.layout',{slot,layout,foreground,inert});
        }
      };
    } catch (error) { cleanup(); void closeSlot().catch(() => {}); throw error; }
  }
  async declarePolled(point: string): Promise<string> { return handle(await this.request('transport.declare-polled', { point })); }
  async nextQuery(queryable: string): Promise<InboundQuery | null> {
    const result = await this.request('transport.next-query', { queryable: handle(queryable) });
    if (result === null) return null;
    if (!record(result) || !record(result.caller) || typeof result.caller.instanceId !== 'string' || typeof result.caller.componentId !== 'string') throw new BridgeError('protocol-error');
    return { handle: handle(result.handle), caller: { instanceId: result.caller.instanceId, componentId: result.caller.componentId, activation: handle(result.caller.activation) }, payload: decodeBytes(result.payload) };
  }
  replyQuery(query: string, payload: Uint8Array | null): Promise<unknown> {
    if (payload && payload.length > 65536) return Promise.reject(new BridgeError('message-too-large', 'not-started'));
    return this.request('transport.reply-query', { handle: handle(query), payload: payload === null ? null : encodeBytes(payload) });
  }
  closeQueryable(queryable: string): Promise<unknown> { return this.request('transport.close-queryable', { handle: handle(queryable) }); }
  async serve(point: string, handler: (query: InboundQuery, signal: AbortSignal) => Promise<Uint8Array | null> | Uint8Array | null): Promise<{ done: Promise<void>; close: () => Promise<void> }> {
    const queryable = await this.declarePolled(point); const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, this.#stop.signal]);
    const done = (async () => {
      while (!stop.signal.aborted && !this.#stop.signal.aborted) {
        let query: InboundQuery | null;
        try { query = await this.nextQuery(queryable); }
        catch (error) {
          if (error instanceof BridgeError && error.outcome === 'not-started' && error.code === 'limit-exceeded') { await delay(25); continue; }
          if (stop.signal.aborted || this.#stop.signal.aborted) return;
          throw error;
        }
        if (query) {
          let payload: Uint8Array | null = null;
          // A closed channel must release this polling loop even if application code
          // ignores cancellation. The signal also lets cooperating handlers release work.
          payload = await new Promise<Uint8Array | null>(resolve => {
            const aborted = () => resolve(null);
            signal.addEventListener('abort', aborted, { once: true });
            if (signal.aborted) { signal.removeEventListener('abort', aborted); resolve(null); return; }
            Promise.resolve().then(() => handler(query!, signal)).then(resolve, () => resolve(null))
              .finally(() => signal.removeEventListener('abort', aborted));
          });
          if (stop.signal.aborted || this.#stop.signal.aborted) return;
          try { await this.replyQuery(query.handle, payload); }
          catch (error) { if (!(error instanceof BridgeError && error.code === 'invalid-handle')) throw error; }
        }
        await delay(25);
      }
    })();
    return { done, close: async () => { stop.abort(); await this.closeQueryable(queryable); } };
  }
  publish(point: string, payload: Uint8Array): Promise<unknown> { return this.request('transport.publish', { point, payload: encodeBytes(payload) }); }
  async subscribe(point: string): Promise<string> { return handle(await this.request('transport.subscribe', { point })); }
  async poll(subscription: string): Promise<Uint8Array[]> { const value = await this.request('transport.poll', { handle: handle(subscription) }); if (!Array.isArray(value)) throw new BridgeError('protocol-error'); return value.map(decodeBytes); }
  unsubscribe(subscription: string): Promise<unknown> { return this.request('transport.unsubscribe', { handle: handle(subscription) }); }
  async upload(file: Blob, name: string | null = null): Promise<ResourceRef> {
    if (file.size > 32 * 1024 * 1024) throw new BridgeError('message-too-large', 'not-started');
    const upload = handle(await this.request('user-resources.begin-upload', { mediaType: file.type || 'application/octet-stream', name, expectedSize: BigInt(file.size).toString() }));
    try {
      for (let offset = 0; offset < file.size; offset += 32768) await this.request('user-resources.append-upload', { handle: upload, bytes: encodeBytes(new Uint8Array(await file.slice(offset, offset + 32768).arrayBuffer())) });
      return await this.request('user-resources.finish-upload', { handle: upload }) as ResourceRef;
    } catch (error) { void this.request('user-resources.cancel-upload', { handle: upload }).catch(() => {}); throw error; }
  }
  async image(reference: AssetRef): Promise<{ url: string; blob: Blob; revoke: () => void }> {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(reference.mediaType)) throw new BridgeError('invalid-asset', 'not-started');
    return this.media(reference);
  }
  /** Read one bounded, immutable raster or video asset into a channel-owned object URL. */
  async media(reference: AssetRef): Promise<{ url: string; blob: Blob; revoke: () => void }> {
    const size=Number(reference.size);
    if (!['image/png','image/jpeg','image/webp','image/gif','image/avif','video/mp4','video/webm'].includes(reference.mediaType) || !Number.isSafeInteger(size) || size<=0 || size>64*1024*1024) throw new BridgeError('invalid-asset','not-started');
    const reader = handle(await this.request('asset-store.open-asset', { reference }));
    const parts: Uint8Array<ArrayBuffer>[] = [];
    try {
      for (let offset=0;offset<size;) {
        const bytes=decodeBytes(await this.request('asset-store.read-asset',{handle:reader,maximumBytes:Math.min(ASSET_READ_CHUNK_BYTES,size-offset)}));
        if(!bytes.length||bytes.length>size-offset) throw new BridgeError('invalid-asset');
        parts.push(bytes);offset+=bytes.length;
      }
    } finally { await this.request('asset-store.close-asset', { handle: reader }); }
    if (this.#closed) throw new BridgeError('channel-closed');
    const blob=new Blob(parts,{type:reference.mediaType}); const url=URL.createObjectURL(blob);this.#urls.add(url);
    return {url,blob,revoke:()=>{URL.revokeObjectURL(url);this.#urls.delete(url);}};
  }
  dispose(): void { if (this.#slots.size) void this.#call('ui.slot.clear', {}).catch(() => {}); for (const cleanup of this.#slots.values()) cleanup(); this.#slots.clear(); this.#slotMessages.clear(); this.#policyListeners.clear(); this.#visibilityListeners.clear(); this.#closed = true; this.#stop.abort(); for (const url of this.#urls) URL.revokeObjectURL(url); this.#urls.clear(); }
}

function forgetSession(): void { try { sessionStorage.removeItem('rintawa.session'); } catch { /* Server rejects/revokes the credential independently. */ } }

// Consume one navigation layer per platform Back. Use the same controls as a tap.
export function dismissLayer():boolean {
  const modal=document.querySelector<HTMLDialogElement>('dialog:modal:focus-within') ??
    Array.from(document.querySelectorAll<HTMLDialogElement>('dialog:modal')).at(-1);
  const scope=modal??document;
  const menu=Array.from(scope.querySelectorAll<HTMLElement>('[popover]')).find(el=>el.matches(':popover-open'));
  if(menu){menu.hidePopover();return true}
  const back=Array.from(scope.querySelectorAll<HTMLButtonElement>('[data-rtw-back]')).find(el=>
    el.getClientRects().length&&!el.closest('[inert],[hidden]'));
  if(back){back.click();return true}
  if(!modal)return false;
  if(typeof modal.requestClose==='function')modal.requestClose();
  else if(modal.dispatchEvent(new Event('cancel',{cancelable:true})))modal.close();
  return true;
}

let panelClient:Client|undefined;
export function syncDialogState(){
  if(panelClient) void panelClient.request('ui.presentation',{modal:!!document.querySelector('dialog:modal'),viewport:!!document.querySelector('.rtw-dialog:modal')}).catch(()=>{});
}
export async function notifyShell(level:string,message:string) {
  if(!panelClient)return false;
  try{await panelClient.request('ui.notice',{level,message:message.slice(0,4096)});return true}catch{return false}
}
export async function connectPanel(onTheme: (theme: ResolvedTheme, palette: Palette) => void = () => {}): Promise<Client> {
  if (window.parent === window) throw new BridgeError('channel-closed', 'not-started');
  const params = new URLSearchParams(location.hash.slice(1)); const nonce = params.get('rtwBridge');
  if (!nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) throw new BridgeError('protocol-error');
  const origin = new URL(location.href).origin;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { window.removeEventListener('message', receive); reject(new BridgeError('channel-closed')); }, 5000);
    const receive = (event: MessageEvent) => {
      const data = event.data;
      if (event.source !== window.parent || event.origin !== origin || !record(data) || data.v !== 1 || data.type !== 'rtw:init' || data.nonce !== nonce || event.ports.length !== 1) return;
      clearTimeout(timer); window.removeEventListener('message', receive);
      const port = event.ports[0]; const rpc = new Rpc(value => port.postMessage(value), 2000, () => port.close());
      // A panel can start many observers in one render. Wait for a local
      // channel slot before dispatch. Never retry an admitted RPC.
      let outstanding=0;
      const client = new Client(async (method, args) => {
        // A panel can be updated independently of its shell. Null requests
        // local confirmation without granting any new access.
        if (method === 'ui.review-update' && data.updateReview !== true) return Promise.resolve(null);
        for(let i=0;outstanding>=8&&i<20;i++)await delay(10);
        outstanding++;
        try {return await rpc.request(method,args)}
        finally {outstanding--}
      }, viewState(data.state) ? data.state : {}, typeof data.worldId === 'string' ? data.worldId : null, data.workspace as WorldContext|undefined);
      panelClient=client;
      client.visibilityChanged(data.visible !== false);
      const dispose = () => { client.dispose(); rpc.close(); port.close(); clearPresentedLocale(); };
      const present = (value: unknown, revision: unknown) => {
        if (!isResolvedTheme(value)) throw new BridgeError('protocol-error');
        onTheme(value, applyTheme(value));
        if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0) port.postMessage({ v: 1, type: 'theme-ready', revision });
      };
      const presentLocale = (locale: unknown, preference: unknown) => {
        if (typeof locale !== 'string' || normalizeLocale(locale) !== locale || !(preference === null || typeof preference === 'string' && normalizeLocale(preference) === preference)) throw new BridgeError('protocol-error');
        setPresentedLocale(locale, preference);
        document.documentElement.lang = locale;
      };
      port.onmessage = event => {
        const value = event.data;
        if (record(value) && value.v === 1 && value.type === 'theme') {
          try { present(value.theme, value.revision); } catch { dispose(); }
        } else if (record(value) && value.v === 1 && value.type === 'back') {
          const reply=event.ports[0];
          reply?.postMessage(!window.dispatchEvent(new Event('rtw-back',{cancelable:true}))||dismissLayer());
          reply?.close();
        } else if (record(value) && value.v === 1 && value.type === 'locale') {
          try { presentLocale(value.locale, value.preference); } catch { dispose(); }
        } else if (record(value) && value.v === 1 && value.type === 'visibility' && typeof value.visible === 'boolean') client.visibilityChanged(value.visible);
        else if (record(value) && value.v === 1 && value.type === 'dialog-layout') {
          const root = document.documentElement;
          root.toggleAttribute('data-dialog-viewport', !!value.bounds);
          for (const key of ['left','top','width','height']) {
            const size = record(value.bounds) && value.bounds[key];
            root.style.setProperty('--rtw-panel-' + key, typeof size === 'number' ? size + 'px' : '');
          }
        }
        else if (record(value) && value.v === 1 && value.type === 'workspace') client.updateWorkspace(value.workspace as WorldContext);
        else if (record(value) && value.v === 1 && value.type === 'open-view') client.present(value.view as View, value.request as OpenViewRequest);
        else if (record(value) && value.v === 1 && value.type === 'slot-action') client.slotAction(value.slot as string,value.id as string|undefined,value.action as StageAction|undefined);
        else if (record(value) && value.v === 1 && value.type === 'stage-layout') client.stageLayout(value.layout as StageLayout);
        else if (record(value) && value.v === 1 && value.type === 'permissions-changed') client.permissionsChanged();
        else if (record(value) && value.v === 1 && value.type === 'slot-message' && typeof value.slot === 'string' && viewState(value.state)) client.slotMessage(value.slot,value.state);
        else if (record(value) && value.v === 1 && value.type === 'slot-closed' && typeof value.slot === 'string') client.slotClosed(value.slot);
        else if (record(value) && value.v === 1 && value.type === 'close') dispose();
        else rpc.accept(value);
      };
      port.onmessageerror = dispose; window.addEventListener('pagehide', dispose, { once: true }); port.start();
      try { present(data.theme, data.themeRevision); presentLocale(data.locale, data.localePreference); resolve(client); } catch (error) { dispose(); reject(error); }
    };
    window.addEventListener('message', receive);
    const hello = () => window.parent.postMessage({ v: 1, type: 'rtw:hello', nonce, visibility: true, themeReady: true }, origin);
    if (document.readyState === 'complete') hello(); else window.addEventListener('load', hello, { once: true });
  });
}

type Rectangle = { x: number; y: number; width: number; height: number };
type Slot = { stage?:boolean; ownerWidth:number; ownerHeight:number; rect: Rectangle; clip?: Rectangle; box: HTMLDivElement; abort: AbortController; close?: () => Promise<void>; frame?: HTMLIFrameElement };
type MessageHandler = (state:ViewState,reply:(value:ViewState)=>void)=>void;
type FrameBinding = { layout?:StageLayout; onMessage?:MessageHandler; workspace?:WorldContext; permissionLifetime?: AbortController; download?: { status: "pending" | "ready" | "failed" }; view: View; state: ViewState; frame: HTMLIFrameElement; channel: string; nonce: string; parent?: FrameBinding; slots: Map<string, Slot>; bootstrap?: ReturnType<typeof setTimeout>; port?: MessagePort; loaded: boolean; used: boolean; closed: boolean; pending: Set<string>; visible?: boolean; visibilityEvents?: boolean; themePending?: number; onClosed: () => void; onCloseRequest?: () => void };
export class RootBridge {
  #socket: WebSocket;
  #rpc: Rpc;
  #channel: string;
  #frames = new Set<FrameBinding>();
  #dialogOwner?: FrameBinding;
  get panelModalOpen(){return !!this.#dialogOwner}

  async back(viewId?:string):Promise<boolean>{
    const modal=document.querySelector('dialog:modal:focus-within')??document.querySelector('dialog:modal');
    const owner=this.#dialogOwner;
    const candidates=[...this.#frames].reverse().filter(binding=>{
      if(!binding.port||binding.closed||!this.#frameVisible(binding)||binding.frame.closest('[inert]'))return false;
      if(modal)return modal.contains(binding.frame);
      if(owner)return owner===binding;
      let root=binding;
      while(root.parent)root=root.parent;
      return viewId?root.view.id===viewId:true;
    });
    for(const binding of candidates){
      if(binding.closed||!binding.port)continue;
      const handled=await new Promise<boolean>(resolve=>{
        const {port1,port2}=new MessageChannel();
        const done=(used:boolean)=>{clearTimeout(timer);port1.close();resolve(used)};
        const timer=setTimeout(()=>done(false),350);
        port1.onmessage=event=>done(event.data===true);
        binding.port!.postMessage({v:1,type:'back'},[port2]);
      });
      if(handled||binding.closed)return true;
    }
    return !!owner&&!modal;
  }
  #dialogTick = 0;

  #presentDialog(binding: FrameBinding, open: boolean) {
    const { frame } = binding;
    if (!open) {
      if (this.#dialogOwner !== binding) return;
      cancelAnimationFrame(this.#dialogTick);
      this.#dialogOwner = undefined;
      frame.removeAttribute('popover');
      binding.port?.postMessage({ v: 1, type: 'dialog-layout', bounds: null });
      return;
    }
    if (this.#dialogOwner || !frame.showPopover || !frame.isConnected ||
        frame.closest('[inert]') || document.querySelector('dialog:modal') && !frame.closest('dialog:modal')) return;

    // Promote the existing sandbox without reparenting it (which reloads the document).
    // Its container continues tracking the original slot, including during resizing.
    let previous: DOMRect | undefined;
    const layout = () => {
      const host = frame.parentElement;
      if (!host || !frame.isConnected || host.closest('[inert]')) {
        this.#presentDialog(binding, false);
        return;
      }
      const bounds = host.getBoundingClientRect();
      // Slots briefly disappear while their owner publishes a new layout.
      if (bounds.width && bounds.height && (!previous || bounds.x !== previous.x || bounds.y !== previous.y ||
          bounds.width !== previous.width || bounds.height !== previous.height)) {
        binding.port?.postMessage({ v: 1, type: 'dialog-layout', bounds: bounds.toJSON() });
        previous = bounds;
      }
      this.#dialogTick = requestAnimationFrame(layout);
    };
    frame.popover = 'manual';
    frame.showPopover();
    this.#dialogOwner = binding;
    layout();
  }

  #visibilityTimer?: ReturnType<typeof setTimeout>;
  #visibilityWatch = () => {
    clearTimeout(this.#visibilityTimer); this.#visibilityTimer = undefined;
    if (this.#closed) return;
    for (const binding of this.#frames) {
      const visible = this.#frameVisible(binding);
      if (binding.visible !== visible) { binding.visible = visible; if (binding.visibilityEvents) binding.port?.postMessage({ v: 1, type: 'visibility', visible }); }
    }
    if (this.#frames.size && typeof document !== 'undefined') this.#visibilityTimer = setTimeout(this.#visibilityWatch, 250);
  };
  #frameVisible(binding: FrameBinding): boolean {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return true;
    if (document.visibilityState === 'hidden' || !binding.frame.getClientRects().length) return false;
    const rect = binding.frame.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) return false;
    for (let element: HTMLElement | null = binding.frame; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    return !binding.parent || this.#frameVisible(binding.parent);
  }
  #theme: ResolvedTheme = resolveTheme({ mode: 'dark' });
  #worldTheme?:{id:string;theme:ResolvedTheme};
  #defaultTheme=resolveTheme({mode:'dark'});
  #themeFor(view:View){
    if(view.worldId===null)return this.#theme;
    return view.worldId===this.#worldTheme?.id?this.#worldTheme.theme:this.#defaultTheme;
  }
  #themeRevision = 0;
  #localeStop = subscribeLocale(() => this.#updateLocales());
  #updateLocales(): void {
    for (const binding of this.#frames) binding.port?.postMessage({ v: 1, type: 'locale', locale: getLocale(binding.view.worldId), preference: getLocalePreference(binding.view.worldId) });
  }
  #closed = false;
  #reconcileTimer?: ReturnType<typeof setTimeout>;
  #disconnectListeners = new Set<() => void>();
  #receive: (event: MessageEvent) => void;
  #presentation: ((view: View, request: OpenViewRequest, source: View) => () => void) | null = null;
  onOpenView(handler: (view: View, request: OpenViewRequest, source: View) => () => void): () => void {
    this.#presentation = handler;
    return () => { if (this.#presentation === handler) this.#presentation = null; };
  }
  #imagePreview: ((preview: ImagePreview, source: Client, view: View) => void) | null = null;
  onImagePreview(handler: (preview: ImagePreview, source: Client, view: View) => void): () => void {
    this.#imagePreview = handler;
    return () => { if (this.#imagePreview === handler) this.#imagePreview = null; };
  }
  #permissionRequest: ((view: View, request: PermissionReview, lifetime: AbortSignal) => boolean) | null = null;
  onPermissionRequest(handler: (view: View, request: PermissionReview, lifetime: AbortSignal) => boolean): () => void { this.#permissionRequest = handler; return () => { if (this.#permissionRequest === handler) this.#permissionRequest = null; }; }
  notifyPermissionsChanged(viewId: string): void { for (const b of this.#frames) if (!b.closed && b.view.id === viewId) b.port?.postMessage({ v: 1, type: 'permissions-changed' }); }
  #intent: ((method: string, args: Record<string, unknown>, source: View, visible: () => boolean) => Promise<unknown>) | null = null;
  onIntent(handler: (method: string, args: Record<string, unknown>, source: View, visible: () => boolean) => Promise<unknown>): () => void { this.#intent = handler; return () => { if (this.#intent === handler) this.#intent = null; }; }
  #secretEnded: ((reference:string)=>void) | null = null;
  onSecretPromptEnded(handler:(reference:string)=>void):()=>void {this.#secretEnded=handler;return()=>{if(this.#secretEnded===handler)this.#secretEnded=null;};}
  #secretHandler: ((reference: string) => boolean) | null = null;
  #secretQueue: string[] = [];
  onSecretPrompt(handler: (reference: string) => boolean): () => void {
    this.#secretHandler = handler;
    for (const reference of this.#secretQueue.splice(0)) this.#secretNotification(reference);
    return () => { if (this.#secretHandler === handler) this.#secretHandler = null; };
  }
  #secretNotification(reference: string): void {
    if (!this.#secretHandler && this.#secretQueue.length < 16) { this.#secretQueue.push(reference); return; }
    if (!this.#secretHandler?.(reference)) void this.client.request('secret-prompt.dismiss', {reference}).catch(()=>{});
  }
  async secretOperation(request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if(new TextEncoder().encode(JSON.stringify(request)).length>60*1024)throw new BridgeError('message-too-large','not-started');
    const readOnly = ['list','consumers','inspect-prompt'].includes(String(request.operation));
    for(let attempt=0;;attempt++) {
      try {return await this.#secretOnce(request,signal);}
      catch(failure) {if(!readOnly||attempt>=9||!(failure instanceof BridgeError)||failure.code!=='unavailable'||signal?.aborted)throw failure;await delay(100);}
    }
  }
  async #secretOnce(request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if(signal?.aborted)throw new BridgeError('channel-closed');
    const handle = await this.client.request('secret-administration.begin', request) as string;
    try {
      const deadline = Date.now()+120000;
      while (Date.now()<deadline) {
        if(signal?.aborted)throw new BridgeError('channel-closed');
        let status: {status:string;result?:unknown;code?:string};
        try {status = await this.client.request('secret-administration.status', {handle}) as typeof status;}
        catch(failure) {if(failure instanceof BridgeError && failure.code==='unavailable'){await delay(100);continue;}throw failure;}
        if (status.status==='completed') return status.result;
        if (status.status==='failed') throw new BridgeError(status.code ?? 'unavailable');
        await delay(100);
      }
      throw new BridgeError('outcome-unknown');
    } finally { await this.client.request('secret-administration.release', {handle}).catch(()=>{}); }
  }
  readonly client: Client;
  readonly access: 'local'|'private';
  private constructor(socket: WebSocket, rpc: Rpc, channel: string, access: 'local'|'private' = 'private') {
    this.access = access;
    this.#socket = socket; this.#rpc = rpc; this.#channel = channel;
    this.client = new Client((method, args) => rpc.request(method, args, channel));
    this.#receive = event => this.#hello(event); window.addEventListener('message', this.#receive);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.#visibilityWatch);
    socket.addEventListener('close', () => {
      this.#localeStop();
      window.removeEventListener('message', this.#receive); rpc.close(); this.client.dispose();
      for (const binding of this.#frames) this.#detach(binding); this.#frames.clear();
      this.#closed = true; clearTimeout(this.#visibilityTimer); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.#visibilityWatch);
      for (const listener of this.#disconnectListeners) listener();
    });
  }
  onDisconnect(listener: () => void): () => void {
    this.#disconnectListeners.add(listener);
    if (this.#closed) listener();
    return () => { this.#disconnectListeners.delete(listener); };
  }
  static async connect(): Promise<RootBridge> {
    if (window.top !== window || location.protocol !== 'http:' || location.hostname !== '127.0.0.1') throw new BridgeError('channel-closed', 'not-started');
    const bootstrap = location.hash.slice(1); history.replaceState(null, '', '/');
    let token: string | null;
    try { token = bootstrap || sessionStorage.getItem('rintawa.session') || ''; } catch { throw new BridgeError('unavailable', 'not-started'); }
    const socket = new WebSocket(`ws://${location.host}/bridge`); const rpc = new Rpc(value => socket.send(JSON.stringify(value)), 2000, () => socket.close());
    return new Promise((resolve, reject) => {
      // A transport failure is not proof the server revoked a saved session.
      // Keep it available for reconnect; explicit logout still clears it.
      const timer = setTimeout(() => { socket.close(); reject(new BridgeError('unavailable')); }, 5000);
      const fail = () => { clearTimeout(timer); rpc.close(); socket.close(); reject(new BridgeError('channel-closed')); };
      const invalidReply = () => { forgetSession(); fail(); };
      socket.addEventListener('open', () => socket.send(JSON.stringify({ v: 1, type: 'auth', token })), { once: true });
      socket.addEventListener('error', fail, { once: true });
      const closed = () => fail(); socket.addEventListener('close', closed, { once: true });
      const ready = (event: MessageEvent) => {
        let value: unknown; try { value = JSON.parse(event.data); } catch { invalidReply(); return; }
        if (record(value) && value.v === 1 && value.type === 'denied' && (value.code === 'authentication-required' || value.code === 'session-unavailable')) {
          clearTimeout(timer); socket.removeEventListener('close', closed); socket.removeEventListener('error', fail);
          if (value.code === 'authentication-required') forgetSession();
          rpc.close(); socket.close(); reject(new BridgeError(value.code, 'not-started')); return;
        }
        if (!record(value) || value.v !== 1 || value.type !== 'ready' || typeof value.token !== 'string' || !asciiId(value.channel) || (value.access !== 'local' && value.access !== 'private')) { invalidReply(); return; }
        clearTimeout(timer); socket.removeEventListener('message', ready); socket.removeEventListener('close', closed); socket.removeEventListener('error', fail);
        try { sessionStorage.setItem('rintawa.session', value.token); } catch { rpc.close(); socket.close(); reject(new BridgeError('unavailable')); return; }
        const bridge = new RootBridge(socket, rpc, value.channel, value.access);
        socket.addEventListener('message', event => { try {
          const message = JSON.parse(event.data);
          if (record(message) && message.v === 1 && message.type === 'secret-prompt' && message.channel === bridge.#channel && asciiId(message.reference)) bridge.#secretNotification(message.reference);
          else if(record(message)&&message.v===1&&message.type==='secret-prompt-closed'&&message.channel===bridge.#channel&&asciiId(message.reference))bridge.#secretEnded?.(message.reference);
          else rpc.accept(message);
        } catch { rpc.close('protocol-error'); socket.close(); } });
        resolve(bridge);
      };
      socket.addEventListener('message', ready);
    });
  }
  #offers = new OfferCache();
  #catalogIdle = Promise.resolve();
  #queuedCatalog?: Promise<View[]>;
  list(): Promise<View[]> {
    // Nested panels check their activation for every request. Batch callers
    // waiting for a fresh read, without reusing a snapshot taken before a call.
    if (!this.#queuedCatalog) {
      this.#queuedCatalog = this.#catalogIdle.then(() => {
        this.#queuedCatalog = undefined;
        return this.#readCatalog();
      });
      this.#catalogIdle = this.#queuedCatalog.then(() => {}, () => {});
    }
    return this.#queuedCatalog;
  }
  async #readCatalog(): Promise<View[]> {
    let views: View[];
    for (let attempt = 0; ; attempt++) {
      if (this.#closed) throw new BridgeError('channel-closed', 'not-started');
      try { views = await this.client.request('ui.list') as View[]; break; }
      catch (error) {
        if (attempt || !(error instanceof BridgeError) || !['unavailable','limit-exceeded','queue-full'].includes(error.code)) throw error;
        await delay(120);
      }
    }
    for (const binding of this.#frames) if (!views.some(v => v.id === binding.view.id && v.activation === binding.view.activation)) void this.#release(binding).catch(() => this.disconnect());
    if (views.some(view => !('hasOffers' in view) && 'navigation' in view)) {
      return describeViews(this.client, views);
    }
    return this.#offers.read(views, ids => this.client.request('ui.offers', {ids}));
  }
  async mount(targetView: View, container: HTMLElement, {onClosed=()=>{},state={},signal,onCloseRequest,onMessage,workspace}:{
    workspace?:WorldContext;
    onMessage?:MessageHandler;
    onClosed?:()=>void;state?:ViewState;signal?:AbortSignal;onCloseRequest?:()=>void;
  } = {}): Promise<{ frame: HTMLIFrameElement; close: () => Promise<void>; updateWorkspace:(next:WorldContext)=>void }> {
    let view: View, mounted: { channel: string; url: string };
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new DOMException('View mount cancelled', 'AbortError');
      const catalog = await this.list();
      if (signal?.aborted) throw new DOMException('View mount cancelled', 'AbortError');
      const candidates = catalog.filter(v => v.id === targetView.id && v.activation === targetView.activation);
      if (candidates.length !== 1 || !viewState(state)) throw new BridgeError('unavailable', 'not-started');
      view = candidates[0];
      try {
        mounted = await this.client.request('ui.mount', { id:view.id }) as { channel: string; url: string };
        break;
      } catch (error) {
        // Only an explicit admission rejection guarantees no channel exists.
        if (!(error instanceof BridgeError) || error.outcome !== 'not-started') {
          this.disconnect();
          throw error;
        }
        if (attempt >= 2 || !['unavailable','limit-exceeded','queue-full'].includes(error.code)) throw error;
        await delay(80 * (attempt + 1));
      }
    }
    try {
      if (signal?.aborted) throw new DOMException('View mount cancelled', 'AbortError');
      const target = new URL(mounted.url, location.origin);
      if (target.origin !== location.origin || !target.pathname.startsWith('/bundle/') || !asciiId(mounted.channel)) throw new BridgeError('protocol-error');
      const bytes = crypto.getRandomValues(new Uint8Array(32)); const nonce = encodeBytes(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
      target.hash = new URLSearchParams({ rtwBridge: nonce }).toString();
      const frame = document.createElement('iframe'); frame.sandbox.add('allow-scripts'); frame.referrerPolicy = 'no-referrer'; frame.style.visibility = 'hidden'; frame.style.colorScheme = this.#themeFor(view).mode; frame.src = target.href;
      const binding: FrameBinding = { view, workspace, state, frame, channel: mounted.channel, nonce, slots: new Map(), loaded: false, used: false, closed: false, pending: new Set(), onClosed, onCloseRequest, onMessage };
      binding.bootstrap = setTimeout(() => { if (!binding.used || binding.themePending !== undefined) void this.#release(binding).catch(() => this.disconnect()); }, 5000);
      this.#frames.add(binding); this.#visibilityWatch(); frame.addEventListener('load', () => { if (binding.loaded) void this.#release(binding).catch(() => this.disconnect()); else binding.loaded = true; });
      container.append(frame);
      return { frame, close: () => this.#release(binding), updateWorkspace:next=>{
        if(binding.closed||!binding.workspace||binding.workspace===next)return;
        binding.workspace=next;
        binding.port?.postMessage({v:1,type:'workspace',workspace:next});
      }};
    } catch (error) {
      try { await this.#unmountChannel(mounted.channel); } catch { this.disconnect(); }
      throw error;
    }
  }
  #hello(event: MessageEvent): void {
    const data = event.data;
    if (event.origin !== 'null' || !record(data) || data.v !== 1 || data.type !== 'rtw:hello' || typeof data.nonce !== 'string') return;
    const binding = [...this.#frames].find(binding => binding.loaded && !binding.used && !binding.closed && binding.frame.contentWindow === event.source && binding.nonce === data.nonce);
    if (!binding || !binding.frame.contentWindow) return;
    binding.used = true; binding.visibilityEvents = data.visibility === true;
    if (data.themeReady === true) binding.themePending = this.#themeRevision;
    else { clearTimeout(binding.bootstrap); binding.frame.style.visibility = ''; }
    const ports = new MessageChannel(); binding.port = ports.port1;
    ports.port1.onmessage = event => {
      const value = event.data;
      if (binding.closed) return;
      if (record(value) && value.v === 1 && value.type === 'theme-ready' && typeof value.revision === 'number' && Number.isSafeInteger(value.revision)) {
        if (binding.themePending === value.revision) {
          binding.themePending = undefined; clearTimeout(binding.bootstrap);
          binding.frame.style.visibility = ''; this.#visibilityWatch();
        }
        return;
      }
      if (!record(value) || value.v !== 1 || !asciiId(value.id) || typeof value.method !== 'string' || !record(value.args) || Object.keys(value).some(key => !['v', 'id', 'method', 'args'].includes(key)) || binding.pending.has(value.id)) { void this.#release(binding).catch(() => this.disconnect()); return; }
      const id = value.id;
      if (binding.pending.size >= 8) { ports.port1.postMessage({ v: 1, id, ok: false, error: { code: 'limit-exceeded', outcome: 'not-started' } }); return; }
      binding.pending.add(id);
      const operation = this.#callFrame(binding, value.method, value.args);
      operation.then(
        value => { if (!binding.closed) ports.port1.postMessage({ v: 1, id, ok: true, value }); },
        error => { if (!binding.closed) ports.port1.postMessage({ v: 1, id, ok: false, error: { code: error instanceof BridgeError ? error.code : 'unavailable', outcome: error instanceof BridgeError ? error.outcome : 'unknown' } }); },
      ).finally(() => binding.pending.delete(id));
    };
    ports.port1.onmessageerror = () => { void this.#release(binding).catch(() => this.disconnect()); }; ports.port1.start();
    binding.frame.contentWindow.postMessage({ v: 1, type: 'rtw:init', nonce: binding.nonce, state: binding.state, visible: this.#frameVisible(binding), updateReview: !!this.#intent, workspace:binding.workspace, theme: this.#themeFor(binding.view), themeRevision: this.#themeRevision, worldId: binding.view.worldId, locale: getLocale(binding.view.worldId), localePreference: getLocalePreference(binding.view.worldId) }, '*', [ports.port2]);
    if(binding.layout)ports.port1.postMessage({v:1,type:'stage-layout',layout:binding.layout});
    if (data.themeReady !== true) ports.port1.postMessage({ v: 1, type: 'theme', theme: this.#themeFor(binding.view) });
  }
  // Downloads remain bound to the requesting frame's asset-read authority.
  // The root owns the file save operation; no iframe gains download/navigation permissions.
  async #downloadAsset(binding: FrameBinding, reference: AssetRef, name: string): Promise<void> {
    const request = (method: string, args: Record<string, unknown>) => this.#rpc.request(method, args, binding.channel);
    const size = Number(reference.size);
    const picker = (window as Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{ createWritable(): Promise<{ write(bytes: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> }> }).showSaveFilePicker;
    let writer: Awaited<ReturnType<Awaited<ReturnType<NonNullable<typeof picker>>>['createWritable']>> | undefined;
    let reader: string | undefined;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    try {
      if (picker && navigator.userActivation?.isActive) {
        try { writer = await (await picker.call(window, { suggestedName: name })).createWritable(); }
        catch (error) {
          // Some browser versions disallow native pickers from relayed gestures.
          // Cancellation is not a request for an automatic fallback download.
          if (!(error instanceof DOMException) || error.name !== 'SecurityError') throw error;
        }
      }
      if (binding.closed) throw new BridgeError('channel-closed');
      reader = handle(await request('asset-store.open-asset', { reference }));
      for (let offset = 0; offset < size;) {
        if (binding.closed) throw new BridgeError('channel-closed');
        const bytes = decodeBytes(await request('asset-store.read-asset', { handle: reader, maximumBytes: Math.min(ASSET_READ_CHUNK_BYTES, size - offset) }));
        if (!bytes.length || bytes.length > size - offset) throw new BridgeError('protocol-error');
        if (writer) await writer.write(bytes); else chunks.push(bytes);
        offset += bytes.length;
      }
      if (binding.closed) throw new BridgeError('channel-closed');
      if (writer) await writer.close();
      else {
        const url = URL.createObjectURL(new Blob(chunks, { type: 'application/octet-stream' }));
        const link = document.createElement('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch (error) {
      await writer?.abort().catch(() => {});
      throw error;
    } finally {
      if (reader) await request('asset-store.close-asset', { handle: reader }).catch(() => {});
    }
  }
  async #callFrame(binding: FrameBinding, method: string, args: Record<string, unknown>): Promise<unknown> {
    if(method==='ui.presentation'){
      if (typeof args.modal !== 'boolean' || ('viewport' in args && typeof args.viewport !== 'boolean') ||
          Object.keys(args).some(key => key !== 'modal' && key !== 'viewport')) throw new BridgeError('invalid-request','not-started');
      if (!args.modal || this.#frameVisible(binding)) {
        this.#presentDialog(binding, args.modal && args.viewport === true);
        binding.frame.toggleAttribute('data-modal', args.modal && this.#dialogOwner !== binding);
      }
      return null;
    }
    if(method==='ui.slot.layout'){
      const slot=typeof args.slot==='string'&&binding.slots.get(args.slot);
      const clip=foregroundClip(args.foreground);
      if(!slot||!slot.stage||!slot.frame||binding.closed||clip===null||!stageLayout(args.layout)||typeof args.inert!=='boolean')
        throw new BridgeError('invalid-request','not-started');
      binding.frame.style.clipPath=clip;
      slot.box.inert=args.inert;
      const child=[...this.#frames].find(b=>b.frame===slot.frame);
      if(!child||child.closed)throw new BridgeError('channel-closed','not-started');
      child.port?.postMessage({v:1,type:'stage-layout',layout:args.layout});
      child.layout=args.layout;
      return null;
    }
    if(method==='ui.stage-color'||method==='ui.stage-panel'){
      const owner=binding.parent;
      const slot=owner&&[...owner.slots].find(([,s])=>s.stage&&s.frame===binding.frame);
      if(!slot||binding.closed||!this.#frameVisible(binding))throw new BridgeError('unavailable','not-started');
      if(method==='ui.stage-color'){
        if(!this.#intent||(args.seed!==null&&(typeof args.seed!=='string'||!/^#[\da-f]{6}$/i.test(args.seed))))
          throw new BridgeError('invalid-request','not-started');
        return this.#intent(method,args,binding.view,()=>!binding.closed&&this.#frameVisible(binding));
      }
      const {id,action}=args;
      if(typeof id!=='string'||!id||id.length>256||!['toggle','close','expand'].includes(String(action))||typeof action!=='string')
        throw new BridgeError('invalid-request','not-started');
      owner.port?.postMessage({v:1,type:'slot-action',slot:slot[0],id,action});
      return null;
    }
    if (method==='ui.notice'||method.startsWith('ui.cache.')){
      if(binding.closed||!this.#intent)throw new BridgeError('unavailable','not-started');
      return this.#intent(method,args,binding.view,()=>!binding.closed&&this.#frameVisible(binding));
    }
    if (method === 'ui.image-preview') {
      if (binding.closed || !this.#frameVisible(binding) || !this.#imagePreview) throw new BridgeError('unavailable','not-started');
      const preview = imagePreview(args);
      const source = new Client((method, args) => binding.closed
        ? Promise.reject(new BridgeError('channel-closed','not-started')) : this.#callFrame(binding, method, args), {}, binding.view.worldId);
      this.#imagePreview(preview, source, binding.view);
      return null;
    }
    if (method === 'ui.open-link') {
      if (binding.closed || !this.#frameVisible(binding)) throw new BridgeError('unavailable','not-started');
      if (Object.keys(args).join(',') !== 'url' || typeof args.url !== 'string' || args.url.length > 4096) throw new BridgeError('invalid-request','not-started');
      let url: URL;
      try { url = new URL(args.url); } catch { throw new BridgeError('invalid-request','not-started'); }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new BridgeError('invalid-request','not-started');
      if (window.confirm(`Open external link?\n${url.href}`)) window.open(url.href, '_blank', 'noopener,noreferrer');
      return null;
    }
    if (method === 'ui.asset-download') {
      if (binding.closed || !this.#frameVisible(binding)) throw new BridgeError('unavailable','not-started');
      if (Object.keys(args).sort().join(',') !== 'name,reference' || typeof args.name !== 'string' || !args.name.trim() || args.name.length > 255 || !record(args.reference)) throw new BridgeError('invalid-request','not-started');
      const r = args.reference;
      if (Object.keys(r).sort().join(',') !== 'digest,mediaType,size' || typeof r.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(r.digest) || typeof r.size !== 'string' || !/^[1-9][0-9]{0,9}$/.test(r.size) || Number(r.size)>MAX_ASSET_BYTES || typeof r.mediaType !== 'string' || r.mediaType.length>127) throw new BridgeError('invalid-request','not-started');
      const name = args.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_');
      if (binding.download) throw new BridgeError('limit-exceeded','not-started');
      if (!window.confirm(`Download ${name} (${(Number(r.size)/1024/1024).toFixed(2)} MiB)?`)) return null;
      binding.download = { status: 'pending' };
      void this.#downloadAsset(binding, r as AssetRef, name).then(() => { binding.download = { status: 'ready' }; }, () => { binding.download = { status: 'failed' }; });
      return null;
    }
    if (method === 'ui.asset-download-status') {
      if (Object.keys(args).length) throw new BridgeError('invalid-request','not-started');
      const value = binding.download;
      if (value?.status !== 'pending') binding.download = undefined;
      return value ?? { status: 'idle' };
    }
    // Releasing a bound child is idempotent and needs no fresh catalog authority.
    if (method === 'ui.slot.close' || method === 'ui.slot.clear') return this.#slot(binding, method, args, []);
    if (method === 'ui.open-view') return this.#openView(binding, args);
    if (method === 'ui.request-permissions') return this.#requestPermissions(binding, args);
    // Geometry never grants access. Child operations share a single fresh catalog read.
    if (method === 'ui.slot.update' && !binding.closed) return this.#slot(binding, method, args, []);
    const nested = binding.parent ? await this.list() : undefined;
    if (binding.closed) throw new BridgeError('channel-closed', 'not-started');
    if(method==='ui.slot.notify'){
      if(Object.keys(args).length!==1 || !viewState(args.state))throw new BridgeError('invalid-request','not-started');
      if(!binding.parent){
        if(!binding.onMessage)throw new BridgeError('invalid-request','not-started');
        binding.onMessage(args.state,value=>{
          if(!binding.closed&&viewState(value))binding.port?.postMessage({v:1,type:'slot-message',slot:'',state:value});
        });
        return null;
      }
      const owner=binding.parent;
      const entry=[...owner.slots].find(([,s])=>s.frame===binding.frame);
      if(!entry||owner.closed||!owner.port)throw new BridgeError('channel-closed','not-started');
      owner.port.postMessage({v:1,type:'slot-message',slot:entry[0],state:args.state});
      return null;
    }
    if (method === 'ui.close-view') {
      if (Object.keys(args).length || !binding.onCloseRequest) throw new BridgeError('invalid-request','not-started');
      setTimeout(()=>{if(!binding.closed)binding.onCloseRequest?.();},0);
      return null;
    }
    if (method === 'ui.views' || method.startsWith('ui.slot.') || ['ui.return-home', 'ui.world-controls', 'ui.world-power', 'ui.configure-world', 'ui.review-delete-world', 'ui.profile.read', 'ui.profile.edit', 'ui.profile.snapshot', 'ui.profile.setup', 'ui.settings.scope', 'ui.theme.list', 'ui.theme.preset', 'ui.theme.select', 'ui.review-update', 'ui.open-world', 'ui.create-world', 'ui.theme.set', 'ui.css-snippets', 'ui.locale.set', 'ui.world-cover.set', 'ui.web-runtime.settings', 'ui.web-runtime.apply'].includes(method)) {
      const catalog = nested ?? await this.list();
      const source = catalog.find(v => v.id === binding.view.id && v.activation === binding.view.activation);
      if (binding.closed || !source) throw new BridgeError('unavailable', 'not-started');
      if ((method === 'ui.review-update' || method === 'ui.theme.preset' || method === 'ui.web-runtime.apply') && !this.#frameVisible(binding)) throw new BridgeError('unavailable','not-started');
      if (method === 'ui.views') {
        if (Object.keys(args).length) throw new BridgeError('invalid-request', 'not-started');
        return catalog.filter(v => v.worldId === source.worldId);
      }
      if (method.startsWith('ui.slot.')) return this.#slot(binding, method, args, catalog);
      if (!this.#intent) throw new BridgeError('unavailable', 'not-started');
      return this.#intent(method, args, source, () => !binding.closed && this.#frameVisible(binding));
    }
    return this.#rpc.request(method, args, binding.channel);
  }
  async #slot(binding: FrameBinding, method: string, args: Record<string, unknown>, catalog: View[]): Promise<null> {
    if (method === 'ui.slot.clear' && !Object.keys(args).length) { await Promise.all([...binding.slots.keys()].map(id => this.#closeSlot(binding, id))); return null; }
    const allowed = method === 'ui.slot.mount' ? ['slot', 'reference', 'rect', 'clip', 'state', 'stage', 'closable'] : method === 'ui.slot.update' ? ['slot', 'rect', 'clip'] : method === 'ui.slot.close' ? ['slot'] : [];
    if (!allowed.length || Object.keys(args).some(key => !allowed.includes(key)) || !asciiId(args.slot)) throw new BridgeError('invalid-request', 'not-started');
    const id = args.slot;
    if (method === 'ui.slot.close') { await this.#closeSlot(binding, id); return null; }
    const validRectangle = (value: unknown): value is Rectangle => record(value) && Object.keys(value).sort().join(',') === 'height,width,x,y' && Object.values(value).every(v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 65536) && (value.width as number) >= 0 && (value.height as number) >= 0;
    if (!validRectangle(args.rect) || ('clip' in args && !validRectangle(args.clip))) throw new BridgeError('invalid-request', 'not-started');
    const geometry = args.rect, innerClip = args.clip as Rectangle | undefined;
    if (method === 'ui.slot.update') {
      const slot = binding.slots.get(id); if (!slot) throw new BridgeError('invalid-request', 'not-started');
      slot.ownerWidth=binding.frame.clientWidth;slot.ownerHeight=binding.frame.clientHeight;
      slot.rect = geometry; slot.clip = innerClip; this.#positionSlot(binding, slot); return null;
    }
    if (binding.slots.has(id) || !record(args.reference) || Object.keys(args.reference).sort().join(',') !== 'activation,componentId,instanceId' || !viewState(args.state)) throw new BridgeError('invalid-request', 'not-started');
    const target = catalog.filter(v => v.worldId === binding.view.worldId && v.restoreKey.instanceId === (args.reference as Record<string, unknown>).instanceId && v.restoreKey.componentId === (args.reference as Record<string, unknown>).componentId && v.activation === (args.reference as Record<string, unknown>).activation);
    if (target.length !== 1) throw new BridgeError('unavailable', 'not-started');
    if(args.stage!==undefined&&(args.stage!==true||!binding.workspace||[...binding.slots.values()].some(item=>item.stage))||
       args.closable!==undefined&&args.closable!==true)throw new BridgeError('invalid-request','not-started');
    for(let owner:FrameBinding|undefined=binding;owner;owner=owner.parent){
      if(owner.view.id===target[0].id)throw new BridgeError('invalid-request','not-started');
    }
    const host=binding.frame.parentElement;
    if(!host)throw new BridgeError('unavailable','not-started');
    // Root owns both siblings. Keeping the slot inside the originating surface
    // makes its stacking, clipping and visibility identical in every presentation.
    if(getComputedStyle(host).position==='static')host.style.position='relative';
    const box=document.createElement('div');box.className='rtw-view-slot';box.style.cssText='position:absolute;z-index:1;overflow:hidden;display:none;isolation:isolate;';
    // The compositor paints only its declared foreground regions over the stage.
    // Both documents remain separate, sandboxed siblings with host-owned ports.
    if(args.stage){
      host.style.isolation='isolate';
      box.style.zIndex='-1';
    }
    host.append(box);
    const slot: Slot = { stage:args.stage===true,ownerWidth:binding.frame.clientWidth,ownerHeight:binding.frame.clientHeight,rect: geometry, clip: innerClip, box, abort: new AbortController() }; binding.slots.set(id, slot);
    this.#scheduleReconcile();
    try {
      const mounted = await this.mount(target[0],box,{
        onCloseRequest:args.closable?()=>binding.port?.postMessage({v:1,type:'slot-action',slot:id}):undefined,
        onClosed:()=>{
          if(binding.slots.get(id)!==slot)return;
          binding.slots.delete(id);
          if(slot.stage)this.#resetStage(binding);
          box.remove();
          binding.port?.postMessage({v:1,type:'slot-closed',slot:id});
        },
        state:args.state,signal:slot.abort.signal
      });
      if (binding.closed || binding.slots.get(id) !== slot) { await mounted.close(); throw new BridgeError('channel-closed'); }
      slot.close = mounted.close; slot.frame = mounted.frame;
      const child = [...this.#frames].find(b => b.frame === mounted.frame)!; child.parent = binding;
      const update = () => { if (binding.closed || binding.slots.get(id) !== slot) return; this.#positionSlot(binding, slot); requestAnimationFrame(update); }; update();
      return null;
    } catch (error) { if (binding.slots.get(id) === slot) binding.slots.delete(id); box.remove(); throw error; }
  }
  #positionSlot(binding: FrameBinding, slot: Slot): void {
    const parent = binding.frame.getBoundingClientRect(), rect = slot.rect;
    const intended = { left: parent.left + rect.x, top: parent.top + rect.y };
    const clip = binding.parent ? binding.frame.parentElement!.getBoundingClientRect() : parent;
    let left = Math.max(0, parent.left, clip.left, intended.left), top = Math.max(0, parent.top, clip.top, intended.top);
    let right = Math.min(innerWidth, parent.right, clip.right, intended.left + rect.width), bottom = Math.min(innerHeight, parent.bottom, clip.bottom, intended.top + rect.height), visible = !!binding.frame.getClientRects().length;
    if (slot.clip) {
      left = Math.max(left, parent.left + slot.clip.x); top = Math.max(top, parent.top + slot.clip.y);
      right = Math.min(right, parent.left + slot.clip.x + slot.clip.width); bottom = Math.min(bottom, parent.top + slot.clip.y + slot.clip.height);
    }
    for (let element: HTMLElement | null = binding.frame; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') visible = false;
      const bounds = element.getBoundingClientRect();
      if (/^(hidden|clip|auto|scroll)$/.test(style.overflowX)) { left = Math.max(left, bounds.left + element.clientLeft); right = Math.min(right, bounds.left + element.clientLeft + element.clientWidth); }
      if (/^(hidden|clip|auto|scroll)$/.test(style.overflowY)) { top = Math.max(top, bounds.top + element.clientTop); bottom = Math.min(bottom, bounds.top + element.clientTop + element.clientHeight); }
    }
    const width = Math.max(0, right - left), height = Math.max(0, bottom - top);
    const host=slot.box.parentElement;
    if(!host)return;
    const anchor=host.getBoundingClientRect();
    // A pre-resize box can otherwise intercept clicks on newly exposed controls.
    const resized=slot.ownerWidth!==binding.frame.clientWidth||slot.ownerHeight!==binding.frame.clientHeight;
    Object.assign(slot.box.style,{display:width&&height&&visible?'block':'none',pointerEvents:resized?'none':'',
      left:`${left-anchor.left-host.clientLeft+host.scrollLeft}px`,top:`${top-anchor.top-host.clientTop+host.scrollTop}px`,width:`${width}px`,height:`${height}px`});
    if (slot.frame) Object.assign(slot.frame.style, { position: 'absolute', border: '0', left: `${intended.left - left}px`, top: `${intended.top - top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  }
  #resetStage(binding:FrameBinding){
    binding.frame.style.clipPath='';
    if(!binding.closed)void this.#intent?.('ui.stage-color',{seed:null},binding.view,()=>!binding.closed).catch(()=>{});
  }
  async #closeSlot(binding: FrameBinding, id: string): Promise<void> {
    const slot = binding.slots.get(id); if (!slot) return;
    if(slot.stage)this.#resetStage(binding);
    binding.slots.delete(id); slot.abort.abort(); slot.box.remove(); await slot.close?.();
  }
  #scheduleReconcile(): void {
    if (this.#closed || this.#reconcileTimer || ![...this.#frames].some(binding => binding.slots.size)) return;
    this.#reconcileTimer = setTimeout(async () => {
      this.#reconcileTimer = undefined;
      try { await this.list(); } catch { /* Retry discovery; never replay a mutation. */ }
      this.#scheduleReconcile();
    }, 500);
  }
  async #requestPermissions(binding: FrameBinding, args: Record<string, unknown>): Promise<null> {
    if (!this.#permissionRequest) throw new BridgeError('invalid-request', 'not-started');
    const request = permissionReview(args);
    if (request.components.some(c=>c.builtinAction) && (binding.view.worldId!==null || !this.#frameVisible(binding)))
      throw new BridgeError('permission-denied','not-started');
    const view = resolveView(binding.view.restoreKey, await this.list());
    if (binding.closed || !view || view.id !== binding.view.id || view.activation !== binding.view.activation) throw new BridgeError('unavailable', 'not-started');
    binding.permissionLifetime ??= new AbortController();
    if (!this.#permissionRequest(view, request, binding.permissionLifetime.signal)) throw new BridgeError('limit-exceeded', 'not-started');
    return null;
  }
  async #openView(binding: FrameBinding, args: Record<string, unknown>): Promise<null> {
    const request = openViewRequest(args);
    const catalog = await this.list();
    const handler = this.#presentation;
    if (binding.closed || (request.presentation === 'dialog' && !this.#frameVisible(binding))) throw new BridgeError('unavailable','not-started');
    const {source,target} = resolveOpenView(binding.view, request, catalog);
    let root=binding;
    while(root.parent)root=root.parent;
    if(root.workspace){
      if(!root.port||target.id===root.view.id||!this.#frameVisible(binding))throw new BridgeError('unavailable','not-started');
      setTimeout(()=>{if(!root.closed&&!binding.closed)root.port?.postMessage({v:1,type:'open-view',view:target,request});},0);
      return null;
    }
    if(!handler)throw new BridgeError('unavailable','not-started');
    const present = handler(target, request, source);
    // Reply before opening a presentation can retire/remount the source port.
    setTimeout(() => { if (!binding.closed && this.#presentation === handler) present(); }, 0);
    return null;
  }
  #detach(binding: FrameBinding): void {
    this.#presentDialog(binding, false);
    binding.closed = true;
    binding.permissionLifetime?.abort();
    clearTimeout(binding.bootstrap);
    for (const id of [...binding.slots.keys()]) void this.#closeSlot(binding, id).catch(() => this.disconnect());
    for (const child of this.#frames) if (child.parent === binding) void this.#release(child).catch(() => this.disconnect());
    binding.port?.postMessage({ v: 1, type: 'close' }); binding.port?.close(); binding.frame.remove(); this.#frames.delete(binding); binding.onClosed();
  }
  async #release(binding: FrameBinding): Promise<void> {
    if (binding.closed) return; this.#detach(binding);
    await this.#unmountChannel(binding.channel);
  }
  async #unmountChannel(channel: string): Promise<void> {
    // Cleanup is idempotent; retrying it never retries a domain mutation.
    for (let attempt = 0; ; attempt++) {
      try { await this.client.request('ui.unmount', { channel }); return; }
      catch (error) {
        if (error instanceof BridgeError && ['channel-closed', 'invalid-request'].includes(error.code)) return;
        if (error instanceof BridgeError && ['limit-exceeded', 'unavailable'].includes(error.code) && attempt < 40 && this.#socket.readyState === WebSocket.OPEN) { await delay(25); continue; }
        throw error;
      }
    }
  }
  theme(theme: Theme | ResolvedTheme, world?:{id:string;theme:ResolvedTheme}): void {
    this.#worldTheme=world;
    this.#theme = isResolvedTheme(theme) ? theme : resolveTheme(theme);
    applyTheme(this.#theme); this.#themeRevision++;
    for (const binding of this.#frames) {
      const resolved=this.#themeFor(binding.view);
      binding.frame.style.colorScheme = resolved.mode;
      if (binding.themePending !== undefined) binding.themePending = this.#themeRevision;
      binding.port?.postMessage({ v: 1, type: 'theme', theme: resolved, revision: this.#themeRevision });
    }
  }
  async logout(): Promise<void> { try { await this.client.request('session.close'); } finally { forgetSession(); this.disconnect(); } }
  disconnect(): void { this.#closed = true; this.#localeStop(); clearTimeout(this.#visibilityTimer); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.#visibilityWatch); clearTimeout(this.#reconcileTimer); window.removeEventListener('message', this.#receive); for (const binding of this.#frames) this.#detach(binding); this.#socket.close(); this.#rpc.close(); this.client.dispose(); }
}

/** Strict decoding of bounded application JSON, including opaque nested data. */
export function parseUniqueJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  let offset = 0;
  const space = () => { while (/\s/.test(text[offset] ?? '') && offset < text.length) offset++; };
  const string = (): string => {
    const start = offset++;
    while (offset < text.length) {
      const ch = text[offset++];
      if (ch === '\\') offset++;
      else if (ch === '"') return JSON.parse(text.slice(start, offset)) as string;
    }
    throw SyntaxError('invalid JSON string');
  };
  const scan = (depth: number): void => {
    if (depth > 128) throw SyntaxError('JSON nesting limit');
    space();
    const ch = text[offset];
    if (ch === '"') { string(); return; }
    if (ch === '{') {
      offset++; space(); const keys = new Set<string>();
      while (text[offset] !== '}') {
        space(); const key = string();
        if (keys.has(key)) throw SyntaxError('duplicate JSON key');
        keys.add(key); space(); offset++; scan(depth + 1); space();
        if (text[offset] !== ',') break;
        offset++;
      }
      offset++; return;
    }
    if (ch === '[') {
      offset++; space();
      while (text[offset] !== ']') {
        scan(depth + 1); space(); if (text[offset] !== ',') break; offset++;
      }
      offset++; return;
    }
    while (offset < text.length && !/[\s,\]}]/.test(text[offset])) offset++;
  };
  scan(0); return value;
}
