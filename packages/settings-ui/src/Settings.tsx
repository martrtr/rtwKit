import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type Client, type ResolvedTheme } from '@rintawa/bridge';
import { observeResource, type Observation } from '@rintawa/domain';
import { t, useLocale } from './i18n.ts';
import { Button, Icon, Status } from '@rintawa/ui';
import { contributionMatches, contributionLabel, viewFacet, type ViewContribution } from '@rintawa/ui/contributions';
import '@rintawa/ui/style.css';
import './style.css';
function Section({ client, item }: { client: Client; item: ViewContribution | null }) {
  const element = useRef<HTMLDivElement>(null); const [error, setError] = useState(''); const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!item || !element.current) return;
    let disposed = false, mount: { close: () => Promise<void> } | undefined; setError('');
    const {section,sectionName,sectionView,scopeTitle,...state}=client.initialState;
    client.mountView(item.view, element.current, {...(section===item.id?state:{}),...(scopeTitle?{scopeTitle}:{}),presentedAs:'settings',offerId:item.localId!}, () => { if (!disposed) setError('Section unavailable.'); }).then(value => { if (disposed) void value.close().catch(() => {}); else mount = value; }).catch(error => { if (!disposed) setError(error instanceof Error ? error.message : 'Section unavailable.'); });
    return () => { disposed = true; void mount?.close().catch(() => {}); };
  }, [client, item?.id, item?.view.activation, attempt]);
  return <section className="settings-content"><div className="settings-section-slot" hidden={!!error || !item} ref={element} />{error && <div className="settings-section-recovery"><Status error>{error}</Status>{item && <Button onClick={()=>setAttempt(v=>v+1)}>{t('Reconnect section')}</Button>}</div>}{!item && <Status>{t('No active settings sections.')}</Status>}</section>;
}
import type {Material} from '@rintawa/ui/material';
import {Presets} from './Presets';
function glyph(section:ViewContribution){return section.icon??'settings'}

