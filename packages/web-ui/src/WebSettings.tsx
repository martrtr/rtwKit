import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BridgeError, connectPanel, type Client } from '@rintawa/bridge';
import {contributionLabel,viewContributions,type ViewContribution} from '@rintawa/ui/contributions';
import type {LocalProfile} from './profile';
import { Button, Icon, Input, NotificationProvider, Status, formatError } from '@rintawa/ui';
import { t, useLocale } from './i18n';
import '@rintawa/ui/style.css';
import './web-settings.css';

type Settings = { port: number; actualPort: number; privateUrl: boolean; autoPortIfBusy: boolean };

function WebSettings() {
  const locale = useLocale();
  const [client, setClient] = useState<Client>();
  const [profile,setProfile]=useState<LocalProfile|null>();
  const [links,setLinks]=useState<ViewContribution[]>([]);
  const [settings, setSettings] = useState<Settings>();
  const [port, setPort] = useState('');
  const [autoPortIfBusy, setAutoPortIfBusy] = useState(false);
  const [privateUrl, setPrivateUrl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  function load(value: Settings) {
    setSettings(value);
    setPort(String(value.port));
    setPrivateUrl(value.privateUrl);
    setAutoPortIfBusy(value.autoPortIfBusy);
  }

  useEffect(() => {
    let mounted = true;
    let panel: Client | undefined;
    void connectPanel().then(async value => {
      if (!mounted) { value.dispose(); return; }
      panel = value;
      if(value.initialState.presentedAs!=='system'){
        const profile=await value.request('ui.profile.snapshot') as LocalProfile|null;
        if(!mounted)return;
        setClient(value);setProfile(profile);
        const {items}=await viewContributions(value,'rintawa/ui/settings/sections/v1','title');
        if(mounted)setLinks(items.filter(item=>item.profileLink));
        return;
      }
      const current = await value.request('ui.web-runtime.settings') as Settings;
      if (mounted) { setClient(value); load(current); }
    }).catch(failure => { if (mounted) setError(failure); });
    return () => { mounted = false; panel?.dispose(); };
  }, []);

  const valid = /^[0-9]{1,5}$/.test(port) && Number(port) <= 65535;
  const changed = settings && (Number(port) !== settings.port || privateUrl !== settings.privateUrl
    || autoPortIfBusy !== settings.autoPortIfBusy);
  const apply = async () => {
    if (!client || !valid || !changed || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const current = await client.request('ui.web-runtime.apply', { port: Number(port), privateUrl, autoPortIfBusy }) as Settings | null;
      if (current) load(current);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  if(client&&profile!==undefined)return <main className="manage-page account-page">
    <h1>{t('Profile')}</h1>
    <div className="manage-stack">
      <section className="manage-card account-card">
        <span className="account-photo">{profile?.avatar?<img src={profile.avatar} alt=""/>:<Icon name="user" size={42}/>}</span>
        <h2>{profile?.name||t('Guest')}</h2>
        <small>{t('Local profile · name and avatar')}</small>
        <Button onClick={()=>void client.request('ui.profile.edit').then(p=>setProfile(p as LocalProfile|null)).catch(setError)}>
          <Icon name="edit"/>{t('Edit profile')}
        </Button>
      </section>
      {links.map(item=><button key={item.id} className="orbit-row" onClick={()=>void client.openView(item.view).catch(setError)}>
        <span className="orbit-tile" data-tone={item.icon}><Icon name={item.icon??'settings'}/></span>
        <span><b>{contributionLabel(item)}</b>{item.summary&&<small>{contributionLabel(item.summary)}</small>}</span><Icon name="chevronRight" size={18}/>
      </button>)}
      <button className="orbit-row" onClick={()=>void client.request('ui.profile.setup').catch(setError)}>
        <span className="orbit-tile" data-tone="world"><Icon name="world"/></span>
        <span><b>{t('Setup wizard')}</b><small>{t('Profile, AI model and first world')}</small></span><Icon name="chevronRight" size={18}/>
      </button>
      {error!==undefined&&<Status error>{formatError(error,locale,t)}</Status>}
    </div>
  </main>;
  return <main className="manage-page web-settings">
    {settings && <div className="manage-stack">
      <div className="manage-card">
        <small>{t('Current address')}</small>
        <output>http://127.0.0.1:{settings.actualPort}/</output>
        <label className="manage-line">
          <span>{t('Port')}</span>
          <Input id="web-port" inputMode="numeric" maxLength={5} disabled={busy} value={port}
            aria-describedby="web-port-help" onChange={event=>setPort(event.target.value)}
            onKeyDown={event=>{if(event.key==='Enter')void apply()}}/>
        </label>
        <small id="web-port-help">{t('Default port: 44719')}</small>
      </div>
      <div className="orbit-group">
        <label className="orbit-row"><span>{t('Choose a port automatically if busy')}</span>
          <input className="manage-switch" id="web-auto-port" type="checkbox" checked={autoPortIfBusy} disabled={busy}
            onChange={event=>setAutoPortIfBusy(event.target.checked)}/></label>
        <label className="orbit-row"><span>{t('Private URL')}<small>{t('New browser sessions need a private launch link.')}</small></span>
          <input className="manage-switch" type="checkbox" checked={privateUrl} disabled={busy} onChange={event=>setPrivateUrl(event.target.checked)}/></label>
      </div>
      <Button className="primary" disabled={!changed||!valid||busy} onClick={()=>void apply()}>{t('Apply')}</Button>
    </div>}
    {!settings && !error && <Status>{t('Connecting…')}</Status>}
    {error !== undefined && <Status error>{
      error instanceof BridgeError && error.code === 'web-port-unavailable'
        ? t('The port is unavailable. Choose another port.')
        : formatError(error, locale, t)
    }</Status>}
  </main>;
}

createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><WebSettings/></NotificationProvider>);
