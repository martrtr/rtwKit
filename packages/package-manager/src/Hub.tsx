import {useEffect,useMemo,useState} from 'react';
import type {AssetRef,Client} from '@rintawa/bridge';
import {observeResource,type DomainClient} from '@rintawa/domain';
import {AssetImage,Button,Dialog,Icon,Status} from '@rintawa/ui';
import {PackageIcon} from '@rintawa/ui/package-icon';
import {matches,type Entry,type Listing} from './hub';
import {offerHubAccess} from './hub-access';
import type {Artifact} from './inventory';
import type {World} from './scope';
import type {useHub} from './useHub';
import {domainRead} from './read';
import {updateError} from './update-error';
import {t,useLocale} from './i18n';
import './hub.css';

type Connection={client:Client;api:DomainClient};
type Props=Connection & {
  hub:ReturnType<typeof useHub>;scope:string;worlds:World[];disabled:boolean;
  remove:(artifact:Artifact)=>void;install:(artifact:Artifact,target:string)=>void;createWorld:(artifact:Artifact)=>void;library:(item:Artifact)=>void;
};
type Metrics={enabled:boolean;rows:Record<string,{
  downloads:number|null;likes:number|null;liked:boolean;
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
function MediaLoading(){
  return <div className="hub-media-loading" role="status" aria-label={t('Loading media…')}>
    <span aria-hidden="true"/>
  </div>;
}

function Video({client,reference}:{client:Client;reference:AssetRef}) {
  const [url,setUrl]=useState<string|null>();
  useEffect(()=>{
    let live=true, release:(()=>void)|undefined;
    void client.media(reference).then(resource=>{
      if(!live){resource.revoke();return;}
      release=resource.revoke;
      setUrl(resource.url);
    }).catch(()=>{if(live)setUrl(null);});
    return ()=>{live=false;release?.();};
  },[client,reference]);
  if(url===null)return <Status error>{t('Preview unavailable')}</Status>;
  return url?<video controls playsInline src={url} onError={()=>setUrl(null)}/>:<MediaLoading/>;
}

function Preview({client,api,row,position}:Connection & {row:Listing;position?:number}){
  const [asset,setAsset]=useState<AssetRef|null>();
  const avatar=position===undefined;
  const media=avatar?row.avatar?.image:row.previews[position];
  const digest=media?.digest;
  const video=media && /[.](mp4|webm)$/.test(media.file);
  const [load,setLoad]=useState(!video);
  useEffect(()=>{
    if(!digest || !load)return;
    const watch=observeResource({client,interval:550,
      read:signal=>domainRead<AssetRef|null|{pending:true}>(api,'hub-preview',{id:row.id,digest},signal),
      apply:value=>{if(!value || !('pending' in value)){setAsset(value);watch.close();}},
      failed:()=>{setAsset(null);watch.close();}});
    return ()=>watch.close();
  },[client,api,row.id,digest,load]);
  const unavailable=<Status error>{t('Preview unavailable')}</Status>;
  const loading=<MediaLoading/>;
  const fallback=avatar?<Icon name={row.subject?'grid':'diamond'} size={32}/>:unavailable;
  return <div className={avatar?'hub-avatar':'hub-picture'}
      style={{imageRendering:avatar&&row.avatar?.pixelated?'pixelated':'auto'}}>
    {!load?<Button onClick={()=>setLoad(true)}>{t('Load video')} · {(media!.bytes/1048576).toFixed(1)} MiB</Button>:
      video && asset?<Video client={client} reference={asset}/>:
      asset===undefined&&!avatar?loading:
      <AssetImage client={client} reference={asset} alt={avatar?'':row.card.name} fallback={fallback}
        loading={avatar?undefined:loading} viewable={!avatar} fit="contain"/>}
  </div>;
}

function Avatar({item,client,api}:Connection & {item:Entry}) {
  const {row,cached,builds}=item;
  if(row.avatar)return <Preview key={row.avatar.image.digest} client={client} api={api} row={row}/>;
  const local=cached??builds[0];
  return <div className="hub-avatar">{local
    ?<PackageIcon digest={local.digest} size={64} client={client} domain={api}/>
    :<Icon name={row.subject?'grid':'diamond'} size={34}/>}</div>;
}

export function Hub({client,api,hub,scope,worlds,disabled,install,createWorld,library,remove}:Props){
  const locale=useLocale();
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('');
  const [compact,setCompact]=useState(false);
  const [page,setPage]=useState(0);
  const {detail,setDetail}=hub;
  const [position,setPosition]=useState(0);
  const [destination,setDestination]=useState<{artifact:Artifact;scope:string}|null>(null);
  const destinationWorld=worlds.find(world=>'world:'+world.worldId===destination?.scope);
  const locked=destination?.scope!=='host' &&
    (!destinationWorld || destinationWorld.active || destinationWorld.pendingActive!==null);
  useEffect(()=>{
    const stop=new AbortController();
    const detach=client.onPermissionsChanged(()=>void api.request('retry-hub-sync').catch(()=>{}));
    void offerHubAccess(client,api,stop.signal).catch(()=>{});
    return ()=>{stop.abort();detach();};
  },[client,api]);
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
    }catch{setFailure('Could not save this reaction.');}
    finally{setLiking(false);}
  };
  function stats({row}:Entry){
    const score=metrics?.rows[row.id];
    return <div className="hub-stats">
      <span title={t('GitHub download requests')}><Icon name="download" size={14}/>{score?.downloads?.toLocaleString(locale)??'—'}</span>
      {metrics?.enabled && <button type="button" aria-label={t('Like {item}',{item:row.card.name})} aria-pressed={!!score?.liked}
        disabled={liking || !score} onClick={()=>void like(row.id,!score?.liked)}>
        <Icon name="heart" size={15}/>{score?.likes?.toLocaleString(locale)??'—'}
      </button>}
    </div>;
  }
  async function download({row,update}:Entry){
    if(await run(row) && update && row.subject){
      setDestination({scope,artifact:{digest:row.file.digest,subject:row.subject,content:row.content,
        version:row.card.version,name:row.card.name,hubId:row.id}});
    }
  }
  function action(item:Entry,expanded=false){
    const {row,cached,active,update}=item;

    if(!cached){
      const transfer=state?.transfer;
      const pending=busy && transfer?.id===row.id;
      return <Button className="primary" disabled={busy} aria-label={t('Download {name}',{name:row.card.name})}
        onClick={()=>void download(item)}><Icon name="download" size={15}/>
        {pending?Math.floor(100*transfer.received/row.file.bytes)+'%':t(update && row.subject?'Update Now':'Download')}</Button>;
    }
    const template=row.content==='rintawa.world-template@1';
    return <div className="hub-actions">
      {(row.subject || template) && <Button className="primary" disabled={busy}
        onClick={()=>{
          if(template){setDetail(null);createWorld(cached);}
          else setDestination({artifact:cached,scope});
        }}>
        {t(template?'Create World…':'Install')}</Button>}
      {expanded ? <>
        {!template && <Button onClick={()=>library(cached)}>{t('Local library')}</Button>}
        <Button className="danger" disabled={busy} onClick={()=>{setDetail(null);remove(cached);}}>
          <Icon name="trash" size={15}/>{t('Remove from library')}
        </Button>
      </> : <Button onClick={()=>{setPosition(0);setDetail(row.id);}}>
        {active && <Icon name="check" size={15}/>}{t('Manage')}
      </Button>}
    </div>;
  }
  const problem=(failure || error) && <Status error>{failure?t(failure):updateError(error)}</Status>;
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
      </nav>
      {!selected && problem}
      {busy && !state?.transfer && <Status>{t('Checking for updates…')}</Status>}
      {!visible.length && !busy && !error && <div className="packages-empty"><Icon name="search" size={28}/><h3>{t('No matching packages')}</h3><p>{t('Try a different name, version or type.')}</p></div>}
      <div className={compact?"hub-grid hub-list":"hub-grid"}>
        {visible.map(item=>{
          const {row}=item;
          return <article key={row.id} data-hub-id={row.id}>
            <button className="hub-open" onClick={()=>{setPosition(0);setDetail(row.id);}}>
              <Avatar item={item} client={client} api={api}/>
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
    <Dialog open={!!selected&&!destination} title={selected?.row.card.name??''} onClose={()=>setDetail(null)}>
      {selected && !destination && <div className="hub-detail">
        <div className="hub-identity"><Avatar item={selected} client={client} api={api}/>
          <small>{selected.row.id} · {selected.row.card.version} · {selected.row.card.license} · {selected.row.file.bytes.toLocaleString(locale)} B</small>
        </div>
        {selected.row.previews[position] && <Preview client={client} api={api} row={selected.row}
          position={position} key={selected.row.previews[position].digest}/>}
        {selected.row.previews.length>1 && <div className="hub-pager">{selected.row.previews.map((media,index)=>
          <Button key={media.digest+index} aria-pressed={index===position} onClick={()=>setPosition(index)}>
            {/\.(mp4|webm)$/.test(media.file)?'▶ ':''}{index+1}
          </Button>)}</div>}
        <p>{selected.row.card.summary}</p>
        {!!selected.row.card.changes.length && <><h3>{t("What's New")}</h3>
          <ul>{selected.row.card.changes.map((change,i)=><li key={i}>{change}</li>)}</ul></>}
        <details><summary>{t('Metadata')}</summary><p>{selected.row.content} · {selected.row.platform}</p><code>{selected.row.file.digest}</code></details>
        {selected.builds.some(b=>b.digest!==selected.row.file.digest) && <div className="hub-local-builds">
          <strong>{t('Local library')} · {selected.row.subject}</strong>
          {selected.builds.filter(b=>b.digest!==selected.row.file.digest).map(build=>
            <Button key={build.digest} title={build.digest} onClick={()=>library(build)}>
              {build.hubId??'RTW'} · {build.version} · {build.digest.slice(7,19)}
            </Button>)}
        </div>}
        {problem}
        <footer>{stats(selected)}{action(selected,true)}</footer>
      </div>}
    </Dialog>
    <Dialog open={!!destination} title={t('Install in')} onClose={()=>setDestination(null)}>
      {destination && <>
        <p>{destination.artifact.name} · {destination.artifact.version}</p>
        <select className="rtw-input" aria-label={t('Install in')} value={destination.scope}
          onChange={event=>setDestination({...destination,scope:event.target.value})}>
          <option value="host">{t('General')}</option>
          {worlds.map(world=><option key={world.worldId} value={'world:'+world.worldId}>{world.title}</option>)}
        </select>
        {locked && <Status>{t('Stop this World before changing its extensions.')}</Status>}
        <footer>
          <Button onClick={()=>setDestination(null)}>{t('Cancel')}</Button>
          <Button className="primary" disabled={busy||locked} onClick={()=>{
            setDestination(null);
            setDetail(null);
            install(destination.artifact,destination.scope);
          }}>{t('Continue')}</Button>
        </footer>
      </>}
    </Dialog>
  </section>;
}
