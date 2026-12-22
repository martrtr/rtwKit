import { requestHubAccess, type HubAccess } from './hub-access';
import { updateError } from './update-error';
import { t, useLocale } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type Client } from '@rintawa/bridge';
import { DomainClient, observeResource, type Observation } from '@rintawa/domain';
import {viewContributions,contributionLabel,type ViewContribution} from '@rintawa/ui/contributions';
import { Button, Icon, Notice, NotificationProvider, Status } from '@rintawa/ui';
import { UpdatePanel, type Updates } from './UpdatePanel';
import '@rintawa/ui/style.css';

type Settings = HubAccess & {
  channel:string; autoCleanup:boolean; cleanupAvailable:boolean; updates?:Updates;
};

function App() {
  useLocale();
  const bridge = useRef<Client | null>(null);
  const api = useRef<DomainClient | null>(null);
  const watch = useRef<Observation | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [links,setLinks]=useState<ViewContribution[]>([]);
  const [panel,setPanel] = useState(false);
  const [modal,setModal] = useState(false);
  const pendingAccess = useRef<'network'|'install'|'hub'>('hub');
  useEffect(() => {
    let closed = false, client:Client | undefined;
    void connectPanel().then(c => {
      if (closed) { c.dispose(); return; }
      bridge.current = client = c;
      setModal(c.initialState.presentation === 'application-update');
      if(c.initialState.presentation!=='application-update'){
        void viewContributions(c,'rintawa/ui/system/sections/v1','title').then(result=>{
          if(!closed)setLinks(result.items);
        }).catch(e=>{if(!closed)setError(String(e))});
      }
      api.current = new DomainClient(c,'rintawa/packages/v1');
      c.onPermissionsChanged(() => {
        if (pendingAccess.current==='network') void run('check-application-update');
        else if (pendingAccess.current==='install') void watch.current?.refresh().catch(()=>{});
        else void run('retry-hub-sync');
      });
      watch.current = observeResource({
        client:c, points:['rintawa/packages/update-changed/v1'],
        read:signal => api.current!.request<Settings>('settings',{},signal),
        apply:setSettings, failed:e => setError(String(e)),
      });
    }).catch(e => { if (!closed) setError(String(e)); });
    return () => { closed = true; watch.current?.close(); client?.dispose(); };
  }, []);

  const run = async (method:string, args:Record<string, unknown> = {}) => {
    setBusy(true);
    setError('');
    try {
      await api.current!.request(method,args);
      return true;
    } catch (e) { setError(String(e)); return false; }
    finally { await watch.current?.refresh().catch(()=>{}); setBusy(false); }
  };
  const allowUpdates = async () => {
    pendingAccess.current = settings?.updates?.error === 'permission' ? 'network' : 'install';
    try {
      await bridge.current!.request('ui.request-permissions', {
        componentId:'backend', ...(settings?.updates?.canInstall ? {runtime:['http-request']} :
          {runtime:['http-request','native-action'], builtinAction:'rintawa.application.replace'}),
      });
    } catch (failure) { setError(String(failure)); }
  };
  const updates = settings?.updates;
  const disabled = busy || (!!updates && updates.phase !== 'idle');
  const close = () => {
    if (modal) void bridge.current!.closeView().catch(e => setError(String(e)));
    else setPanel(false);
  };
  const notice = <Notice level="error" message={error}/>;
  if (modal || (panel && updates)) return <>
    {updates ? <UpdatePanel updates={updates} run={run} busy={busy} embedded={!modal} close={close} allow={allowUpdates}/> :
      <Status>{t(settings ? 'Unavailable' : 'Working…')}</Status>}
    {notice}
  </>;
  return <main className="manage-page system-page">
    <h1>{t('System')}</h1>
    <div className="manage-stack">
      {settings?.cleanupAvailable&&<section className="manage-card">
        <h2>Rintawa Orbit</h2>
        <div className="manage-actions">
          <label>{t('Branch')} <select className="rtw-input" disabled={disabled} value={settings.channel}
            onChange={e=>void run('check-application-update',{channel:e.target.value})}>
            <option value="main">main</option><option value="dev">dev</option>
          </select></label>
          {updates&&!updates.release&&<Status error={!!updates.error}>{updates.error?updateError(updates.error):
            t(updates.phase==='checking'?'Checking for updates…':'Up to date')}</Status>}
        </div>
        {updates&&<div className="manage-actions">
          <Button disabled={disabled} onClick={()=>void run('check-application-update')}><Icon name="refresh"/>{t('Check for updates')}</Button>
          {(updates.error==='permission'||!updates.canInstall)&&<Button disabled={busy} onClick={()=>void allowUpdates()}>{t('Allow access')}</Button>}
          {updates.release&&<Button className="primary" onClick={()=>setPanel(true)}>{t('View update')}</Button>}
        </div>}
      </section>}
      {settings&&<div className="orbit-group">
        {settings.cleanupAvailable&&<label className="orbit-row">
          <span>{t('Share Hub statistics via Nostr')}<small>{t('Hub installs and likes are public under one local pseudonym. Turning this off does not erase previous posts.')}</small></span>
          <input className="manage-switch" id="hub-statistics" type="checkbox" checked={settings.hubStatistics} disabled={busy}
            onChange={e=>void run('set-hub-statistics',{enabled:e.target.checked})}/>
        </label>}
        <label className="orbit-row">
          <span>{t('Automatically remove unused outdated builds')}{!settings.cleanupAvailable&&<small>{t('Automatic archive cleanup is managed in General.')}</small>}</span>
          <input className="manage-switch" type="checkbox" id="auto-cleanup" checked={settings.autoCleanup} disabled={busy||!settings.cleanupAvailable}
            onChange={e=>void run('set-auto-cleanup',{enabled:e.target.checked})}/>
        </label>
      </div>}
      {settings?.cleanupAvailable&&settings.hubStatistics&&!!settings.hubMissingAccess?.length&&<Button disabled={busy}
        onClick={()=>{pendingAccess.current='hub';void requestHubAccess(bridge.current!,settings.hubMissingAccess).catch(e=>setError(String(e)))}}>{t('Allow access')}</Button>}
      {links.map(item=><button key={item.id} className="orbit-row" onClick={()=>void bridge.current?.openView(item.view,{presentation:'dialog',state:{presentedAs:'system'}}).catch(e=>setError(String(e)))}>
        <span className="orbit-tile"><Icon name={item.icon??'settings'}/></span>
        <span><b>{contributionLabel(item)}</b>{item.summary&&<small>{contributionLabel(item.summary)}</small>}</span><Icon name="chevronRight"/>
      </button>)}
    </div>
    {notice}
  </main>;
}

createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
