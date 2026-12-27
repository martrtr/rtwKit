import { displayProviderError } from './provider-errors';
import { t, useLocale } from './i18n.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Client, type Caller } from '@rintawa/bridge';
import { DomainClient, DomainError, observeResource, type Observation } from '@rintawa/domain';
import { NotificationProvider, Notice, Button, Dialog, Icon, Input, Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { ApiKeyField, credentialSlot, type Credential, type KeyChoice } from './ApiKeyField';
import { ConnectionState, probeDetail, needsAccess, useModels, type Probe, type ProbeQueue } from './Models';
import { type Kind, type ProviderTemplate } from './provider-catalog';

import { ProviderPage, ProviderPicker } from './ProviderPicker';
import { ModelField } from '@rintawa/ui';
import { Presets } from './Presets';
import type {PresetSummary} from './tavern-preset';
import type {ModelChoice} from '@rintawa/ui';
export type Config = { baseUrl: string; model: string; requiresApiKey: boolean; maxOutputTokens: number; temperature: number; thinking?: boolean; requestTimeoutSeconds?: number };
export type Connection = { id: string; localOnly: boolean; label: string; template: Kind; config: Config };
type Description = { presets?:PresetSummary[]|null; activePresetId?:string|null; worldId: string | null; instanceId: string; connections: Connection[] | null; catalogError: string | null; defaultConnectionId: string | null; instanceDefault?: {revision:string|null;modelChoice:{connectionId:string|null;model:string|null}|null} };
type Draft = { urlHint?: string; id: string; localOnly: boolean; expected?: Connection; label: string; template: Kind; config: Config };

const originFor = (base: string) => { try { const url = new URL(base); return url.protocol === 'http:' ? url.origin : null; } catch { return null; } };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Settings unavailable';
function ConnectionHealth({ domain, connection, enabled, revision, queue, onAccess, onInventory }: { domain: DomainClient | null; connection: Connection; enabled: boolean; revision: number; queue: ProbeQueue; onAccess: (config: Config, localOnly: boolean) => void; onInventory:(id:string, models:ModelChoice[])=>void }) {
  const [attempt,setAttempt]=useState(0);
  const probe = useModels(domain, connection.config, connection, enabled, revision+attempt, queue, connection.id, undefined, undefined, connection.localOnly, 0, true);
  useEffect(()=>{onInventory(connection.id,probe.models);},[probe.models,connection.id,onInventory]);
  return <><ConnectionState probe={probe} /><button className="icon-button" aria-label={t('Check connection')} title={t('Check connection')} disabled={!enabled||probe.state==='checking'} onClick={()=>needsAccess(probe) ? onAccess(connection.config, connection.localOnly) : setAttempt(v=>v+1)}><Icon name="refresh" size={17}/></button></>;
}
function App() {
  useLocale();
  const client = useRef<Client | null>(null); const domain = useRef<DomainClient | null>(null); const alive = useRef(true);
  const [inventories,setInventories]=useState<Record<string,ModelChoice[]>>({});
  const updateInventory=useCallback((id:string,models:ModelChoice[])=>setInventories(previous=>previous[id]===models?previous:({...previous,[id]:models})),[]);
  const [info, setInfo] = useState<Description | null>(null); const [busy, setBusy] = useState(true);
  const [error, setError] = useState(''); const [keyWarning, setKeyWarning] = useState<{reason:string;rejected:boolean}|null>(null); const [notice, setNotice] = useState(''); const [uncertain, setUncertain] = useState(false); const [writeDenied, setWriteDenied] = useState(false);
  const queue = useRef(Promise.resolve()); const [revision, setRevision] = useState(0);
  const [manualRefresh,setManualRefresh]=useState(0);
  const [keyBusy, setKeyBusy] = useState(false); const [credentialEpoch, setCredentialEpoch] = useState(0);
  const [modelAccessIntent, setModelAccessIntent] = useState<string | null>(null);
  const accessAttempts = useRef(new Set<string>());
  const [keyChoice, setKeyChoice] = useState<KeyChoice>({value: ''});
  const [adding, setAdding] = useState(false); const [draft, setDraft] = useState<Draft | null>(null); const [removing, setRemoving] = useState<Connection | null>(null);
  const watch = useRef<Observation|null>(null); const [readError,setReadError]=useState('');
  const read = async () => { await watch.current?.refresh(); };
  useEffect(() => {
    alive.current = true;
    connectPanel().then(async value => {
      if (!alive.current) { value.dispose(); return; }
      const current = await value.request('runtime-context.current') as {principal: Caller};
      const owner = await value.request('runtime-context.resolve-provider', {id:'rintawa.inference.text',version:2,instanceId:current.principal.instanceId,componentId:'backend'}) as Caller|null;
      if (!owner) throw new BridgeError('provider-unavailable','not-started');
      client.current = value; value.onPermissionsChanged(() => { if (alive.current) { setRevision(v => v + 1); setWriteDenied(false); void read().catch(failure => setError(errorText(failure))); } });
      domain.current = new DomainClient({query:(point,payload,signal)=>value.queryPeer(point,payload,owner,signal)}, 'rintawa/ai-provider/v1');
      watch.current=observeResource({client:value,points:['rintawa/ai/connections-changed/v1'],
        read:signal=>domain.current!.request<Description>('describe',{},signal),
        apply:data=>{setInfo(data);setReadError('');},failed:failure=>{setReadError(errorText(failure));}});
      await read();
    }).catch(failure => { if (alive.current) setError(errorText(failure)); }).finally(() => { if (alive.current) setBusy(false); });
    return () => { alive.current = false; watch.current?.close(); client.current?.dispose(); };
  }, []);
  const mutate = async (method: string, args: Record<string, unknown> = {}) => {
    if (!domain.current) return;
    setBusy(true); setError(''); setKeyWarning(null); setNotice('');
    try {
      const result = await domain.current.request<Connection | null>(method, args);
      if (!alive.current) return;
      if (result && (method === 'add-connection' || method === 'edit-connection')) {
        setDraft({id: result.id, localOnly: result.localOnly, expected: result, label: result.label, template: result.template, config: {...result.config}});
        if ((result.config.requiresApiKey && (keyChoice.value || keyChoice.id)) || keyChoice.id === null) {
          const entered = keyChoice.value;
          setKeyChoice({value: '', id: keyChoice.id});
          try {
            let id = keyChoice.id;
            if (entered) {
              const entry = await client.current!.credential<Credential>('backend', credentialSlot(result.id, result.localOnly), {action: 'create', label: result.label, value: entered, automatic: true, display: {suffixChars: 4}});
              id = entry.id; setKeyChoice({value: '', id});
            }
            if (id) await client.current!.credential('backend', credentialSlot(result.id, result.localOnly), {action: 'select', id});
            else if (keyChoice.id === null) await client.current!.credential('backend', credentialSlot(result.id, result.localOnly), {action: 'clear'});
          } catch (failure) {
            const rejected = failure instanceof BridgeError && failure.outcome === 'not-started';
            if (!rejected) setUncertain(true);
            setKeyWarning({reason:errorText(failure),rejected});
            await read().catch(()=>{}); return;
          }
        }
        // Promote only the backend-observed successful draft matching the actual
        // saved provider and bound credential. Cache failures never undo Save.
        await domain.current.request('commit-model-cache', {expected: result}).catch(()=>{});
      }
      if (result && draft && (method === 'add-connection' || method === 'edit-connection')) {
        // A template may already allow this connection in the current World.
        // Review sharing on an explicit setup action even when its local probe succeeded.
        const changed = !draft.expected || !sameDestination || result.config.requiresApiKey !== draft.expected.config.requiresApiKey;
        if (changed && !result.localOnly && !accessAttempts.current.has(draftAccessKey!)) {
          await requestAccess(result.config, false);
        } else if (needsAccess(draftProbe)) {
          askDraftAccess();
        }
      }
      setKeyChoice({value: ''}); setDraft(null); setRemoving(null); setNotice('Saved.'); await read().catch(()=>{});
    } catch (failure) {
      if (alive.current) {
        const rejected = (failure instanceof DomainError || failure instanceof BridgeError) && failure.outcome === 'not-started' && failure.code !== 'configuration-write-unknown';
        if(failure instanceof DomainError && failure.code==='shared-settings-write-permission-required')setWriteDenied(true);
        if (!rejected) { setUncertain(true); setError('Save outcome unknown. Check saved connections before making another change.'); }
        else setError(failure instanceof DomainError && failure.code==='configuration-changed' ? 'Settings changed in another window. Reopen the editor to use the latest settings.' : errorText(failure));
      }
    } finally { if (alive.current) setBusy(false); }
  };
  const refresh = async () => { setRevision(v => v + 1); setBusy(true); setError(''); setKeyWarning(null); try { await read(); if(uncertain){setDraft(null);setRemoving(null);} setUncertain(false); } catch (failure) { setError(errorText(failure)); } finally { if (alive.current) setBusy(false); } };
  const saveInstanceDefault = async (connection: Connection|null) => {
    if(!domain.current||!info?.worldId||!info.instanceDefault)return;
    setBusy(true);setError('');setNotice('');
    try {
      const operation=await domain.current.begin('begin-set-instance-default',{
        expectedRevision:info.instanceDefault.revision,modelChoice:!connection||connection.id===info.defaultConnectionId && !connection.localOnly ? null : {connectionId:connection.id,model:null},
      });
      const result=await domain.current.wait(operation);
      if(result.status==='committed'){await read().catch(failure=>setReadError(errorText(failure)));}
      else if(result.status==='failed')setError(result.reason);
      else {setUncertain(true);setError('Save outcome unknown. Read the World choice before editing again.');}
    } catch(failure) {
      const rejected=(failure instanceof DomainError||failure instanceof BridgeError)&&failure.outcome==='not-started';
      if(!rejected)setUncertain(true);
      setError(errorText(failure));
    } finally {setBusy(false);}
  };
  const start = (preset: ProviderTemplate) => { setAdding(false); setKeyChoice({value: ''}); setDraft({ urlHint: preset.urlHint, id: crypto.randomUUID(), localOnly: false, label: preset.label, template: preset.template, config: { baseUrl: preset.baseUrl, model: preset.model ?? '', requiresApiKey: false, maxOutputTokens: 1024, temperature: 0.7, thinking: false, requestTimeoutSeconds: 90 } }); };
  const activeConnection=info?.connections?.find(c=>c.id===(info.instanceDefault?.modelChoice?.connectionId??info.defaultConnectionId));
  const activeModel=info?.instanceDefault?.modelChoice?.model??activeConnection?.config.model;
  const activeContext=activeConnection&&inventories[activeConnection.id]?.find(m=>m.id===activeModel)?.contextLength;
  const requestAccess = useCallback(async (config: Config, localOnly: boolean) => {
    if (!client.current) return;
    const origin = originFor(config.baseUrl);
    const runtime = ['http-request'];
    if (!localOnly) runtime.push('published-preference-read');
    if (config.requiresApiKey) runtime.push('shared-credential-read');
    try {
      await client.current.request('ui.request-permissions', {
        componentId: 'backend', runtime, httpOrigins: origin ? [origin] : [], reuseAcrossScopes: !localOnly,
      });
    } catch (failure) { setError(errorText(failure)); }
  }, []);
  const canonicalBase = (base: string) => {try {return new URL(base).href.replace(/\/+$/, '');} catch {return base;}};
  const sameDestination = draft?.expected && canonicalBase(draft.expected.config.baseUrl) === canonicalBase(draft.config.baseUrl);
  const credentialId = sameDestination ? draft.expected!.id : draft?.id;
  const saveConnectionId = sameDestination ? draft.expected!.id : draft?.id;
  const chooseDraftKey = (choice: KeyChoice) => {
    setKeyChoice(choice);
    setDraft(current => current ? {...current, config: {...current.config, requiresApiKey: !!(choice.value || choice.id)}} : current);
  };
  const draftExpected = draft?.expected && sameDestination && draft.expected.config.requiresApiKey === draft.config.requiresApiKey ? draft.expected : undefined;
  const draftProbe = useModels(domain.current, draft?.config, draftExpected, !!draft && !busy && !keyBusy, revision, queue, credentialId, keyChoice.value || keyChoice.preview || undefined, keyChoice.bound && draftExpected ? undefined : keyChoice.id, draft?.localOnly, credentialEpoch, true, manualRefresh);
  const locked = busy || uncertain || keyBusy;
  const draftAccessKey = draft ? JSON.stringify([draft.id, canonicalBase(draft.config.baseUrl), draft.localOnly, draft.config.requiresApiKey]) : null;
  const askDraftAccess = (retry = false) => {
    if (!draft || !draftAccessKey || !needsAccess(draftProbe)) return;
    const attempt = draftAccessKey;
    if (!retry && accessAttempts.current.has(attempt)) return;
    accessAttempts.current.add(attempt);
    void requestAccess(draft.config, draft.localOnly);
  };
  // Opening the model picker or entering a key is an explicit discovery intent.
  // Wait for the diagnostic result instead of asking on each URL keystroke.
  useEffect(() => {
    if (!draftAccessKey) { accessAttempts.current.clear(); setModelAccessIntent(null); return; }
    if ((modelAccessIntent === draftAccessKey || !!keyChoice.value.trim() || !!keyChoice.id) && !locked) askDraftAccess();
  }, [draftAccessKey, modelAccessIntent, draftProbe.state, locked, keyChoice.value, keyChoice.id]);

  const errorDisplay = keyWarning ? t(keyWarning.rejected
    ? 'Provider saved, but API key was not confirmed: {reason}. Choose or enter a key and save again.'
    : 'Provider saved, but API key was not confirmed: {reason}. Check saved keys before retrying.', {reason:displayProviderError(keyWarning.reason)}) : displayProviderError(error);
  const setup=client.current?.initialState.presentedAs==='setup';
  return <main className="manage-page ai-settings" data-setup={setup} data-subpage={setup && (adding || !!draft)}>
    <h1>{t('AI models')}</h1>
    {info&&!setup&&<button className="manage-scope" data-local={!!info.worldId} disabled={locked}
       onClick={()=>void client.current?.request('ui.settings.scope').catch(failure=>setError(errorText(failure)))}>
      <span className="orbit-tile"><Icon name={info.worldId?'world':'globe'}/></span>
      <span><small>{t(info.worldId?'Managing world':'General settings')}</small><b>{info.worldId?client.current?.initialState.scopeTitle||t('Current world'):'Rintawa'}</b></span>
      <Icon name="chevron"/>
    </button>}
    <div className="manage-stack ai-settings-content">
    {(readError||uncertain)&&<div><Status error>{displayProviderError(readError||'Check saved connections before another change.')}</Status><Button disabled={busy} onClick={()=>void refresh()}>{uncertain? t('Check saved connections') : t('Retry reads')}</Button></div>}
    {busy && !info && <Status>{t('Loading connections…')}</Status>}
    {info?.catalogError && <Status error>{displayProviderError(info.catalogError)}</Status>}
    {writeDenied && <Button disabled={locked} onClick={() => void client.current?.request('ui.request-permissions', {componentId:'backend',reuseAcrossScopes:!draft?.localOnly,runtime:['published-preference-read','published-preference-write','shared-credential-read'],httpOrigins:[],secretRead:[]}).catch(failure=>setError(errorText(failure)))}>{t('Allow shared settings…')}</Button>}
    {info?.catalogError === 'shared-connections-permission-required' && <Button disabled={locked} onClick={() => void client.current?.request('ui.request-permissions', { componentId: 'backend', reuseAcrossScopes:true, runtime: ['published-preference-read','shared-credential-read'], httpOrigins: [], secretRead: [] }).catch(failure => setError(errorText(failure)))}>{t('Allow shared providers…')}</Button>}
    <div className="ai-connections orbit-group" data-scope={info?.worldId?"world":"home"}>
      {info?.worldId&&info.instanceDefault&&<button className="orbit-row" disabled={locked||!!readError||!!info.catalogError}
        onClick={()=>void saveInstanceDefault(null)}>
        <span className="orbit-tile"><Icon name="globe"/></span>
        <span><b>{t('Shared model')}</b><small>{t('Follow general settings')}</small></span>
        <Icon name={info.instanceDefault.modelChoice?'chevronRight':'check'}/>
      </button>}
      {info?.connections?.map(connection => <article className="ai-connection manage-line" data-active={connection.id===activeConnection?.id} key={connection.id}>
      <button className="orbit-row ai-choose-connection" aria-label={t('Select {name}', {name:connection.label})} aria-pressed={connection.id===activeConnection?.id}
        disabled={locked||!!readError||!!info.catalogError||(info.worldId!=null&&!info.instanceDefault)}
        onClick={()=>{
          if(info.worldId) {
            const choice=info.instanceDefault?.modelChoice;
            const inherit=connection.id===info.defaultConnectionId && !connection.localOnly;
            if(inherit ? !!choice : choice?.connectionId!==connection.id || !!choice?.model) void saveInstanceDefault(connection);
          } else if(connection.id!==info.defaultConnectionId) void mutate('set-default',{expected:connection,expectedDefault:info.defaultConnectionId});
        }}>
        <span className="orbit-tile" data-tone="bot"><Icon name="bot"/></span>
        <span><b>{connection.label}</b><small>{connection.config.model||t('No model')}{connection.localOnly?' · '+t(info.worldId?'World only':'Baseline only'):''}</small></span>
        <Icon name={connection.id===activeConnection?.id?'check':'chevronRight'} size={18}/>
      </button>
      <button className="icon-button" title={t('Edit')} aria-label={t('Edit')+' '+connection.label} disabled={locked} onClick={() => { setKeyChoice({value: ''}); setDraft({ id: crypto.randomUUID(), localOnly: connection.localOnly, expected: connection, label: connection.label, template: connection.template, config: { ...connection.config } }); }}><Icon name="slidersHorizontal"/></button>
    </article>)}</div>
    {info&&<Button className="primary ai-add" disabled={locked||!!info.catalogError||(info.connections?.length??0)>=32} onClick={()=>setAdding(true)}><Icon name="plus"/>{t('Add provider')}</Button>}
    {info&&!setup&&<details className="manage-card ai-advanced">
      <summary>{t('Generation presets')}</summary>
      {activeConnection&&<div className="manage-line"><b>{activeConnection.label}</b>
        <ConnectionHealth domain={domain.current} connection={activeConnection} enabled={!draft} revision={revision} queue={queue} onAccess={requestAccess} onInventory={updateInventory}/>
      </div>}
    {info && <Presets client={client.current} domain={domain.current} presets={info.presets??[]} activePresetId={info.activePresetId??null} locked={locked||!!readError||!!info.catalogError} refresh={read} allowShared={()=>void client.current?.request('ui.request-permissions',{componentId:'backend',reuseAcrossScopes:true,runtime:['published-preference-read','published-preference-write','shared-credential-read'],httpOrigins:[],secretRead:[]}).catch(failure=>setError(errorText(failure)))} model={activeModel?{name:activeModel,context:activeContext}:undefined}/>}
    </details>}
    {info && !!info.connections?.length && !activeConnection && <Status>{t('Choose a primary provider.')}</Status>}
    <Notice level={keyWarning ? "warning" : "error"} message={error || keyWarning ? errorDisplay : ''} />
    <Notice level="success" message={t(notice)} />
    </div>
    <ProviderPicker client={client.current} open={adding} preserve={!!draft && !draft.expected} onClose={() => setAdding(false)} onSelect={start}/>
    <div className="ai-provider-editor"><ProviderPage inline={setup} open={!!draft} title={draft?.expected ? t('Edit provider') : t('New provider')} headerActions={draft && !draft.expected && <button data-rtw-back="" type="button" className="icon-button ai-provider-back" aria-label={t('Back to providers')} disabled={locked} onClick={() => {setKeyChoice({value: ''}); setDraft(null); setAdding(true);}}><Icon name="arrow"/></button>} onClose={() => { if (!busy && !keyBusy) {setDraft(null); setKeyChoice({value: ''});} }}>
      {draft && <div className="ai-form" role="form" aria-label={t('Provider')}>
        <label htmlFor="ai-label">{t('Name')}</label><Input id="ai-label" value={draft.label} disabled={locked} onChange={e => setDraft({ ...draft, label: e.target.value })} autoFocus={!setup} />
        <label className="ai-checkbox"><input className="manage-switch" type="checkbox" checked={draft.localOnly} disabled={locked || !!draft.expected} onChange={e=>{setKeyChoice({value:keyChoice.value});setDraft({...draft,localOnly:e.target.checked,config:{...draft.config,requiresApiKey:!!keyChoice.value}});}}/>{info?.worldId ? t('For this World only') : t('For baseline only')}</label>
        <label htmlFor="ai-url">{t('API base URL')}</label><Input id="ai-url" value={draft.config.baseUrl} disabled={locked} placeholder={draft.urlHint ?? "https://your-provider.example/v1"} onChange={e => {
          const baseUrl=e.target.value;
          const changed=canonicalBase(baseUrl)!==canonicalBase(draft.config.baseUrl);
          if(changed)setKeyChoice({value:''});
          setDraft({...draft,id:changed&&(keyChoice.bound||draft.id===draft.expected?.id)?crypto.randomUUID():draft.id,config:{...draft.config,baseUrl}});
        }} />
        {draft.urlHint && !draft.config.baseUrl && <p className="ai-help ai-url-hint">{t('Example: {url}', {url:draft.urlHint})}</p>}
        {client.current && <ApiKeyField key={draft.expected?.id ?? draft.id} client={client.current} id={credentialId!} unsaved={!sameDestination} localOnly={draft.localOnly} label={draft.label} choice={keyChoice} usingKey={draft.config.requiresApiKey} onChange={chooseDraftKey} onBusyChange={busy => {setKeyBusy(busy); if (!busy) setCredentialEpoch(v => v + 1);}} disabled={locked}/>}
        {!draft.config.requiresApiKey && <p className="ai-help">{t('Optional. Paste a key to enable authentication, or leave empty for a server without an API key.')}</p>}
        <div className="ai-model-heading"><label htmlFor="ai-model">{t('Model')}</label><ConnectionState probe={draftProbe} /><button className="icon-button" aria-label={t('Refresh models')} onMouseDown={event => event.preventDefault()} disabled={locked} onClick={() => {setModelAccessIntent(draftAccessKey);if (needsAccess(draftProbe)) askDraftAccess(true); else setManualRefresh(v => v + 1);}}><Icon name="refresh" size={17}/></button></div>
        <ModelField id="ai-model" value={draft.config.model} models={draftProbe.models} disabled={locked} onOpen={() => setModelAccessIntent(draftAccessKey)} onChange={model => setDraft(current => current ? {...current, config: {...current.config, model}} : current)}/>
        <p className="ai-help">{probeDetail(draftProbe)}{draftProbe.omitted ? ' '+t('{count} additional models omitted.', {count:draftProbe.omitted}) : ''}</p>
        <details><summary>{t('Advanced')}</summary>{draft.template === 'ollama' && <><label htmlFor="ai-thinking">{t('Thinking')}</label><select id="ai-thinking" value={draft.config.thinking ? 'default' : 'off'} onChange={event => setDraft({...draft,config:{...draft.config,thinking:event.target.value==='default'}})}><option value="off">{t('Off')}</option><option value="default">{t('Server default')}</option></select><p className="ai-help">{t('Off requests a visible answer directly. Server default may spend the output limit on reasoning.')}</p></>}<label htmlFor="ai-timeout">{t('Request time limit (seconds)')}</label><Input id="ai-timeout" type="number" min={1} max={300} value={draft.config.requestTimeoutSeconds ?? 90} onChange={e => setDraft({...draft, config:{...draft.config, requestTimeoutSeconds:Number(e.target.value)}})} /><p className="ai-help">{t('Total time for one request, including streaming. The World’s execution limit covers the entire turn.')}</p><p className="ai-help">{t('Used when the active generation preset does not specify a value.')}</p><label htmlFor="ai-output">{t('Default maximum output tokens')}</label><Input id="ai-output" type="number" min={1} max={2147483647} value={draft.config.maxOutputTokens} onChange={e => setDraft({ ...draft, config: { ...draft.config, maxOutputTokens: Number(e.target.value) } })} /><label htmlFor="ai-temperature">{t('Default temperature')}</label><Input id="ai-temperature" type="number" min={0} max={2} step={0.1} value={draft.config.temperature} onChange={e => setDraft({ ...draft, config: { ...draft.config, temperature: Number(e.target.value) } })} /></details>
        {!!draft.expected && <Status>{t('Changing the URL or key requirement needs approval for the new destination or credential.')}</Status>}
        {writeDenied && <Button disabled={locked} onClick={() => void client.current?.request('ui.request-permissions',{componentId:'backend',reuseAcrossScopes:!draft?.localOnly,runtime:['published-preference-read','published-preference-write','shared-credential-read'],httpOrigins:[],secretRead:[]}).catch(failure=>setError(errorText(failure)))}>{t('Allow shared settings…')}</Button>}
        <footer>{draft.expected&&<Button className="danger" disabled={locked} onClick={()=>setRemoving(draft.expected!)}><Icon name="trash"/>{t('Delete')}</Button>}<Button disabled={busy || keyBusy} onClick={() => {setDraft(null); setKeyChoice({value: ''});}}>{t('Cancel')}</Button><Button className="primary" disabled={locked || !!info?.catalogError || !draft.label.trim() || !draft.config.baseUrl.trim() || !draft.config.model.trim()} onClick={() => void mutate(draft.expected ? 'edit-connection' : 'add-connection', { id: saveConnectionId, ...(draft.expected ? { expected: draft.expected } : {localOnly: draft.localOnly}), label: draft.label, template: draft.template, config: draft.config })}>{t('Save provider')}</Button></footer>
      </div>}
    </ProviderPage></div>
    <Dialog open={!!removing} title={t('Delete provider')} onClose={() => { if (!busy) setRemoving(null); }}><p>{t('Delete {name}? Its shared API key remains available until you remove it in Secrets.', {name:removing?.label ?? ''})}</p><footer><Button disabled={busy} onClick={() => setRemoving(null)}>{t('Cancel')}</Button><Button disabled={locked} onClick={() => removing && void mutate('delete-connection', { expected: removing })}>{t('Delete provider')}</Button></footer></Dialog>
  </main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
