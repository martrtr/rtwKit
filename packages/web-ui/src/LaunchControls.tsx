import { useEffect, useState } from 'react';
import type { RootBridge } from '@rintawa/bridge';
import { Button, Dialog, Icon, Status } from '@rintawa/ui';
import { t, useLocale } from './i18n';

type Settings = { selected: string; approved: [string, string][]; stale: string[] };

function isSettings(value: unknown): value is Settings {
  return !!value && typeof value === 'object'
    && 'selected' in value && typeof value.selected === 'string'
    && 'approved' in value && Array.isArray(value.approved)
    && value.approved.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(item => typeof item === 'string'))
    && 'stale' in value && Array.isArray(value.stale) && value.stale.every(id => typeof id === 'string');
}

export function LaunchControls({ bridge }: { bridge: RootBridge }) {
  useLocale();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [entry, setEntry] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [unmanaged, setUnmanaged] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => bridge.client.onPermissionsChanged(() => refresh(n => n + 1)), [bridge]);
  useEffect(() => {
    let current = true;
    setSettings(null);
    setFailed(false);
    setUnmanaged(false);
    void bridge.client.request('ui.launcher.settings').then(value => {
      if (!current) return;
      if (value === null) { setUnmanaged(true); return; }
      if (!isSettings(value)) { setFailed(true); return; }
      setSettings(value);
      setEntry(value.selected);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [bridge, open, revision]);
  if (unmanaged || (!open && !settings && !failed)) return null;

  const apply = async (action: 'save' | 'restart' | 'stop') => {
    setBusy(true);
    setFailed(false);
    try {
      if (action === 'stop') await bridge.client.request('ui.launcher.stop');
      else {
        await bridge.client.request('ui.launcher.select', { entry, restart: action === 'restart' });
      }
      setOpen(false);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };

  const title = t('Launch and exit');
  return <>
    <button className="rail-button utility" title={title} aria-label={title}
      onClick={() => setOpen(true)}>
      <Icon name="power" />
    </button>
    <Dialog open={open} title={title} onClose={() => setOpen(false)}>
      <section className="launch-controls">
        {settings && <label>{t('On next launch')}
          <select value={entry} disabled={busy} onChange={event => setEntry(event.target.value)}>
            <option value="terminal">{t('Terminal')}</option>
            <option value="headless">{t('No window')}</option>
            {settings.approved.map(([id, name]) =>
              <option key={id} value={id}>{name} · {id}</option>)}
          </select>
        </label>}
        {settings?.stale.map(id => <Status key={id} error>{t('Unavailable or awaiting approval')} · {id}</Status>)}
        <p>{t('Restarting or quitting stops all running worlds.')}</p>
        {failed && <Status error>{t('Could not confirm the launcher change.')}</Status>}
        <footer>
          <Button disabled={busy} onClick={() => void apply('stop')}>{t('Quit Rintawa')}</Button>
          <Button disabled={busy || !settings || entry === settings.selected} onClick={() => void apply('save')}>{t('Save')}</Button>
          <Button className="primary" disabled={busy || !settings} onClick={() => void apply('restart')}>{t('Apply and restart')}</Button>
        </footer>
      </section>
    </Dialog>
  </>;
}
