import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {connectPanel,type Client,type CredentialPage} from '@rintawa/bridge';
import {Button,Dialog,Icon,Status,InferencePicker,type InferenceChoice} from '@rintawa/ui';
import {useLocale} from '@rintawa/ui/i18n';
import {api,bindKey,custom,keyless,origin,probe,slot,templates,type Catalog,type Config,type Connection,type Provider} from './catalog';
import {errors,t} from './i18n';
import '@rintawa/ui/style.css';
import './style.css';

// Bundle service artwork locally. Opening settings must not contact a vendor.
const logos=import.meta.glob<string>('./logos/*.svg',{eager:true,query:'?inline',import:'default'});

function Mark({provider}:{provider:Provider|'ai'}){
  const icon=provider==='deepl-free'?'deepl':provider;
  const src=logos['./logos/'+icon+'.svg'];
  return <span aria-hidden className="mark orbit-tile" data-provider={provider}>
    {src?<img alt="" src={src}/>:<Icon name="bolt"/>}
  </span>;
}

function Settings(){
  useLocale();
  const [client,setClient]=useState<Client>();
  const [catalog,setCatalog]=useState<Catalog>();
  const [choice,setChoice]=useState<InferenceChoice|null>(null);
  const [editingAi,setEditingAi]=useState(false);
  const [adding,setAdding]=useState(false);
  const [draft,setDraft]=useState<Connection>();
  const [primary,setPrimary]=useState(false);
  const [removing,setRemoving]=useState(false);
  const [key,setKey]=useState('');
  const [suffix,setSuffix]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState('');
  const [probeId,setProbeId]=useState('');
  const [test,setTest]=useState<{id:string;text:string}>();
  const config=draft?.config;
  const original=catalog?.connections.find(row=>row.id===draft?.id);
  const same=original&&original.config.endpoint===config?.endpoint;
  const param=config&&templates[config.provider][2];

  async function run(action:()=>Promise<void>,name='busy'){
    setError('');setBusy(name);setTest(undefined);
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy('');}
  }
  async function read(c:Client){
    const saved=await api(c).request<Catalog>('describe');
    setCatalog(saved);setChoice(saved.modelChoice);
  }
  async function saveModel(){
    if(!client||!catalog)return;
    const result=await api(client).request<{catalog:Catalog}>('set-model',{revision:catalog.revision,choice,primary});
    setCatalog(result.catalog);close();
  }
  useEffect(()=>{
    let disposed=false;
    let connection:Client|undefined;
    void run(async()=>{
      const c=await connectPanel();
      if(disposed){c.dispose();return;}
      connection=c;setClient(c);await read(c);
    });
    return ()=>{disposed=true;connection?.dispose();};
  },[]);
  function close(){
    setDraft(undefined);setAdding(false);setEditingAi(false);setKey('');setError('');setRemoving(false);setSuffix('');
  }
  function editAi(){
    close();setProbeId('');setChoice(catalog?.modelChoice??null);
    setPrimary(catalog?.primary==='ai');setEditingAi(true);
  }
  function edit(row:Connection){
    close();setProbeId('');setDraft(row);setPrimary(!row.id||row.id===catalog?.primary);
    if(row.id&&row.config.keyed&&client)void run(()=>readKey(client,row.id));
  }
  async function readKey(c:Client,id:string){
    const page=await c.credential<CredentialPage>('backend',slot(id),{action:'list',offset:0});
    const selected=page.selectedEntry??page.items.find(item=>item.id===page.selected);
    if(selected)setSuffix('•••• '+(selected.suffix??''));
  }
  function update(change:Partial<Config>){
    if(draft)setDraft({...draft,config:{...draft.config,...change}});
  }
  // The bridge acknowledges opening a review before the user has made a choice.
  // Only re-read after the shell confirms a change. Never replay a write or probe.
  useEffect(()=>client?.onPermissionsChanged(()=>{
    if(!catalog)void run(()=>read(client));
    else if(draft?.id&&same&&config?.keyed&&!key)void run(()=>readKey(client,draft.id));
    else setError('');
  }),[client,catalog,draft,same,key]);
  async function permit(endpoint?:string,keyed=config?.keyed){
    if(!client)return;
    const address=endpoint&&origin(endpoint);
    await client.request('ui.request-permissions',{reuseAcrossScopes:true,components:[{componentId:'backend',
      runtime:['published-preference-read',...(!endpoint?['published-preference-write']:['http-request']),
        ...(keyed||!endpoint?['shared-credential-read']:[])],
      httpOrigins:address?.startsWith('http:')?[address]:[]},...(keyed||!endpoint?[{componentId:'settings',runtime:['credential-manage']}]:[])]});
  }
  async function save(){
    if(!client||!draft||!catalog)return;
    if(!removing&&draft.config.keyed&&key&&!/^[!-~]+$/.test(key.trim()))throw Error('credentials-required');
    const revision=catalog.revision;
    const args=removing?{revision,id:draft.id}:{revision,id:draft.id||null,primary,
      config:{...draft.config,endpoint:origin(draft.config.endpoint),label:draft.config.label.trim(),parameter:draft.config.parameter.trim()}};
    const result=await api(client).request<{catalog:Catalog;id:string}>(removing?'remove':'save',args);
    setCatalog(result.catalog);
    if(!removing&&key&&draft.config.keyed){
      setKey('');
      try{await bindKey(client,result.id,draft.config.label.trim(),key.trim());}
      catch{
        setDraft(result.catalog.connections.find(c=>c.id===result.id));
        setSuffix('');
        throw Error('Connection saved. Key not confirmed.');
      }
    }
    const changed=!removing&&(!same||original?.config.keyed!==draft.config.keyed||draft.id==='local');
    close();
    if(changed)await permit(draft.config.endpoint,draft.config.keyed);
  }
  const needsAccess=['catalog-permission-required','permission-denied','secret-read-permission-required',
    'http-permission-required','Connection saved. Key not confirmed.'].includes(error);
  const status=error&&<Status error>{t(errors[error]??error)}</Status>;
  const locked=!!busy;
  return <main className="manage-page translator">
    <header><div><h1>{t('Translator')}</h1><small>{t('Shared across Worlds')}</small></div>
      <button className="icon-button" title={t('Reload')} aria-label={t('Reload')} disabled={!client||locked}
        onClick={()=>void run(()=>read(client!))}><Icon name="refresh" size={17}/></button>
      <Button className="primary" disabled={locked||!catalog} onClick={()=>{close();setAdding(true);}}><Icon name="plus" size={16}/>{t('Add connection')}</Button>
    </header>
    {!draft&&!editingAi&&status}
    {!draft&&!editingAi&&client&&needsAccess&&!probeId&&!locked&&<Button onClick={()=>void run(()=>permit())}>{t('Allow access')}</Button>}
    <section className="connections orbit-group">{catalog?.connections.map(row=>
      <article className="orbit-row" key={row.id} data-primary={row.id===catalog.primary}>
        <button className="connection" disabled={locked} onClick={()=>edit(row)}>
          <Mark provider={row.config.provider}/>
          <span><strong>{row.config.label}</strong>
            {row.id===catalog.primary&&<em>{t('Default')}</em>}
            <small>{keyless(row.config.provider)?t('No API key')+' · ':''}{row.config.endpoint}</small>
          </span><Icon name="edit" size={16}/>
        </button>
        <Button title="Hello → RU" aria-label={t('Check')+' · '+row.config.label} disabled={locked} onClick={()=>void run(async()=>{
          setProbeId(row.id);
          const text=await probe(client!,row,catalog.revision);
          setTest({id:row.id,text});
        },row.id)}><Icon name={busy===row.id?'refresh':'bolt'} size={15}/>{t('Check')}</Button>
        {test?.id===row.id&&<output><Icon name="check" size={16}/> Hello → {test.text}</output>}
        {needsAccess&&row.id===probeId&&!draft&&<Button disabled={locked} onClick={()=>void run(()=>permit(row.config.endpoint,row.config.keyed))}>{t('Allow access')}</Button>}
      </article>)}
      {catalog&&<article className="orbit-row" data-primary={catalog.primary==='ai'}>
        <button className="connection" disabled={locked} onClick={editAi}>
          <Mark provider="ai"/>
          <span><strong>AI Provider</strong>
            {catalog.primary==='ai'&&<em>{t('Default')}</em>}
            <small>{catalog.modelChoice?.model||t('Use the default AI model')}</small>
          </span><Icon name="edit" size={16}/>
        </button>
      </article>}
    </section>
    {editingAi&&client&&catalog&&<Dialog open title="AI Provider" onClose={()=>{if(!locked)close();}}>
      <div className="editor manage-stack">
        <InferencePicker client={client} value={choice} disabled={locked} onChange={setChoice}/>
        {catalog.primary!=='ai'&&<label className="option"><input type="checkbox" className="manage-switch" checked={primary} disabled={locked}
          onChange={event=>setPrimary(event.target.checked)}/>{t('Set as default')}</label>}
        {status}
        {needsAccess&&<Button disabled={locked} onClick={()=>void run(()=>permit())}>{t('Allow access')}</Button>}
        <footer>
          <Button disabled={locked} onClick={close}>{t('Cancel')}</Button>
          <Button className="primary" disabled={locked||!!choice&&!choice.model?.trim()}
            onClick={()=>void run(saveModel)}>{t('Save')}</Button>
        </footer>
      </div>
    </Dialog>}
    {adding&&<Dialog open title={t('Add connection')} onClose={close}>
      <section className="picker">
        <div>{(Object.keys(templates) as Provider[]).filter(provider=>!keyless(provider)).map(provider=>{
          const [label,endpoint]=templates[provider];
          return <Button key={provider} aria-label={label} onClick={()=>edit({id:'',config:{label,provider,endpoint,keyed:!custom(provider),parameter:''}})}>
            <Mark provider={provider}/><span>{label}</span>
          </Button>;
        })}
        <Button onClick={editAi}><Mark provider="ai"/>AI Provider</Button>
        </div>
      </section>
    </Dialog>}
    {draft&&config&&<Dialog open title={removing?t('Remove from all Worlds?'):templates[config.provider][0]}
      onClose={()=>{if(!locked)close();}}>
      <div className="editor manage-stack" onKeyDown={e=>{
        if(e.key==='Enter'&&e.target instanceof HTMLInputElement&&!e.nativeEvent.isComposing){
          e.currentTarget.querySelector<HTMLButtonElement>('footer .primary')?.click();
        }
      }}>
        {removing?<strong>{config.label}</strong>:<>
          <label>{t('Name')}<input className="rtw-input" value={config.label} maxLength={64} disabled={locked}
            onChange={e=>update({label:e.target.value})}/></label>
          {custom(config.provider)?<label>{t('Server address')}<input className="rtw-input" type="url" value={config.endpoint} disabled={locked}
            onChange={e=>{update({endpoint:e.target.value});setKey('');}}/></label>:<small>{config.endpoint}</small>}
          {param&&<label>{t(param)}<input className="rtw-input" value={config.parameter} maxLength={128} disabled={locked}
            placeholder={t('Optional')}
            onChange={e=>update({parameter:e.target.value})}/></label>}
          {custom(config.provider)&&<label className="option"><input type="checkbox" className="manage-switch" checked={config.keyed} disabled={locked}
            onChange={e=>{update({keyed:e.target.checked});setKey('');}}/>{t('Use API key')}</label>}
          {config.keyed&&<label>{t('API key')}<input className="rtw-input" type="password" autoComplete="new-password" spellCheck={false}
            value={key} placeholder={same?suffix:''} disabled={locked} onChange={e=>setKey(e.target.value)}/></label>}
          {draft.id!==catalog?.primary&&<label className="option"><input type="checkbox" className="manage-switch" checked={primary} disabled={locked}
            onChange={e=>setPrimary(e.target.checked)}/>{t('Set as default')}</label>}
          {needsAccess&&<Button disabled={locked} onClick={()=>void run(()=>permit(error==='catalog-permission-required'?undefined:config.endpoint))}>
            <Icon name="unlock" size={15}/>{t('Allow access')}</Button>}
        </>}
        {status}
        <footer>
          {draft.id&&!removing&&(!keyless(config.provider)||catalog?.connections.some(c=>c.id!==draft.id&&c.config.provider===config.provider))&&<button className="icon-button" type="button" disabled={locked} aria-label={t('Delete')}
            onClick={()=>setRemoving(true)}><Icon name="trash" size={17}/></button>}
          <Button disabled={locked} onClick={()=>removing?setRemoving(false):close()}>{t('Cancel')}</Button>
          <Button onClick={()=>void run(save)} className="primary" disabled={locked||!removing&&(!config.label.trim()||!config.endpoint||
            config.keyed&&!key.trim()&&!(same&&suffix))}>{t(removing?'Delete':'Save')}</Button>
        </footer>
      </div>
    </Dialog>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Settings/>);
