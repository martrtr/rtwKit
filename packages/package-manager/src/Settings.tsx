import { requestHubAccess, type HubAccess } from './hub-access';
import { updateError } from './update-error';
import { t, useLocale } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type Client } from '@rintawa/bridge';
import { DomainClient, observeResource, type Observation } from '@rintawa/domain';
import { Button, Notice, NotificationProvider, Status } from '@rintawa/ui';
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
  const [panel,setPanel] = useState(false);
  const [modal,setModal] = useState(false);
  const pendingAccess = useRef<'network'|'install'|'hub'>('hub');
  useEffect(() => {
    let closed = false, client:Client | undefined;
    void connectPanel().then(c => {
      if (closed) { c.dispose(); return; }
      bridge.current = client = c;
      setModal(c.initialState.presentation === 'application-update');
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
  return <main style={{padding:20}}>
    <h3>{t('Package Manager')}</h3>
    <label style={{display:'flex',gap:8,alignItems:'center'}}>
      <input type="checkbox" checked={settings?.autoCleanup ?? true} disabled={!settings || busy}
        onChange={e => void run('set-auto-cleanup',{enabled:e.target.checked})}/>
      {t('Automatically remove unused outdated builds')}
    </label>
    {settings && !settings.cleanupAvailable && <Status>{t('Automatic archive cleanup is managed in General.')}</Status>}
    {settings?.cleanupAvailable && <>
      <h3>{t(updates?'Rintawa and extension updates':'Extension updates')}</h3>
      <div style={{display:'flex',gap:12,flexWrap:'wrap',alignItems:'center'}}>
        <label>{t('Branch')} <select className="rtw-input" aria-label={t('Branch')} disabled={disabled} value={settings.channel}
          onChange={e => void run('check-application-update',{channel:e.target.value})}>
          <option value="main">main</option><option value="dev">dev</option>
        </select></label>
        {updates && <><Button disabled={disabled} onClick={()=>void run('check-application-update')}>{t('Check for updates')}</Button>
        {(updates.error === 'permission'||!updates.canInstall) && <Button disabled={busy} onClick={()=>void allowUpdates()}>{t('Allow access')}</Button>}
        {updates.release && <Button className="primary" onClick={()=>setPanel(true)}>{t('View update')}</Button>}</>}
      </div>
      {updates && !updates.release && <Status error={!!updates.error}>{updates.error ? updateError(updates.error) :
        t(updates.phase === 'checking' ? 'Checking for updates…' : 'Up to date')}</Status>}
      <h3>RTW Hub</h3>
      <label style={{display:'flex',gap:8,alignItems:'center'}}>
        <input id="hub-statistics" type="checkbox" checked={settings.hubStatistics} disabled={busy}
          onChange={e => void run('set-hub-statistics',{enabled:e.target.checked})}/>
        {t('Share Hub statistics via Nostr')}
      </label>
      <Status>{t('Hub installs and likes are public under one local pseudonym. Turning this off does not erase previous posts.')}</Status>
      {settings.hubStatistics && !!settings.hubMissingAccess?.length && <Button disabled={busy}
        onClick={()=>{pendingAccess.current='hub';void requestHubAccess(bridge.current!,settings.hubMissingAccess).catch(()=>{});}}>{t('Allow access')}</Button>}
    </>}
    {notice}
  </main>;
}

createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
