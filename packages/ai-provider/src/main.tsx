import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Client, type Caller } from '@rintawa/bridge';
import { DomainClient, DomainError, observeResource, type Observation } from '@rintawa/domain';
import { Button, Dialog, Icon, Input, Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { ApiKeyField, credentialSlot, type Credential, type KeyChoice } from './ApiKeyField';
import { ConnectionState, needsAccess, useModels, type Probe, type ProbeQueue } from './Models';
import { recognizeProvider, type Kind, type ProviderTemplate } from './provider-catalog';
import { ProviderLogo } from './ProviderLogo';
import { ProviderPicker } from './ProviderPicker';
import { ModelField } from './ModelField';
export type Config = { baseUrl: string; model: string; requiresApiKey: boolean; maxOutputTokens: number; temperature: number; thinking?: boolean; requestTimeoutSeconds?: number };
export type Connection = { id: string; localOnly: boolean; label: string; template: Kind; config: Config };
type Description = { worldId: string | null; instanceId: string; connections: Connection[] | null; catalogError: string | null; defaultConnectionId: string | null; instanceDefault?: {revision:string|null;modelChoice:{connectionId:string|null;model:string|null}|null} };
type Draft = { urlHint?: string; id: string; localOnly: boolean; expected?: Connection; label: string; template: Kind; config: Config };

const originFor = (base: string) => { try { const url = new URL(base); return url.protocol === 'http:' ? url.origin : null; } catch { return null; } };
const providerError = (code: string) => ({
  'shared-connections-unavailable': 'Cannot load shared providers. Ai Provider on Home and in this World must be running and use the same build. An imported World may need updating.',
  'shared-connections-permission-required': 'Allow access to the shared provider list for this World.',
} as Record<string, string>)[code] ?? code;
const errorText = (error: unknown) => providerError(error instanceof Error ? error.message : 'Settings unavailable');
function ConnectionHealth({ domain, connection, enabled, revision, queue, onAccess }: { domain: DomainClient | null; connection: Connection; enabled: boolean; revision: number; queue: ProbeQueue; onAccess: (config: Config, probe: Probe) => void }) {
  const [attempt,setAttempt]=useState(0);
  const probe = useModels(domain, connection.config, connection, enabled, revision+attempt, queue);
  return <><ConnectionState probe={probe} /><button className="icon-button" aria-label="Check connection" title="Check connection" disabled={!enabled||probe.state==='Checking'} onClick={()=>needsAccess(probe) ? onAccess(connection.config, probe) : setAttempt(v=>v+1)}>↻</button></>;
}
function App() {
  const client = useRef<Client | null>(null); const domain = useRef<DomainClient | null>(null); const alive = useRef(true);
  const [info, setInfo] = useState<Description | null>(null); const [busy, setBusy] = useState(true);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [uncertain, setUncertain] = useState(false); const [writeDenied, setWriteDenied] = useState(false);
  const queue = useRef(Promise.resolve()); const [revision, setRevision] = useState(0);
  const [keyBusy, setKeyBusy] = useState(false);
  const [modelAccessIntent, setModelAccessIntent] = useState<string | null>(null);
  const accessAttempts = useRef(new Set<string>());
  const [keyChoice, setKeyChoice] = useState<KeyChoice>({value: ''});
  const [adding, setAdding] = useState(false); const [draft, setDraft] = useState<Draft | null>(null); const [removing, setRemoving] = useState<Connection | null>(null);
  const [instanceChoice,setInstanceChoice]=useState<{connectionId:string|null;model:string|null}|null>(null);
  const watch = useRef<Observation|null>(null); const [readError,setReadError]=useState('');
  const read = async () => { await watch.current?.refresh(); };
  useEffect(() => {
    alive.current = true;
    connectPanel().then(async value => {
      if (!alive.current) { value.dispose(); return; }
      const current = await value.request('runtime-context.current') as {principal: Caller};
      const owner = await value.request('runtime-context.resolve-provider', {id:'rintawa.inference.text',version:2,instanceId:current.principal.instanceId,componentId:'backend'}) as Caller|null;
      if (!owner) throw new BridgeError('provider-unavailable','not-started');
      client.current = value; value.onPermissionsChanged(() => { if (alive.current) { setRevision(v => v + 1); setWriteDenied(false); setNotice('Access allowed.'); void read().catch(failure => setError(errorText(failure))); } });
      domain.current = new DomainClient({query:(point,payload,signal)=>value.queryPeer(point,payload,owner,signal)}, 'rintawa/ai-provider/v1');
      watch.current=observeResource({client:value,points:['rintawa/ai/connections-changed/v1'],
        read:signal=>domain.current!.request<Description>('describe',{},signal),
        apply:data=>{setInfo(data);setInstanceChoice(data.instanceDefault?.modelChoice??null);setReadError('');},failed:failure=>{setReadError(errorText(failure));}});
      await read();
    }).catch(failure => { if (alive.current) setError(errorText(failure)); }).finally(() => { if (alive.current) setBusy(false); });
    return () => { alive.current = false; watch.current?.close(); client.current?.dispose(); };
  }, []);
  const mutate = async (method: string, args: Record<string, unknown> = {}) => {
    if (!domain.current) return;
    setBusy(true); setError(''); setNotice('');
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
            setError(`Provider saved, but API key was not confirmed: ${errorText(failure)}. ${rejected ? 'Choose or enter a key and save again.' : 'Check saved keys before retrying.'}`);
            await read().catch(()=>{}); return;
          }
        }
      }
      // Saving never requests permissions already granted. A denied draft probe
      // may request the missing access once; cancelling does not trigger a loop.
      if (result && draft && needsAccess(draftProbe)) askDraftAccess();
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
  const refresh = async () => { setRevision(v => v + 1); setBusy(true); setError(''); try { await read(); if(uncertain){setDraft(null);setRemoving(null);} setUncertain(false); } catch (failure) { setError(errorText(failure)); } finally { if (alive.current) setBusy(false); } };
  const saveInstanceDefault = async () => {
    if(!domain.current||!info?.worldId||!info.instanceDefault)return;
    setBusy(true);setError('');setNotice('');
    try {
      const operation=await domain.current.begin('begin-set-instance-default',{
        expectedRevision:info.instanceDefault.revision,modelChoice:instanceChoice,
      });
      const result=await domain.current.wait(operation);
      if(result.status==='committed'){setNotice('World model choice saved.');await read().catch(failure=>setReadError(errorText(failure)));}
      else if(result.status==='failed')setError(result.reason);
      else {setUncertain(true);setError('Save outcome unknown. Read the World choice before editing again.');}
    } catch(failure) {
      const rejected=(failure instanceof DomainError||failure instanceof BridgeError)&&failure.outcome==='not-started';
      if(!rejected)setUncertain(true);
      setError(errorText(failure));
    } finally {setBusy(false);}
  };
  const start = (preset: ProviderTemplate) => { setAdding(false); setKeyChoice({value: ''}); setDraft({ urlHint: preset.urlHint, id: crypto.randomUUID(), localOnly: false, label: preset.label, template: preset.template, config: { baseUrl: preset.baseUrl, model: preset.model ?? '', requiresApiKey: false, maxOutputTokens: 1024, temperature: 0.7, thinking: false, requestTimeoutSeconds: 90 } }); };
  const selected = info?.connections?.find(c => c.id === info.defaultConnectionId);
  const requestAccess = useCallback(async (config: Config, probe: Probe) => {
    if (!client.current || !needsAccess(probe)) return;
    const network = probe.state === 'Permission required';
    const origin = network ? originFor(config.baseUrl) : null;
    try {
      await client.current.request('ui.request-permissions', { componentId: 'backend',
        runtime: [network ? 'http-request' : 'shared-credential-read'], httpOrigins: origin ? [origin] : [], secretRead: [] });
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
  const draftExpected = draft?.expected && draft.expected.config.baseUrl === draft.config.baseUrl && draft.expected.config.requiresApiKey === draft.config.requiresApiKey ? draft.expected : undefined;
  const draftProbe = useModels(domain.current, draft?.config, draftExpected, !!draft && !busy && !keyBusy, revision, queue, keyChoice.value || undefined);
  const locked = busy || uncertain || keyBusy;
  const draftAccessKey = draft ? `${draft.id}:${canonicalBase(draft.config.baseUrl)}` : null;
  const askDraftAccess = (retry = false) => {
    if (!draft || !draftAccessKey || !needsAccess(draftProbe)) return;
    const attempt = `${draftAccessKey}:${draftProbe.state}`;
    if (!retry && accessAttempts.current.has(attempt)) return;
    accessAttempts.current.add(attempt);
    void requestAccess(draft.config, draftProbe);
  };
  // Opening the model picker is an explicit request to discover models.
  // Wait for the diagnostic result instead of asking on each URL keystroke.
  useEffect(() => {
    if (!draftAccessKey) { accessAttempts.current.clear(); setModelAccessIntent(null); return; }
    if (modelAccessIntent === draftAccessKey && !locked) askDraftAccess();
  }, [draftAccessKey, modelAccessIntent, draftProbe.state, locked]);

  return <main className="ai-settings"><div className="ai-settings-content"><header className="ai-heading"><h2>Ai Provider {info?.instanceId ? `· ${info.instanceId.slice(-8)}` : ''}</h2></header>
    <p className="ai-help">{info?.worldId ? "Shared providers are available everywhere; local providers are available only in this World." : "Manage shared providers and providers available only in baseline."}</p>{(readError||uncertain)&&<div><Status error>{readError||'Check saved connections before another change.'}</Status><Button disabled={busy} onClick={()=>void refresh()}>{uncertain?'Check saved connections':'Retry reads'}</Button></div>}
    {busy && !info && <Status>Loading connections…</Status>}
    {info?.catalogError && <Status error>{providerError(info.catalogError)}</Status>}
    {writeDenied && <Button disabled={locked} onClick={() => void client.current?.request('ui.request-permissions', {componentId:'backend',runtime:['published-preference-read','published-preference-write','shared-credential-read'],httpOrigins:[],secretRead:[]}).catch(failure=>setError(errorText(failure)))}>Allow shared settings…</Button>}
    {info?.catalogError === 'shared-connections-permission-required' && <Button disabled={locked} onClick={() => void client.current?.request('ui.request-permissions', { componentId: 'backend', runtime: ['published-preference-read','shared-credential-read'], httpOrigins: [], secretRead: [] }).catch(failure => setError(errorText(failure)))}>Allow shared providers…</Button>}
    {info?.worldId && info.instanceDefault && <section className="ai-connection ai-world-choice" aria-label="This AI instance">
      <h3>This World’s AI choice</h3>
      <p className="ai-help">Applies to this AI instance only. Requests can still choose a different connection or model.</p>
      <div className="ai-world-fields"><label htmlFor="ai-world-connection">Connection
      <select id="ai-world-connection" disabled={locked} value={instanceChoice?.connectionId??''}
        onChange={event=>setInstanceChoice(event.target.value?{connectionId:event.target.value,model:instanceChoice?.model??null}:(instanceChoice?.model?{connectionId:null,model:instanceChoice.model}:null))}>
        <option value="">Use shared primary</option>{info.connections?.map(connection=><option key={connection.id} value={connection.id}>{connection.label}</option>)}
      </select></label>
      <label htmlFor="ai-world-model">Model ID override
      <Input id="ai-world-model" disabled={locked} value={instanceChoice?.model??''} placeholder="Use connection’s saved model"
        onChange={event=>setInstanceChoice(event.target.value?{connectionId:instanceChoice?.connectionId??null,model:event.target.value}:(instanceChoice?.connectionId?{connectionId:instanceChoice.connectionId,model:null}:null))}/></label></div>
      <Button disabled={locked||!!info.catalogError} onClick={()=>void saveInstanceDefault()}>Save World choice</Button>
    </section>}
    {info && <h3 className="ai-shared-heading">Providers</h3>}
    {info && <div className="ai-toolbar"><Button className="primary" disabled={locked || !!info.catalogError || (info.connections?.length ?? 0) >= 32} onClick={() => setAdding(true)}>Add provider</Button></div>}
    <div className="ai-connections">{info?.connections?.map(connection => <article className="ai-connection" key={connection.id}>
      <div className="ai-connection-name"><ProviderLogo client={client.current} preset={recognizeProvider(connection.label, connection.template, connection.config.baseUrl)}/><h3>{connection.label}</h3>{connection.localOnly&&<span className="ai-selected">{info?.worldId ? "World only" : "Baseline only"}</span>}<ConnectionHealth domain={domain.current} connection={connection} enabled={!draft} revision={revision} queue={queue} onAccess={requestAccess} />{info.defaultConnectionId === connection.id && <span className="ai-selected">Primary</span>}</div>
      <p>{connection.config.model || 'No model'} <span>· {connection.template === 'ollama' ? 'Ollama' : 'OpenAI-compatible'}</span></p><code>{connection.config.baseUrl}</code>
      <div className="ai-connection-actions">{info.defaultConnectionId !== connection.id && <Button disabled={locked} onClick={() => void mutate('set-default', { expected: connection, expectedDefault: info.defaultConnectionId })}>Make primary</Button>}<Button disabled={locked} onClick={() => { setKeyChoice({value: ''}); setDraft({ id: crypto.randomUUID(), localOnly: connection.localOnly, expected: connection, label: connection.label, template: connection.template, config: { ...connection.config } }); }}>Edit</Button><Button disabled={locked} onClick={() => setRemoving(connection)}>Delete</Button></div>

    </article>)}</div>
    {info?.connections?.length === 0 && <Status>Add your first provider.</Status>}
    {info && !!info.connections?.length && !selected && <Status>Choose a primary provider.</Status>}
    {error && <Status error>{error}</Status>}{notice && <Status>{notice}</Status>}
    </div>
    <ProviderPicker client={client.current} open={adding} preserve={!!draft && !draft.expected} onClose={() => setAdding(false)} onSelect={start}/>
    <div className="ai-provider-editor"><Dialog open={!!draft} title={draft?.expected ? 'Edit provider' : 'New provider'} headerActions={draft && !draft.expected && <button type="button" className="icon-button ai-provider-back" aria-label="Back to providers" disabled={locked} onClick={() => {setKeyChoice({value: ''}); setDraft(null); setAdding(true);}}><Icon name="arrow"/></button>} onClose={() => { if (!busy && !keyBusy) {setDraft(null); setKeyChoice({value: ''});} }}>
      {draft && <div className="ai-form" role="form" aria-label="Provider">
        <label htmlFor="ai-label">Name</label><Input id="ai-label" value={draft.label} disabled={locked} onChange={e => setDraft({ ...draft, label: e.target.value })} autoFocus />
        <label className="ai-checkbox"><input type="checkbox" checked={draft.localOnly} disabled={locked || !!draft.expected} onChange={e=>{setKeyChoice({value:keyChoice.value});setDraft({...draft,localOnly:e.target.checked,config:{...draft.config,requiresApiKey:!!keyChoice.value}});}}/>{info?.worldId ? 'For this World only' : 'For baseline only'}</label>
        <label htmlFor="ai-url">API base URL</label><Input id="ai-url" value={draft.config.baseUrl} disabled={locked} placeholder={draft.urlHint ?? "https://your-provider.example/v1"} onChange={e => {setKeyChoice({value: ''}); setDraft({ ...draft, id: draft.expected && draft.id === draft.expected.id ? crypto.randomUUID() : draft.id, config: { ...draft.config, baseUrl: e.target.value } });}} />
        {draft.urlHint && !draft.config.baseUrl && <p className="ai-help ai-url-hint">Example: {draft.urlHint}</p>}
        {client.current && <ApiKeyField key={draft.expected?.id ?? draft.id} client={client.current} id={credentialId!} localOnly={draft.localOnly} label={draft.label} choice={keyChoice} usingKey={draft.config.requiresApiKey} onChange={chooseDraftKey} onBusyChange={setKeyBusy} disabled={locked}/>}
        {!draft.config.requiresApiKey && <p className="ai-help">Optional. Paste a key to enable authentication, or leave empty for a server without an API key.</p>}
        <div className="ai-model-heading"><label htmlFor="ai-model">Model</label><ConnectionState probe={draftProbe} /><button className="icon-button" aria-label="Refresh models" disabled={draftProbe.state === 'Checking'} onClick={() => {if (needsAccess(draftProbe)) askDraftAccess(true); else setRevision(v => v + 1);}}>↻</button></div>
        <ModelField id="ai-model" value={draft.config.model} models={draftProbe.models} disabled={locked} onOpen={() => setModelAccessIntent(draftAccessKey)} onChange={model => setDraft(current => current ? {...current, config: {...current.config, model}} : current)}/>
        <p className="ai-help">{draftProbe.detail}{draftProbe.omitted ? ` ${draftProbe.omitted} more models omitted.` : ''}</p>
        <details><summary>Advanced</summary>{draft.template === 'ollama' && <><label htmlFor="ai-thinking">Thinking</label><select id="ai-thinking" value={draft.config.thinking ? 'default' : 'off'} onChange={event => setDraft({...draft,config:{...draft.config,thinking:event.target.value==='default'}})}><option value="off">Off</option><option value="default">Server default</option></select><p className="ai-help">Off requests a visible answer directly. Server default may spend the output limit on reasoning.</p></>}<label htmlFor="ai-timeout">Request time limit (seconds)</label><Input id="ai-timeout" type="number" min={1} max={300} value={draft.config.requestTimeoutSeconds ?? 90} onChange={e => setDraft({...draft, config:{...draft.config, requestTimeoutSeconds:Number(e.target.value)}})} /><p className="ai-help">Total time for one request, including streaming. The World’s execution limit covers the entire turn.</p><label htmlFor="ai-output">Maximum output tokens</label><Input id="ai-output" type="number" min={1} max={4096} value={draft.config.maxOutputTokens} onChange={e => setDraft({ ...draft, config: { ...draft.config, maxOutputTokens: Number(e.target.value) } })} /><label htmlFor="ai-temperature">Temperature</label><Input id="ai-temperature" type="number" min={0} max={2} step={0.1} value={draft.config.temperature} onChange={e => setDraft({ ...draft, config: { ...draft.config, temperature: Number(e.target.value) } })} /></details>
        {!!draft.expected && <Status>Changing the URL or key requirement needs approval for the new destination or credential.</Status>}
        {writeDenied && <Button disabled={locked} onClick={() => void client.current?.request('ui.request-permissions',{componentId:'backend',runtime:['published-preference-read','published-preference-write','shared-credential-read'],httpOrigins:[],secretRead:[]}).catch(failure=>setError(errorText(failure)))}>Allow shared settings…</Button>}
        {error && <Status error>{error}</Status>}
        <footer><Button disabled={busy || keyBusy} onClick={() => {setDraft(null); setKeyChoice({value: ''});}}>Cancel</Button><Button className="primary" disabled={locked || !!info?.catalogError || !draft.label.trim() || !draft.config.baseUrl.trim() || !draft.config.model.trim()} onClick={() => void mutate(draft.expected ? 'edit-connection' : 'add-connection', { id: saveConnectionId, ...(draft.expected ? { expected: draft.expected } : {localOnly: draft.localOnly}), label: draft.label, template: draft.template, config: draft.config })}>Save provider</Button></footer>
      </div>}
    </Dialog></div>
    <Dialog open={!!removing} title="Delete provider" onClose={() => { if (!busy) setRemoving(null); }}><p>Delete {removing?.label}? Its shared API key remains available until you remove it in Secrets.</p><footer><Button disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button><Button disabled={locked} onClick={() => removing && void mutate('delete-connection', { expected: removing })}>Delete provider</Button></footer></Dialog>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
