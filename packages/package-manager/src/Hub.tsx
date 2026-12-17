import {useEffect,useMemo,useState} from 'react';
import type {AssetRef,Client} from '@rintawa/bridge';
import {observeResource,type DomainClient} from '@rintawa/domain';
import {AssetImage,Button,Dialog,Icon,Status} from '@rintawa/ui';
import {matches,type Entry,type Listing} from './hub';
import type {useHub} from './useHub';
import {domainRead} from './read';
import {updateError} from './update-error';
import {t,useLocale} from './i18n';
import './hub.css';

type Connection={client:Client;api:DomainClient};
type Props=Connection & {
  hub:ReturnType<typeof useHub>;scope:string;locked:boolean;disabled:boolean;
  review:(item:Entry)=>void;library:(item:Entry)=>void;
};
type Metrics={enabled:boolean;failed:boolean;rows:Record<string,{
  downloads:number|null;likes:number|null;owned:boolean;liked:boolean;
}>};
const pageSize=12;
function kind(type:string){
  switch(type){
    case 'rintawa.extension@1':return t('Extensions');
    case 'rintawa.world-template@1':return t('World templates');
    case 'rintawa.ui.theme@1':return t('Themes');
    default:return type;
  }
}
function Preview({client,api,row,position=0,large=false}:Connection & {row:Listing;position?:number;large?:boolean}){
  const [image,setImage]=useState<AssetRef|null>();
  const digest=row.previews[position]?.digest;
  useEffect(()=>{
    if(!digest)return;
    const watch=observeResource({client,interval:550,
      read:signal=>domainRead<AssetRef|null|{pending:true}>(api,'hub-preview',{id:row.id,digest},signal),
      apply:value=>{if(!value || !('pending' in value)){setImage(value);watch.close();}},
      failed:()=>{setImage(null);watch.close();}});
    return ()=>watch.close();
  },[client,api,row.id,digest]);
  const fallback=<Icon name={row.subject?'grid':'diamond'} size={32}/>;
  return <div className="hub-picture" aria-busy={!!digest && image===undefined}>
    <AssetImage client={client} reference={image} alt={row.card.name} fallback={fallback} viewable={large} fit={large?'contain':'cover'}/>
  </div>;
}

