import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, getLocalePreference, resolveTheme, subscribeLocale, supportedLocales, type Client, type Theme } from '@rintawa/bridge';
import { NotificationProvider, Notice } from '@rintawa/ui';
import { CssSnippets } from './CssSnippets';
import { t, useLocale } from './i18n.ts';
import '@rintawa/ui/style.css';
import './style.css';

const names: Record<string, string> = {
  en: 'English', ru: 'Русский', de: 'Deutsch', fr: 'Français', es: 'Español',
  'pt-BR': 'Português (Brasil)', 'zh-Hans': '简体中文', ja: '日本語',
};

function App() {
  useLocale();
  const [client, setClient] = useState<Client | null>(null);
  const [theme, setTheme] = useState(() => resolveTheme({ mode: 'dark' }));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const preference = useSyncExternalStore(subscribeLocale, () => getLocalePreference(client?.worldId));
  useEffect(() => {
    let disposed = false, bridge: Client | undefined;
    connectPanel(value => { if (!disposed) setTheme(value); }).then(value => {
      if (disposed) value.dispose();
      else { bridge = value; setClient(value); }
    }).catch(error => { if (!disposed) setError(error.message); });
    return () => { disposed = true; bridge?.dispose(); };
  }, []);
  const world = client?.worldId != null;
  async function changeLanguage(locale: string) {
    if (!client) return;
    setSaving(true); setError('');
    try { await client.request('ui.locale.set', { locale: locale || null }); }
    catch (error) { setError(error instanceof Error ? error.message : 'Operation unavailable.'); }
    finally { setSaving(false); }
  }
  async function changeTheme(mode: Theme['mode'], tabLabels: string) {
    if (!client || saving) return;
    setSaving(true); setError('');
    const palette = mode === theme.mode ? theme.palette : undefined;
    try { await client.request('ui.theme.set', { theme: { mode, palette, design: { ...theme.design, 'tab-labels': tabLabels } } }); }
    catch (error) { setError(error instanceof Error ? error.message : 'Operation unavailable.'); }
    finally { setSaving(false); }
  }
  const tabLabels = theme.design['tab-labels'] ?? 'icon';
  return <main className="settings-general appearance">
    <h3>{t('Appearance')}</h3>
    <div className="appearance-controls">
      <div className="appearance-setting">
        <label htmlFor="settings-language">{t('Language')}</label>
        <select id="settings-language" disabled={!client || saving} value={preference ?? ''} onChange={event => void changeLanguage(event.target.value)}>
          <option value="">{world ? t('Use general language') : t('System default')}</option>
          {supportedLocales.map(locale => <option key={locale} lang={locale} value={locale}>{names[locale]}</option>)}
        </select>
      </div>
      {client && !world && <>
        <div className="appearance-setting">
          <label htmlFor="settings-theme">{t('Theme')}</label>
          <select id="settings-theme" value={theme.mode} disabled={saving}
            onChange={event => void changeTheme(event.target.value === 'light' ? 'light' : 'dark', tabLabels)}>
            <option value="dark">{t('AMOLED black')}</option><option value="light">{t('Light')}</option>
          </select>
        </div>
        <fieldset className="tab-style-options" disabled={saving}>
          <legend>{t('Tab styles')}</legend>
          <label><input id="settings-tab-icons" type="checkbox" checked={tabLabels === 'icon'}
            onChange={event => void changeTheme(theme.mode, event.target.checked ? 'icon' : 'title')} />
            {t('Show icons instead of tab names')}
          </label>
        </fieldset>
      </>}
    </div>
    {client && !world && <CssSnippets client={client} />}
    {error && <Notice level="error" message={error} />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App /></NotificationProvider>);
