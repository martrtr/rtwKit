import { domainRead } from './read';
import { useEffect, useRef, useState } from 'react';
import type { Client } from '@rintawa/bridge';
import type { DomainClient } from '@rintawa/domain';
import { Button, Dialog, Icon, Status } from '@rintawa/ui';
import { extensionChanges, recommendedExtensions, type Kit } from './extension-updates';
import type { Selection } from './scope';
import type { Artifact } from './inventory';
import { t, useLocale } from './i18n';
import { updateError } from './update-error';
import { requestHubAccess } from './hub-access';
import { PackageIcon } from '@rintawa/ui/package-icon';

type State = { channel:string; kit:Kit|null; checking:boolean; downloading:string|null; received:number; error?:string };
type Props = {
  client:Client|null; api:DomainClient|null; channel:string; scope:string; title:string; installed:Selection[];
  library:Map<string,Artifact>; disabled:boolean; locked:boolean;
  refresh:()=>Promise<unknown>; review:(choices:{artifact:Artifact;replacing:Selection}[],target:string)=>Promise<void>;
  add:(artifacts:Artifact[])=>Promise<void>;
};

export function useExtensionUpdates({client,api,channel,scope,title,installed,library,disabled,locked,refresh,review,add}:Props) {
  const locale = useLocale();
  const [open,setOpen] = useState(false);
  const [only,setOnly] = useState<string|null>(null);
  const [recommended,setRecommended] = useState(false);
  const [checked,setChecked] = useState<string|null>(null);
  const [state,setState] = useState<State|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const active = useRef(true);
  const dialog = useRef(0);
  const close=()=>{dialog.current++;setOpen(false);};
  useEffect(close,[channel,scope]);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  },[]);
  useEffect(() => {
    if (api && !disabled && !busy && checked !== channel) {
      setChecked(channel);
      void run();
    }
  },[api,disabled,busy,channel,checked]);
  useEffect(()=>{
    if (state?.error==='permission') return client?.onPermissionsChanged(()=>setChecked(null));
  },[client,state?.error]);
  const kit = state?.channel === channel ? state.kit : null;
  const all = extensionChanges(kit,installed,library);
  const additions = recommendedExtensions(kit,scope,installed,library);
  const missing = additions.filter(row=>!row.cached);
  const total = missing.reduce((sum,row)=>sum+row.build.bytes,0);
  const {rows,digests,bytes} = only ? extensionChanges(kit,installed.filter(a=>a.instanceId===only),library) : all;
  const size = (value:number) => new Intl.NumberFormat(locale,{ style:'unit',unit:value<1000000?'kilobyte':'megabyte',maximumFractionDigits:1 })
    .format(value<1000000?value/1000:value/1000000);

  const confirm=async(changes:typeof rows)=>{
    close();
    await review(changes.map(({selection,build,cached})=>({replacing:selection,artifact:cached??{
      digest:build.digest,content:'rintawa.extension@1',name:selection.name,subject:selection.subject,version:build.version,
    }})),scope);
  };

  async function run(action?:'allow'|'recommended'|{download:string[];changes:typeof rows}) {
    if (busy || !api || !client) return;
    setBusy(true);
    setError('');
    try {
      if (action==='allow') {
        await requestHubAccess(client,['http-request']);
        return;
      }
      // Rejoin an admitted transfer after reopening Packages. Never replay a mutation.
      const intent=dialog.current;
      const adding=action==='recommended';
      const download=adding?missing.map(row=>row.build.digest):action?.download;
      const poll = () => domainRead<State>(api,'extension-updates');
      let result = await poll();
      const transferring = !!result.downloading;
      const started = !result.checking && !result.downloading;
      if (started) {
        if(!action) result=await api.request<State>('check-extensions');
        else if(download?.length) result=adding
          ?await api.request<State>('download-recommended',{digests:download})
          :await api.request<State>('download-extensions',{scopeId:scope,digests:download});
      }
      while (active.current && (result.checking || result.downloading)) {
        setState(result);
        await new Promise(resolve => setTimeout(resolve,350));
        if (!active.current) return;
        result = await poll();
      }
      if (active.current) {
        setState(result);
        if (transferring || (started && download?.length)) await refresh();
        if (!action || !active.current || locked || !started || result.error || intent!==dialog.current) return;
        if (!kit || result.channel!==channel || result.kit?.commit!==kit.commit) throw Error(t('Mismatched build'));
        if(adding){
          const latest=result.kit.packages;
          if(additions.some(({subject,build})=>!latest[subject]?.recommended || latest[subject].digest!==build.digest))
            throw Error(t('Mismatched build'));
          close();
          await add(additions.map(({subject,build,cached})=>cached??{
            digest:build.digest,content:'rintawa.extension@1',name:subject,subject,version:build.version,
          }));
        }else await confirm(action.changes);
      }
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const current = state?.downloading && state.kit?.packages[state.downloading];
  const button = t('Extension updates');
  const recommendedTitle=t('Recommended extensions');
  const badge = (item?:Selection) => {
    if (!api || state?.checking || !all.rows.length) return null;
    if (item && !all.rows.some(row=>row.selection.instanceId===item.instanceId)) return null;
    const label = item ? t('Update {name}',{name:item.name}) : button;
    const value = item ? 1 : all.rows.length;
    return <Button className="extension-update-button" title={label} aria-label={label} disabled={disabled}
      onClick={event=>{
        event.stopPropagation();
        setOnly(item?.instanceId??null);
        setRecommended(false);
        setOpen(true);
        if (!busy && (error || state?.error==='network')) setChecked(null);
      }}>
      <Icon name="download" size={item?12:15}/>{value}
    </Button>;
  };
  const toolbar = <>
    {badge()}
    {!all.rows.length && !!additions.length &&
      <button className="icon-button soft" title={recommendedTitle} aria-label={recommendedTitle} disabled={disabled}
        onClick={()=>{setRecommended(true);setOnly(null);setOpen(true);}}><Icon name="package"/></button>}
    {!busy && !kit && state?.error==='permission' &&
      <Button disabled={disabled} onClick={()=>void run('allow')}><Icon name="unlock"/>{t('Allow access')}</Button>}
    {open && <Dialog open title={recommended?recommendedTitle:button} onClose={close}>
      <div className={recommended?'dependency-review':'kit-updates'}>
        {!recommended && <div className="kit-source"><strong>{title}</strong><span>rtwKit · {channel} {kit && <code title={kit.commit}>{kit.commit.slice(0,8)}</code>}</span></div>}
        {locked && <Status>{t('Stop this World before changing its extensions.')}</Status>}
        {busy && current ? <div role="status">{t('Downloading update…')} {installed.find(item=>item.subject===state?.downloading)?.name??state?.downloading}
          <progress value={state?.received} max={current.bytes}/></div>
          : busy && !kit && <Status>{t('Checking for updates…')}</Status>}
        {error || state?.error ? <Status error>{error || updateError(state?.error)}</Status> :
          !busy && kit && !(recommended?additions:rows).length && <Status>{t('No changes for installed rtwKit extensions.')}</Status>}
        {recommended && !!additions.length && <>
          <p title={kit?.commit}>{t('Add missing extensions from rtwKit ({channel}) to General. Your Worlds will stay as they are.',{channel})}</p>
          <div className="orbit-group">{additions.map(({subject,build,cached})=>
            <div className="orbit-row" key={subject}>
              {cached?<PackageIcon digest={build.digest} size={46} client={client} domain={api}/>:<span className="orbit-tile"><Icon name="download"/></span>}
              <span><b>{cached?.name??subject}</b><small title={build.digest}>{build.version} · {cached?t('In library'):size(build.bytes)}</small></span>
            </div>
          )}</div>
        </>}
        {!recommended && rows.length>0 && <ul>{rows.map(({selection,build,cached},index) =>
          <li key={selection.instanceId}>
            <PackageIcon digest={selection.digest} size={26} client={client} domain={api}/>
            <div><strong>{selection.name}</strong>
              <div className="kit-build"><span>{selection.version}</span>
                <code title={selection.digest}>{selection.digest.slice(7,15)}</code>
                <Icon name="arrow" size={12}/>
                {selection.version!==build.version && <span>{build.version}</span>}
                <code title={build.digest}>{build.digest.slice(7,15)}</code></div>
            </div>
            {cached ? <Button disabled={busy||disabled||locked} onClick={()=>void confirm([rows[index]])}>{t('Switch version')}</Button>
              : <Button disabled={busy||disabled} aria-label={t('Download {name}',{name:selection.name})} onClick={()=>void run({download:[build.digest],changes:[rows[index]]})}>
                <Icon name="download" size={14}/>{size(build.bytes)}</Button>}
          </li>)}</ul>}
        {!recommended && !only && !!additions.length && <button className="orbit-row" disabled={busy||disabled} onClick={()=>setRecommended(true)}>
          <Icon name="package"/><span>{recommendedTitle}</span><Icon name="chevronRight"/>
        </button>}
      </div>
      {(state?.error==='permission' || recommended || rows.length>1) && <footer>
        {recommended && <Button onClick={close}>{t(busy?'Close':'Cancel')}</Button>}
        {state?.error==='permission' && <Button onClick={()=>void run('allow')} disabled={busy}>{t('Allow access')}</Button>}
        {recommended && state?.error!=='permission' && (state?.error || error
          ? <Button className="primary" disabled={busy||disabled} onClick={()=>void run()}>{t('Retry')}</Button>
          : !!additions.length && <Button className="primary" disabled={busy||disabled||locked}
            onClick={()=>void run('recommended')}>{total?t('Download and review')+' · '+size(total):t('Review installation')}</Button>)}
        {!recommended && rows.length>1 && <Button className="primary" disabled={busy||disabled||locked}
          onClick={()=>void (digests.length?run({download:digests,changes:rows}):confirm(rows))}>
          {t('Review all updates')}{bytes>0 && ' · '+size(bytes)}</Button>}
      </footer>}
    </Dialog>}
  </>;
  return {toolbar,badge,invalidate:()=>setChecked(null)};
}