export function Hub({client,api,hub,scope,locked,disabled,review,library}:Props){
  const locale=useLocale();
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('');
  const [compact,setCompact]=useState(false);
  const [page,setPage]=useState(0);
  const [detail,setDetail]=useState<string|null>(null);
  const [position,setPosition]=useState(0);
  const [metrics,setMetrics]=useState<Metrics>();
  const [liking,setLiking]=useState(false);
  const [failure,setFailure]=useState('');
  const {state,count,error,run}=hub;
  const busy=disabled || hub.busy;
  const items=hub.items.filter(item=>item.compatible).sort((a,b)=>Number(b.update)-Number(a.update)||a.row.card.name.localeCompare(b.row.card.name,locale));
  const types=Array.from(new Set(items.map(item=>item.row.content))).sort();
  const filtered=items.filter(item=>(!filter || (filter==='updates'?item.update:item.row.content===filter)) && matches(item,query));
  const offset=Math.min(page,Math.max(0,Math.ceil(filtered.length/pageSize)-1))*pageSize;
  const visible=filtered.slice(offset,offset+pageSize);
  const selected=items.find(item=>item.row.id===detail);
  const ids=visible.map(item=>item.row.id).join(',');
  const keys=useMemo(()=>Array.from(new Set([...(ids?ids.split(','):[]),...(detail?[detail]:[])])),[ids,detail]);
  useEffect(()=>{
    if(!keys.length)return;
    const watch=observeResource({client,interval:4000,points:['rintawa/packages/update-changed/v1'],
      read:signal=>domainRead<Metrics>(api,'hub-metrics',{ids:keys},signal),
      apply:setMetrics,failed:()=>setMetrics(undefined)});
    return ()=>watch.close();
  },[api,client,keys,state?.sequence,state?.outcome?.digest]);
  const like=async(id:string,enabled:boolean)=>{
    setLiking(true);setFailure('');
    try{
      await api.request('set-hub-like',{id,enabled});
      setMetrics(await domainRead<Metrics>(api,'hub-metrics',{ids:keys}));
    }catch{setFailure('Could not sync with Nostr. Check network and component permissions.');}
    finally{setLiking(false);}
  };
  function stats({row}:Entry){
    const score=metrics?.rows[row.id];
    return <div className="hub-stats">
      <span title={t('GitHub download requests')}><Icon name="download" size={14}/>{score?.downloads?.toLocaleString(locale)??'—'}</span>
      {metrics?.enabled && <button type="button" aria-label={t('Like {item}',{item:row.card.name})} aria-pressed={!!score?.liked}
        disabled={liking || (!score?.owned && !score?.liked)} onClick={()=>void like(row.id,!score?.liked)}>
        <Icon name="heart" size={15}/>{score?.likes?.toLocaleString(locale)??'—'}
      </button>}
    </div>;
  }
  function action(item:Entry){
    const {row,cached,installed,active,update}=item;

    if(!cached){
      const transfer=state?.transfer;
      const pending=busy && transfer?.id===row.id;
      return <Button className="primary" disabled={busy} aria-label={t('Download {name}',{name:row.card.name})}
        onClick={()=>void run(row)}><Icon name="download" size={15}/>
        {pending?Math.floor(100*transfer.received/row.file.bytes)+'%':t(update?'Update Now':'Download')}</Button>;
    }
    if((row.subject && !active) || row.content==='rintawa.world-template@1'){
      return <Button className="primary" disabled={busy || (!!row.subject && locked)}
        onClick={()=>{setDetail(null);review(item);}}>
        {t(!row.subject?'Create World…':installed?'Switch version':'Install')}</Button>;
    }
    return <Button onClick={()=>library(item)}><Icon name="check" size={15}/>{t(active?'Installed':'Local library')}</Button>;
  }
  const privacy=metrics?.enabled!==false && <small className="hub-privacy">{t('Hub downloads and likes are public under one pseudonym. Disable sharing in Package Manager settings before downloading to keep them private.')}</small>;
  const problem=(failure || error || metrics?.failed) && <Status error>{failure?t(failure):error?updateError(error):t('Could not sync with Nostr. Check network and component permissions.')}</Status>;
  return <section className="package-hub" aria-label="RTW Hub">
    <div className="hub-body">
      <div className="hub-filters">
        <label className="package-search"><Icon name="search" size={17}/>
          <input type="search" placeholder={t('Search packages…')} aria-label={t('Search packages')} value={query} onChange={e=>{setPage(0);setQuery(e.target.value);}}/>
        </label>
        <Button aria-pressed={compact} aria-label={t('List view')} title={t('List view')} onClick={()=>setCompact(!compact)}>
          <Icon name={compact?'grid':'menu'} size={16}/>
        </Button>
        <Button disabled={busy} onClick={()=>void run(undefined,error==='permission')}>
          <Icon name={error==='permission'?'unlock':'refresh'} size={15}/>{t(error==='permission'?'Allow access':'Check for updates')}
        </Button>
      </div>
      <nav className="hub-types">
        {['',...types,...(count || filter==='updates'?['updates']:[])].map(type=>
          <button key={type} aria-pressed={type===filter} onClick={()=>{setPage(0);setFilter(type);}}>
            {type==='updates'?t('Update available'):type?kind(type):t('All types')}
            <span>{type==='updates'?count:type?items.filter(i=>i.row.content===type).length:items.length}</span>
          </button>)}
        <span className="hub-target"><Icon name="world" size={15}/>{scope}</span>
      </nav>
      {problem}
      {privacy}
      {locked && <Status>{t('Stop this World before changing its extensions.')}</Status>}
      {busy && !state?.transfer && <Status>{t('Checking for updates…')}</Status>}
      {!visible.length && !busy && !error && <div className="packages-empty"><Icon name="search" size={28}/><h3>{t('No matching packages')}</h3><p>{t('Try a different name, version or type.')}</p></div>}
      <div className={compact?"hub-grid hub-list":"hub-grid"}>
        {visible.map(item=>{
          const {row}=item;
          return <article key={row.id} data-hub-id={row.id}>
            <button className="hub-open" onClick={()=>{setPosition(0);setDetail(row.id);}}>
              <Preview client={client} api={api} row={row} key={row.previews[0]?.digest}/>
              <div className="hub-description">
                <h2>{row.card.name}<small>{row.card.version}</small></h2>
                <small>{row.id.split('/')[0]} · {kind(row.content)}</small>
                <p>{row.card.summary}</p>
              </div>
            </button>
            <div className="hub-tags">{row.card.tags.map(tag=><button key={tag} onClick={()=>{setPage(0);setQuery(tag);}}>{tag}</button>)}</div>
            <footer>{stats(item)}{action(item)}</footer>
          </article>;
        })}
      </div>
      {filtered.length>pageSize && <div className="hub-pager">
        <Button disabled={!offset} onClick={()=>setPage(offset/pageSize-1)} aria-label={t('Previous')}>←</Button>
        {offset/pageSize+1} / {Math.ceil(filtered.length/pageSize)}
        <Button disabled={offset+pageSize>=filtered.length} onClick={()=>setPage(offset/pageSize+1)} aria-label={t('Next')}>→</Button>
      </div>}
    </div>
    <Dialog open={!!selected} title={selected?.row.card.name??''} onClose={()=>setDetail(null)}>
      {selected && <div className="hub-detail">
        {!!selected.row.previews.length && <Preview client={client} api={api} row={selected.row} position={position} large key={selected.row.previews[position]?.digest}/>}
        {selected.row.previews.length>1 && <div className="hub-pager">{selected.row.previews.map((p,i)=>
          <Button key={p.digest} aria-pressed={i===position} onClick={()=>setPosition(i)}>{i+1}</Button>)}</div>}
        <small>{selected.row.id} · {selected.row.card.version} · {selected.row.card.license} · {selected.row.file.bytes.toLocaleString(locale)} B</small>
        <p>{selected.row.card.summary}</p>
        {!!selected.row.card.changes.length && <><h3>{t("What's New")}</h3>
          <ul>{selected.row.card.changes.map((change,i)=><li key={i}>{change}</li>)}</ul></>}
        <details><summary>{t('Metadata')}</summary><p>{selected.row.content} · {selected.row.platform}</p><code>{selected.row.file.digest}</code></details>
        {problem}{privacy}
        <footer>{stats(selected)}{action(selected)}</footer>
      </div>}
    </Dialog>
  </section>;
}