function App() {
  useLocale();
  const [client, setClient] = useState<Client | null>(null), [items, setItems] = useState<ViewContribution[]>([]), [selected, setSelected] = useState(''), [error, setError] = useState('');
  const [theme,updateTheme]=useState<ResolvedTheme>();
  const [colors,setColors]=useState<{material:Material;systemPalette?:string[];selected:string}>();
  useEffect(()=>{
    if(!client||!theme)return;
    let live=true;
    void client.request('ui.theme.list').then(data=>{
      if(live)setColors(data as typeof colors);
    }).catch(()=>{});
    return ()=>{live=false};
  },[client,theme]);
  const [saving,setSaving]=useState(false);
  const watch=useRef<Observation|null>(null);
  useEffect(() => {
    let disposed=false,active:Client|undefined;
    connectPanel(updateTheme).then(value=>{
      if(disposed){value.dispose();return;}active=value;setSelected(value.initialState.section??'');setClient(value);
      let target=value.initialState.sectionName, targetView=value.initialState.sectionView;
      const plan = viewFacet(value.worldId, 'rintawa/ui/settings/sections/v1', 'title');
      watch.current=observeResource({client:value,read: async () => plan(await value.views()),
        apply:next=>{
          if(target||targetView){
            const found=next.items.filter(item=>targetView?item.view.id===targetView:item.localId===target);
            if(found.length===1){setSelected(found[0].id);target='';targetView=''}
          }
          setItems(next.items);setError(next.rejected?'Some settings contributions are invalid or ambiguous.':'');},
        failed:error=>setError(error instanceof Error?error.message:'Settings unavailable.')});
    }).catch(error=>{if(!disposed)setError(error.message);});
    return ()=>{disposed=true;watch.current?.close();active?.dispose();};
  }, []);
  const [filter,search]=useState('');
  const visible=filter.trim()?items.filter(contributionMatches(filter)):items;
  const item=items.find(item=>item.id===selected)??null;
  useEffect(()=>{
    if(!filter||item)return;
    const clear=(event:Event)=>{search('');event.preventDefault()};
    window.addEventListener('rtw-back',clear);
    return ()=>window.removeEventListener('rtw-back',clear);
  },[filter,item]);
  const appearance=items.find(section=>section.view.provides.some(p=>p.id==='rintawa.ui.appearance'&&p.version===1&&p.selected));
  const highlights=items.filter(row=>row.featured&&row!==appearance);
  const quick=items.filter(row=>row!==appearance&&!row.featured);
  const label=(section:ViewContribution)=>contributionLabel(section)+(items.some(other=>other.id!==section.id&&contributionLabel(other)===contributionLabel(section))?' · '+section.view.restoreKey.instanceId.slice(-8):'');
  const group=(sections:ViewContribution[])=>sections.length>0&&<div className="orbit-group">
    {sections.map(row=><button key={row.id} className="orbit-row" onClick={()=>setSelected(row.id)}>
      <span className="orbit-tile" data-tone={row.icon}><Icon name={glyph(row)}/></span>
      <span><b>{label(row)}</b>{row.summary&&<small>{contributionLabel(row.summary)}</small>}</span>
      <Icon name="chevronRight" size={18}/>
    </button>)}
  </div>;
  return <main className="settings-layout" data-open={!!item}>
    <aside className="settings-navigation" aria-label={t('Settings sections')}>
      <h2>{t('Manage')}</h2>
      <label className="setting-search"><Icon name="search"/><input type="search" placeholder={t('Find a setting')} aria-label={t('Find a setting')} value={filter} onChange={e=>search(e.currentTarget.value)}
        onKeyDown={e=>{
          if(e.key==='Enter'&&!e.nativeEvent.isComposing&&filter.trim()&&visible.length===1)setSelected(visible[0].id);
        }}/></label>
      <div className="settings-list">
      {!filter.trim()&&<button aria-current={!item?'page':undefined} onClick={()=>setSelected('')}><Icon name="grid"/>{t('Overview')}</button>}
      {visible.length===0&&filter&&<Status>{t('No results')}</Status>}
      {visible.map(section=><button key={section.id} aria-current={item?.id===section.id?'page':undefined} onClick={()=>setSelected(section.id)}>
        <Icon name={glyph(section)}/>{label(section)}
      </button>)}
      {error&&<div><Status error>{error}</Status><Button onClick={()=>void watch.current?.refresh().catch(()=>{})}>{t('Retry reads')}</Button></div>}
      </div>
    </aside>
    {client&&item?<div className="active-section">
      <button data-rtw-back="" className="manage-back" onClick={()=>setSelected('')}><Icon name="arrowLeft"/>{t('Manage')}</button>
      <Section client={client} item={item}/>
    </div>:<section className="overview">
      <h1>{t('Overview')}</h1>
      {!!highlights.length&&<div className="quick">
        {highlights.map(row=><button key={row.id} onClick={()=>setSelected(row.id)}>
          <Icon name={glyph(row)} size={56}/>
          <span><b>{label(row)}</b>{row.summary&&<small>{contributionLabel(row.summary)}</small>}</span>
          <Icon name="chevronRight"/>
        </button>)}
      </div>}
      {!!quick.length&&<><h3>{t('Quick access')}</h3>{group(quick.slice(0,3))}</>}
      {client&&appearance&&<>
        <div className="appearance-line"><h3>{label(appearance)}</h3>
          <Button onClick={()=>setSelected(appearance.id)}><Icon name="arrow" size={18}/>{t('All themes')}</Button>
        </div>
        {theme&&appearance.presets&&<Presets presets={appearance.presets} mode={theme.mode} systemPalette={colors?.systemPalette} material={colors?.material} disabled={saving||!!colors?.selected}
          apply={async(index,preset)=>{
            setSaving(true);
            try{await client.request('ui.theme.preset',{section:appearance.id,activation:appearance.view.activation,index,preview:preset?JSON.stringify(preset):'system'});}
            catch(failure){setError(failure instanceof Error?failure.message:t('Settings unavailable.'))}
            finally{setSaving(false)}
          }}/>}
      </>}
      {group(quick.slice(3))}
      {!items.length&&client&&<Status>{t('No active settings sections.')}</Status>}
    </section>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
