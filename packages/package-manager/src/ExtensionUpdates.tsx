import { domainRead } from './read';
import { useEffect, useRef, useState } from 'react';
import type { Client } from '@rintawa/bridge';
import type { DomainClient } from '@rintawa/domain';
import { Button, Dialog, Icon, Status } from '@rintawa/ui';
import { extensionChanges, type Kit } from './extension-updates';
import type { Selection } from './scope';
import type { Artifact } from './inventory';
import { t, useLocale } from './i18n';
import { updateError } from './update-error';
import { PackageIcon } from './PackageIcon';

type State = { channel:string; kit:Kit|null; checking:boolean; downloading:string|null; received:number; error?:string };
type Props = {
  client:Client|null; api:DomainClient|null; channel:string; scope:string; title:string; installed:Selection[];
  library:Map<string,Artifact>; disabled:boolean; locked:boolean;
  refresh:()=>Promise<unknown>; review:(artifact:Artifact,selection:Selection)=>void;
};

export function useExtensionUpdates({client,api,channel,scope,title,installed,library,disabled,locked,refresh,review}:Props) {
  const locale = useLocale();
  const [open,setOpen] = useState(false);
  const [only,setOnly] = useState<string|null>(null);
  const [checked,setChecked] = useState<string|null>(null);
  const [state,setState] = useState<State|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const active = useRef(true);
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
  const kit = state?.channel === channel ? state.kit : null;
  const all = extensionChanges(kit,installed,library);
  const {rows,digests,bytes} = only ? extensionChanges(kit,installed.filter(a=>a.instanceId===only),library) : all;
  const size = (value:number) => new Intl.NumberFormat(locale,{ style:'unit',unit:value<1000000?'kilobyte':'megabyte',maximumFractionDigits:1 })
    .format(value<1000000?value/1000:value/1000000);

  async function run(download?:string[],allow=false) {
    if (busy || !api || !client) return;
    setBusy(true);
    setError('');
    try {
      if (allow) await client.request('ui.request-permissions',{
        componentId:'backend',reuseAcrossScopes:false,runtime:['http-request'],httpOrigins:[],secretRead:[],
      });
      // Rejoin an admitted transfer after reopening Packages. Never replay a mutation.
      const poll = () => domainRead<State>(api,'extension-updates');
      let result = await poll();
      const transferring = !!download || !!result.downloading;
      if (!result.checking && !result.downloading) {
        result = download ? await api.request<State>('download-extensions',{ scopeId:scope,digests:download })
          : await api.request<State>('check-extensions');
      }
      while (active.current && (result.checking || result.downloading)) {
        setState(result);
        await new Promise(resolve => setTimeout(resolve,350));
        if (!active.current) return;
        result = await poll();
      }
      if (active.current) {
        setState(result);
        if (transferring) await refresh();
      }
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const current = state?.downloading && state.kit?.packages[state.downloading];
  const button = t('Extension updates');
  const badge = (item?:Selection) => {
    if (!api || (item && !all.rows.some(row=>row.selection.instanceId===item.instanceId))) return null;
    const label = item ? t('Update {name}',{name:item.name}) : button;
    const value = item ? 1 : kit ? all.rows.length : error || state?.error ? '!' : '…';
    return <Button className="extension-update-button" title={label} aria-label={label} disabled={disabled}
      onClick={event=>{
        event.stopPropagation();
        setOnly(item?.instanceId??null);
        setOpen(true);
        if (!busy && (error || state?.error==='network')) setChecked(null);
      }}>
      <Icon name="download" size={item?12:15}/>{value}
    </Button>;
  };
  const toolbar = <>
    {badge()}
    <Dialog open={open} title={button} onClose={()=>setOpen(false)}>
      <div className="kit-updates">
        <div className="kit-source"><strong>{title}</strong><span>rtwKit · {channel} {kit && <code title={kit.commit}>{kit.commit.slice(0,8)}</code>}</span></div>
        {locked && <Status>{t('Stop this World before changing its extensions.')}</Status>}
        {busy && current ? <div role="status">{t('Downloading update…')} {installed.find(item=>item.subject===state?.downloading)?.name}
          <progress value={state?.received} max={current.bytes}/></div>
          : busy && !kit && <Status>{t('Checking for updates…')}</Status>}
        {error || state?.error ? <Status error>{error || updateError(state?.error)}</Status> :
          !busy && kit && !rows.length && <Status>{t('No changes for installed rtwKit extensions.')}</Status>}
        {open && rows.length>0 && <ul>{rows.map(({selection,build,cached}) =>
          <li key={selection.instanceId}>
            <PackageIcon digest={selection.digest} template={false} size={26} client={client} domain={api}/>
            <div><strong>{selection.name}</strong>
              <div className="kit-build"><span>{selection.version}</span>
                <code title={selection.digest}>{selection.digest.slice(7,15)}</code>
                <Icon name="arrow" size={12}/>
                {selection.version!==build.version && <span>{build.version}</span>}
                <code title={build.digest}>{build.digest.slice(7,15)}</code></div>
            </div>
            {cached ? <Button disabled={busy||disabled||locked} onClick={()=>{setOpen(false);review(cached,selection);}}>{t('Review')}</Button>
              : <Button disabled={busy||disabled} aria-label={t('Download {name}',{name:selection.name})} onClick={()=>void run([build.digest])}>
                <Icon name="download" size={14}/>{size(build.bytes)}</Button>}
          </li>)}</ul>}
      </div>
      {(state?.error==='permission' || digests.length>1) && <footer>
        {state?.error==='permission' && <Button onClick={()=>void run(undefined,true)} disabled={busy}>{t('Allow access')}</Button>}
        {digests.length>1 && <Button className="primary" disabled={busy||disabled} onClick={()=>void run(digests)}>
          {t('Download all')} · {size(bytes)}</Button>}
      </footer>}
    </Dialog>
  </>;
  return {toolbar,badge,invalidate:()=>setChecked(null)};
}
