import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BridgeError, connectPanel, type Client } from '@rintawa/bridge';
import { Button, Input, NotificationProvider, Status, formatError } from '@rintawa/ui';
import { t, useLocale } from './i18n';
import '@rintawa/ui/style.css';
import './web-settings.css';

type Settings = { port: number; actualPort: number; privateUrl: boolean; autoPortIfBusy: boolean };

function WebSettings() {
  const locale = useLocale();
  const [client, setClient] = useState<Client>();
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

  return <main className="web-settings">
    <h3>Web UI</h3>
    {settings && <div className="web-settings-fields">
      <label htmlFor="web-port">{t('Port')}</label>
      <Input id="web-port" inputMode="numeric" maxLength={5} disabled={busy} value={port}
        aria-describedby="web-port-help" onChange={event => setPort(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') void apply(); }} />
      <small id="web-port-help">{t('Default port: 44719')}</small>
      <label className="web-settings-toggle">
        <input id="web-auto-port" type="checkbox" checked={autoPortIfBusy} disabled={busy}
          onChange={event => setAutoPortIfBusy(event.target.checked)} />
        {t('Choose a port automatically if busy')}
      </label>
      <label className="web-settings-toggle web-private-url">
        <input type="checkbox" checked={privateUrl} disabled={busy}
          aria-describedby="web-private-help" onChange={event => setPrivateUrl(event.target.checked)} />
        {t('Private URL')}
      </label>
      <small id="web-private-help">{t('New browser sessions need a private launch link.')}</small>
      <div className="web-current-address">
        <span>{t('Current address')}</span>
        <output>http://127.0.0.1:{settings.actualPort}/</output>
      </div>
      <footer><Button className="primary" disabled={!changed || !valid || busy} onClick={() => void apply()}>{t('Apply')}</Button></footer>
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
