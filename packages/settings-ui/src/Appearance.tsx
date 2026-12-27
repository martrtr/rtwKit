import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, getLocalePreference, resolveTheme, subscribeLocale, supportedLocales, type Client, type Theme } from '@rintawa/bridge';
import { NotificationProvider, Notice, Icon } from '@rintawa/ui';
import { CssSnippets } from './CssSnippets';
import { t, useLocale } from './i18n.ts';
import '@rintawa/ui/style.css';
import './style.css';

const names: Record<string, string> = {
  en: 'English', ru: 'Русский', de: 'Deutsch', fr: 'Français', es: 'Español',
  'pt-BR': 'Português (Brasil)', 'zh-Hans': '简体中文', ja: '日本語',
};

import {Presets} from './Presets';
import {styles,orbit,materialPalette,type Material} from '@rintawa/ui/material';
import {viewContributions,type Preset} from '@rintawa/ui/contributions';

function App() {
  useLocale();
  const [client, setClient] = useState<Client | null>(null);
  const [theme, setTheme] = useState(() => resolveTheme({ mode: 'dark' }));
  const [error, setError] = useState('');
  const [renderers,setRenderers]=useState<{items:{id:string;label:string}[];selected:string;systemPalette?:string[];material:Material}>({items:[],selected:'',material:orbit});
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
  const [presets,updatePresets]=useState<Preset[]>([]);
  useEffect(()=>{
    if(!client||client.worldId!==null)return;
    const controller=new AbortController();
    void viewContributions(client,'rintawa/ui/settings/sections/v1','title',controller.signal).then(({items})=>{
      const row=items.find(item=>item.view.provides.some(p=>p.id==='rintawa.ui.appearance'&&p.selected&&p.version===1));
      updatePresets(row?.presets??[]);
    }).catch(()=>{});
    return ()=>controller.abort();
  },[client]);
  const world = client?.worldId != null;
  useEffect(()=>{
    if(!client||client.worldId!==null||saving)return;
    let active=true;
    const load=()=>void client.request('ui.theme.list').then(list=>{
      if(active)setRenderers(list as typeof renderers);
    }).catch(e=>{if(active)setError(String(e))});
    load();
    const timer=setInterval(load,5000);
    return ()=>{active=false;clearInterval(timer)};
  },[client,saving]);
  async function changeLanguage(locale: string) {
    if (!client) return;
    setSaving(true); setError('');
    try { await client.request('ui.locale.set', { locale: locale || null }); }
    catch (error) { setError(error instanceof Error ? error.message : 'Operation unavailable.'); }
    finally { setSaving(false); }
  }
  async function changeTheme(mode: Theme['mode'],preset?:Preset|null,style=renderers.material.style) {
    if (!client || saving) return;
    setSaving(true); setError('');
    const material={seed:preset===null?orbit.seed:preset?.accent??renderers.material.seed,style,
      system:preset===undefined?!!renderers.material.system:preset===null};
    try { await client.request('ui.theme.set',{theme:{mode,design:theme.design},material}); setRenderers(prev=>({...prev,material})); }
    catch (error) { setError(error instanceof Error ? error.message : 'Operation unavailable.'); }
    finally { setSaving(false); }
  }
  const language = preference ? names[preference] : world ? t('Use general language') : t('System default');
  const renderer = renderers.items.find(item=>item.id===renderers.selected)?.label ?? 'Orbit';
  return <main className="manage-page appearance">
    <h1>{t('Appearance')}</h1>
    {!world && presets.length>0 && <Presets presets={presets} mode={theme.mode} systemPalette={renderers.systemPalette} material={renderers.material} disabled={saving||!!renderers.selected}
      apply={(_,preset)=>void changeTheme(theme.mode,preset)}/>}
    {!world && !renderers.selected && <section className="material-styles"><h2>{t('Color style')}</h2>
      <div>{styles.map(style=>{
        const preview=materialPalette(theme.mode,{...renderers.material,style},renderers.systemPalette);
        return <button key={style} disabled={saving} aria-pressed={style===renderers.material.style}
          onClick={()=>void changeTheme(theme.mode,undefined,style)}>
          <span style={{background:preview.tint}}><i style={{background:preview.accent}}/><i style={{background:preview.selected}}/></span>
          {style}
        </button>;
      })}</div>
    </section>}
    <div className="orbit-group">
      {client && !world && <label className="orbit-row orbit-choice">
        <span className="orbit-tile" data-tone="palette"><Icon name="moon"/></span>
        <span><b>{t('Theme')}</b><small>{theme.mode==='light'?t('Orbit · Light'):t('Orbit · Dark')}</small></span>
        <select id="settings-theme" aria-label={t('Theme')} value={theme.mode} disabled={saving||!!renderers.selected}
          onChange={event=>void changeTheme(event.target.value==='light'?'light':'dark')}>
          <option value="dark">{t('Orbit · Dark')}</option><option value="light">{t('Orbit · Light')}</option>
        </select>
        <Icon name="chevron"/>
      </label>}
      <label className="orbit-row orbit-choice">
        <span className="orbit-tile" data-tone="world"><Icon name="globe"/></span>
        <span><b>{t('Language')}</b><small>{language}</small></span>
        <select id="settings-language" aria-label={t('Language')} disabled={!client||saving} value={preference??''} onChange={event=>void changeLanguage(event.target.value)}>
          <option value="">{world?t('Use general language'):t('System default')}</option>
          {supportedLocales.map(locale=><option key={locale} lang={locale} value={locale}>{names[locale]}</option>)}
        </select>
        <Icon name="chevron"/>
      </label>
      {client && !world && <label className="orbit-row orbit-choice">
        <span className="orbit-tile"><Icon name="palette"/></span>
        <span><b>{t('Interface')}</b><small>{renderer}</small></span>
        <select id="renderer" aria-label={t('Interface')} value={renderers.selected} disabled={saving} onChange={async e=>{
          const id=e.target.value;setSaving(true);setError('');
          try{await client.request('ui.theme.select',{id});setRenderers({...renderers,selected:id})}
          catch(failure){setError(String(failure))}finally{setSaving(false)}
        }}><option value="">Orbit</option>{renderers.items.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select>
        <Icon name="chevron"/>
      </label>}
    </div>
    {client && !world && <CssSnippets client={client} />}
    {error && <Notice level="error" message={error} />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App /></NotificationProvider>);
