import {createContext,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {Client} from '@rintawa/bridge';
import {observeResource,type DomainClient} from '@rintawa/domain';
import {cacheRead,cacheWrite,readChunks} from '@rintawa/ui/cache';
import {previewImageProps,Button,Dialog,Icon,Status} from '@rintawa/ui';
import {PackageIcon} from '@rintawa/ui/package-icon';
import {alternativeContracts,contractExamples,contractIndex,matches,matchingWorlds,similarTemplates,standardCandidate,type ContractDirection,type Entry,type Listing,type ReleaseCheck} from './hub';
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
  remove:(artifact:Artifact)=>void;install:(artifact:Artifact,target:string,listing:Listing)=>void;createWorld:(artifact:Artifact)=>void;library:(item:Artifact,target?:string)=>void;
};
type Metrics={enabled:boolean;rows:Record<string,{
  downloads:number|null;likes:number|null;liked:boolean;
}>};
type DependencyCheck={row:Listing;scope:string;controller:AbortController}&(
  {phase:'checking'|'failed'}|{phase:'done';releases:ReleaseCheck[];time:Date}
);
function DependencyStatus({release,match,needsArchive}: {release:ReleaseCheck;match?:'ready'|'available';needsArchive:boolean}){
  const {status,contract,providers}=release;
  let label;
  switch(status){
    case 'ready':
      label=t(match==='ready'?'Newest confirmed match':'Declared dependencies met');break;
    case 'available':
      label=providers?.length?t(match==='available'?'Newer build needs {names}':'Needs {names}',{names:providers.join(', ')})
        :t('Additional providers needed');break;
    case 'missing':
      label=contract?t('Missing contract {contract}',{contract}):t('Missing contracts');break;
    case 'conflict':
      label=contract?t('Conflicting contract {contract}',{contract}):t('Conflicting dependencies');break;
    case 'ambiguous':
      label=t('Several installed instances match');break;
    case 'unknown':
      label=t(needsArchive?'Download to check dependencies':'Some dependencies could not be checked.');break;
  }
  return <span className="hub-dependency-result" data-digest={release.digest} data-status={status} data-match={match}>
    {match==='ready'&&<Icon name="check" size={15}/>}
    <span>{label}</span>
  </span>;
}
function withReaction(score:Metrics['rows'][string],liked:boolean){
  const likes=Math.max(0,(score.likes??Number(score.liked))+Number(liked)-Number(score.liked));
  return {...score,liked,likes};
}
const pageSize=12;
const filterLabels={worlds:'Worlds by extension',provides:'Provided contracts',requires:'Required contracts'} as const;
const searchModes=[['','Packages','package'],['worlds',filterLabels.worlds,'bookOpenText'],['provides',filterLabels.provides,'branch'],['requires',filterLabels.requires,'network']] as const;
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

const LiveCatalog=createContext(false);
type Chunk={bytes:string;size:number;mediaType:string};
const active=new WeakMap<Client,Map<string,Promise<Blob>>>();
function loadPreview(client:Client,api:DomainClient,id:string,digest:string){
  const requests=active.get(client)??new Map<string,Promise<Blob>>();
  active.set(client,requests);
  const existing=requests.get(digest);
  if(existing)return existing;
  const deadline=Date.now()+90000;
  const read=readChunks(async offset=>{
    for(;;){
      const part=await domainRead<Chunk|null|{pending:true}>(api,'hub-preview',{id,digest,offset});
      if(!part||Date.now()>deadline)throw Error('preview-unavailable');
      if(!('pending' in part))return part;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
  },8*1024*1024).then(async blob=>{
    await cacheWrite(client,digest,blob);
    return blob;
  }).finally(()=>requests.delete(digest));
  requests.set(digest,read);
  return read;
}

function mediaSize(bytes:number,locale:string){
  const large=bytes>=1_000_000;
  return (bytes/(large?1_000_000:1_000)).toLocaleString(locale,{
    style:'unit',unit:large?'megabyte':'kilobyte',maximumFractionDigits:1,
  });
}

function Preview({client,api,row,position,strip=false}:Connection & {row:Listing;position?:number;strip?:boolean}){
  const locale=useLocale();
  const ready=useContext(LiveCatalog);
  const [asset,setAsset]=useState<{blob:Blob;url:string}|null>();
  const avatar=position===undefined;
  const media=avatar?row.avatar?.image:row.previews[position];
  const digest=media?.digest;
  const video=media && /[.](mp4|webm)$/.test(media.file);
  const container=useRef<HTMLDivElement>(null);
  const [load,setLoad]=useState(!video&&!strip);
  useEffect(()=>{
    const node=container.current;
    if(!node||!strip||video||load)return;
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting))setLoad(true);
    },{root:node.parentElement});
    observer.observe(node);
    return ()=>observer.disconnect();
  },[strip,video,load]);
  useEffect(()=>{
    if(!digest || !load)return;
    let live=true,url='';
    void (async()=>{
      let blob=await cacheRead(client,digest);
      if(!live)return;
      if(!blob&&ready)blob=await loadPreview(client,api,row.id,digest);
      if(live&&blob){
        url=URL.createObjectURL(blob);
        setAsset({blob,url});
      }
    })().catch(()=>{if(live)setAsset(null)});
    return ()=>{live=false;if(url)URL.revokeObjectURL(url)};
  },[client,api,row.id,digest,load,ready]);
  const unavailable=<Status error>{t('Preview unavailable')}</Status>;
  const loading=<MediaLoading/>;
  const fallback=avatar?<Icon name={row.subject?'grid':'diamond'} size={32}/>:unavailable;
  return <div ref={container} className={avatar?'hub-avatar':'hub-picture'}
      style={{imageRendering:avatar&&row.avatar?.pixelated?'pixelated':'auto'}}>
    {!load&&video?<Button onClick={()=>setLoad(true)} className="hub-video-load"
      aria-label={t('Load video')+' · '+mediaSize(media!.bytes,locale)}>
      {strip&&<svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="2" y="4" width="20" height="16" rx="4"/><path fill="currentColor" stroke="none" d="M10 8l6 4-6 4Z"/>
      </svg>}
      <span>{t(strip?'Video':'Load video')}</span><small>{mediaSize(media!.bytes,locale)}</small>
    </Button>:
      video && asset?<video controls playsInline src={asset.url} onError={()=>setAsset(null)}
        onLoadedMetadata={event=>{if(strip)event.currentTarget.scrollIntoView({block:'nearest',inline:'center'})}}/>:
      asset===undefined&&!avatar?loading:
      asset?<img {...avatar?{}:previewImageProps(client,{blob:asset.blob,name:row.card.name})}
        alt={avatar?'':row.card.name} src={asset.url}
        onLoad={({currentTarget:img})=>{img.toggleAttribute('data-thumbnail',img.naturalWidth<160)}} onError={()=>setAsset(null)}/>:fallback}
  </div>;
}

function Avatar({item,client,api}:Connection & {item:Entry}) {
  const {row,cached,builds}=item;
  if(row.avatar)return <Preview key={row.avatar.image.digest} client={client} api={api} row={row}/>;
  const local=cached??builds[0];
  return <div className="hub-avatar">{local
    ?<PackageIcon digest={local.digest} size={50} client={client} domain={api}/>
    :<Icon name={row.subject?'grid':'diamond'} size={34}/>}</div>;
}

function MediaStrip({row,position,client,api}:Connection & {row:Listing;position:number}){
  const strip=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!position)return;
    // The shared dialog calls showModal after mounting its children.
    const frame=requestAnimationFrame(()=>{
      strip.current?.children[position]?.scrollIntoView({block:'nearest',inline:'start'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[position]);
  return <div className="hub-strip" ref={strip} role="group" aria-label={t('Gallery')} tabIndex={row.previews.length>1?0:undefined}>
    {row.previews.map((media,index)=><Preview key={media.digest+index} row={row} position={index} strip client={client} api={api}/>)}
  </div>;
}

type WorldSearch={name:string;subject:string};
type TemplatePosition={row:Listing;panel:string;link:string};
function WorldLinks({entry,items,open,find,matched,contract,verified,restore,client,api}:Connection & {
  entry:Entry;items:Entry[];open:(row:Listing,from:TemplatePosition)=>void;
  find:(direction:'worlds',value:WorldSearch)=>void;matched?:Entry['members'];
  contract?:string;verified:boolean;restore?:TemplatePosition;
}){
  const {row,members}=entry;
  const ref=useRef<HTMLDetailsElement>(null);
  const [panel,setPanel]=useState(restore?.panel??'list');
  const [link,setLink]=useState(restore?.link??contract??'');
  const [links,related]=useMemo(()=>[
    contractExamples(members?.length?items:[],[entry]),
    verified?similarTemplates(entry,items):[],
  ] as const,[entry,items,verified]);
  useLayoutEffect(()=>{
    if(!restore||!ref.current)return;
    ref.current.open=true;
    const summary=ref.current.querySelector('summary');
    summary?.focus();
    summary?.scrollIntoView({block:'start'});
  },[]);
  function visit(target:Listing){
    const dialog=ref.current?.closest('dialog');
    dialog?.scrollTo({top:0});
    dialog?.querySelector<HTMLButtonElement>('header button')?.focus();
    open(target,{row,panel,link});
  }
  const subject=row.subject;
  if(subject){
    const count=items.filter(item=>item.members?.some(build=>build.subject===subject)).length;
    return count?<button type="button" className="hub-world-link" onClick={()=>find('worlds',{name:row.card.name,subject})}>
      <Icon name="bookOpenText" size={19}/>{t('Worlds with this extension')}<span>{count}</span><Icon name="arrowUpRight" size={17}/>
    </button>:null;
  }
  if(!members?.length)return null;
  const hits=new Set(matched);
  const sorted=[...members].sort((a,b)=>Number(hits.has(b))-Number(hits.has(a))||
    (a.listing?.card.name??a.subject).localeCompare(b.listing?.card.name??b.subject));
  const views=[['list','Contents']];
  if(links.size)views.push(['links','Connections']);
  if(related.length)views.push(['similar','Similar']);
  const active=views.some(([id])=>id===panel)?panel:'list';
  const token=links.has(link)?link:links.keys().next().value;
  const pair=token?links.get(token)?.worlds.get(entry):undefined;
  function nodes(role:ContractDirection){
    if(!pair||!token)return null;
    return <div className="hub-nodes">
      <small>{t(role==='provides'?'Provides':'Requires')}</small>
      {pair.map(({listing,digest})=>listing?.contracts?.[role]?.includes(token)&&
        <button type="button" key={digest} onClick={()=>visit(listing)} title={listing.id}>
          {listing.avatar&&<Preview client={client} api={api} row={listing}/>}
          <span>{listing.card.name}{pair.some(other=>other.digest!==digest&&other.listing?.card.name===listing.card.name)&&' · '+listing.id}</span>
        </button>)}
    </div>;
  }
  return <details className="hub-members" ref={ref}>
    <summary><Icon name="grid" size={19}/>{t('Extensions')}<span>{members.length}</span><Icon name="chevron" size={18}/></summary>
    {views.length>1&&<div className="hub-member-views" role="group" aria-label={t('Extensions in this template')}>
      {views.map(([id,label])=><button type="button" key={id} aria-pressed={active===id} onClick={()=>setPanel(id)}>{t(label)}</button>)}
    </div>}
    {active==='links'&&pair?<div className="hub-connections">
      {nodes('provides')}
      <label className="hub-edge">
        <span>{token}</span>{links.size>1&&<><Icon name="chevron" size={18}/>
          <select aria-label={t('Contract ID and major version')} value={token} onChange={event=>setLink(event.target.value)}>
            {[...links.keys()].sort().map(id=><option key={id}>{id}</option>)}
          </select>
        </>}
      </label>
      {nodes('requires')}
      <small>{t('Based on declarations for these exact builds. Actual provider selection can vary.')}</small>
    </div>:active==='similar'?<div className="orbit-group">
      {related.slice(0,5).map(({row:other,shared,exact})=><button key={other.id} type="button" className="orbit-row" onClick={()=>visit(other)}>
        <span className="orbit-tile"><Icon name="bookOpenText" size={20}/></span>
        <span><b>{other.card.name}</b><small>{other.id}</small>
          <small>{t('Shared extensions · {shared}',{shared})}</small>
          <small>{t('Identical builds · {exact}',{exact})}</small></span>
        <Icon name="chevronRight" size={18}/>
      </button>)}
    </div>:<div className="orbit-group">
      {sorted.map(build=>{
        const {subject,digest,listing,exact}=build;
        const label=listing?.card.name??subject;
        const duplicate=members.some(other=>other!==build&&(other.listing?.card.name??other.subject)===label);
        const role=contract&&hits.has(build)
          ?t(listing?.contracts?.provides?.includes(contract)?'Provides {contract}':'Requires {contract}',{contract})
          :null;
        const props={className:'orbit-row',title:subject+' · '+digest,'data-match':hits.has(build)||undefined};
        const description=<>
          <span className="orbit-tile"><Icon name={exact?'check':'package'} size={20}/></span>
          <span><b>{label}</b>
            <small>{role??(listing&&t(exact?'Current Hub build':'Different build'))}
              {(duplicate||!listing)&&<code> {digest.slice(7,19)}</code>}</small>
          </span>
        </>;
        return listing?<button key={digest} type="button" {...props} onClick={()=>visit(listing)}>
          {description}<Icon name="arrowUpRight" size={18}/></button>
          :<div key={digest} {...props}>{description}</div>;
      })}
    </div>}
  </details>;
}

function ContractIndex({rows,candidates,expanded,choose}:{
  rows:[string,number][];candidates:Set<string>;expanded:boolean;choose:(id:string)=>void;
}){
  const [limit,setLimit]=useState(pageSize);
  return <details className="hub-members hub-contract-index" open={expanded}>
    <summary><Icon name="grid" size={19}/>{t('Contract catalog')}<span>{rows.length}</span><Icon name="chevron" size={18}/></summary>
    <div className="orbit-group">
      {rows.slice(0,limit).map(([id,count])=><button className="orbit-row" key={id} onClick={()=>choose(id)}>
        <span><b>{id}</b>{candidates.has(id)&&<small>{t('Standard candidate')}</small>}</span>
        <small>{t('Packages')} · {count}</small><Icon name="chevronRight" size={18}/>
      </button>)}
      {rows.length>limit&&<button className="orbit-row" onClick={()=>setLimit(limit+pageSize)}>{t('Show more')}</button>}
    </div>
  </details>;
}

function DeclaredContracts({entry,items,find}: {entry:Entry;items:Entry[];find:(direction:ContractDirection,id:string)=>void}){
  const declaration=entry.declared;
  const alternatives=alternativeContracts(entry,items);
  return <div className="hub-contracts">
    {!declaration?<p className="muted">{t('Contract metadata unavailable')}</p>:([
      ['provides','requires','Find consumers','Find consumers of {contract}'],
      ['requires','provides','Find providers','Find providers of {contract}'],
    ] as const).map(([direction,lookup,action,label])=><div key={direction}>
      <strong>{t(filterLabels[direction])}</strong>
      <div className="hub-contract-links">
        {declaration[direction].length?declaration[direction].map(id=><div className="hub-contract-link" key={id}>
          <Button title={t(label,{contract:id})} aria-label={t(label,{contract:id})} onClick={()=>find(lookup,id)}>
            <span><code>{id}</code><small>{t(action)}</small></span><Icon name="arrowUpRight" size={17}/>
          </Button>
          {direction==='provides'&&alternatives.has(id)&&<Button className="hub-compare-providers"
            aria-label={t('Compare providers for {contract}',{contract:id})} onClick={()=>find('provides',id)}>
            {t('Compare providers')}
          </Button>}
        </div>):<small>{t('None declared')}</small>}
      </div>
    </div>)}
  </div>;
}

const platformNames=new Map([
  ['windows-x86_64','Windows x64'],['windows-aarch64','Windows ARM64'],
  ['linux-x86_64','Linux x64'],['linux-aarch64','Linux ARM64'],
  ['macos-x86_64','macOS x64'],['macos-aarch64','macOS ARM64'],
]);
type PlatformMismatch=NonNullable<Entry['platformMismatch']>;
function platformMessage({required,current}:PlatformMismatch){
  return t('This build for {required} can’t be installed on {current}.',{
    required:platformNames.get(required)??required,current:platformNames.get(current)??current,
  });
}

function PlatformNotice({platforms}:{platforms:PlatformMismatch}){
  return <p className="hub-platform">
    <span className="hub-alert" aria-hidden="true">!</span>{platformMessage(platforms)}
  </p>;
}

// Catalog consumers render their own rows. Only an explicitly requested digest
// from the live, compatible catalog may be passed to the existing downloader.
export function CatalogSource({client,hub}:{client:Client;hub:Props['hub']}){
  const {items,state,busy,error}=hub;
  const content=client.initialState.content;
  const notify=(state:Record<string,string>)=>client.request('ui.slot.notify',{state});
  useEffect(()=>client.onParentMessage(message=>{
    if(message.action!=='download')return;
    const digest=message.digest;
    const item=items.find(i=>i.compatible&&i.row.content===content&&i.row.file.digest===digest);
    void (async()=>{
      const ok=item&&!busy&&state&&state.sequence!=='0'&&await hub.run(item.row);
      await notify({event:ok?'installed':'failed',digest});
    })().catch(()=>{});
  }),[client,hub,content]);
  useEffect(()=>{
    if(busy||!state&&!error)return;
    let disposed=false;
    const label=(value:string)=>{
      let text='',bytes=0;
      for(const char of value){
        bytes+=new TextEncoder().encode(char).length;
        if(bytes>256)break;
        text+=char;
      }
      return text;
    };
    void (async()=>{
      await notify({event:'begin'});
      if(state&&state.sequence!=='0')for(const {row,compatible} of items){
        if(disposed)return;
        if(compatible&&row.content===content)await notify({event:'item',digest:row.file.digest,name:label(row.card.name),description:label(row.card.summary)});
      }
      if(!disposed)await notify({event:'end',error:error?'unavailable':''});
    })().catch(()=>{});
    return ()=>{disposed=true;};
  },[client,items,state,error,busy,content]);
  return null;
}

export function Hub({client,api,hub,scope,worlds,disabled,install,createWorld,library,remove}:Props){
  const locale=useLocale();
  const [search,setSearch]=useState<string|WorldSearch>('');
  const query=typeof search==='string'?search:search.name;
  const [searchDirection,setSearchDirection]=useState<keyof typeof filterLabels|''>('');
  const [filter,setFilter]=useState('');
  function setQuery(value:string|WorldSearch){
    setFilter(current=>current==='examples'?'':current);
    setSearch(value);
  }
  const [compact,setCompact]=useState(false);
  const [page,setPage]=useState(0);
  const [feature,selectFeature]=useState('');
  const [slide,selectSlide]=useState(0);
  const {detail,setDetail}=hub;
  const [position,setPosition]=useState(0);
  const [destination,setDestination]=useState<{artifact:Artifact;listing:Listing;scope:string}|null>(null);
  const destinationWorld=worlds.find(world=>'world:'+world.worldId===destination?.scope);
  const destinationEntry=destination && hub.items.find(({row})=>
    row.id===destination.listing.id && row.file.digest===destination.listing.file.digest);
  const locked=destination?.scope!=='host' &&
    (!destinationWorld || destinationWorld.active || destinationWorld.pendingActive!==null);
  useEffect(()=>{
    const stop=new AbortController();
    const detach=client.onPermissionsChanged(()=>void api.request('retry-hub-sync').catch(()=>{}));
    void offerHubAccess(client,api,stop.signal).catch(()=>{});
    return ()=>{stop.abort();detach();};
  },[client,api]);
  const [metrics,setMetrics]=useState<Metrics>();
  const [pendingLikes,setPendingLikes]=useState<Record<string,boolean>>({});
  const reactionRevision=useRef(0);
  const [failure,setFailure]=useState('');
  const [downloadRequest,setDownloadRequest]=useState<{id:string;digest:string}|null>(null);
  const downloadNotice=useRef<HTMLParagraphElement>(null);
  const previousDetails=useRef<HTMLDetailsElement>(null);
  const [checkTarget,setCheckTarget]=useState<{id:string;scope:string}|null>(null);
  const [dependencyCheck,setDependencyCheck]=useState<DependencyCheck|null>(null);
  const comparison=useRef<AbortController|null>(null);
  const {state,count,error,run}=hub;
  const busy=disabled || hub.busy;
  const scroll=useRef<HTMLElement>(null);
  const searchInput=useRef<HTMLInputElement>(null);
  const [filtersOpen,setFiltersOpen]=useState(false);
  const activeFilter=useRef<HTMLButtonElement>(null);
  const focusSearch=useRef<'input'|'filter'|null>(null);
  useEffect(()=>{
    if(detail||filtersOpen||!focusSearch.current)return;
    if(focusSearch.current==='filter')activeFilter.current?.focus({preventScroll:true});
    else searchInput.current?.focus({preventScroll:true});
    focusSearch.current=null;
  },[detail,filtersOpen,search]);
  useEffect(()=>{
    if((!query&&!searchDirection)||detail||destination)return;
    const clear=(event:Event)=>{
      if(document.querySelector('dialog:modal'))return;
      setQuery('');setSearchDirection('');setPage(0);event.preventDefault();
    };
    window.addEventListener('rtw-back',clear);
    return ()=>window.removeEventListener('rtw-back',clear);
  },[query,searchDirection,detail,destination]);
  const [pull,pulled]=useState(0);
  const [refreshing,refresh]=useState(false);
  const reload=useRef(()=>run());
  reload.current=()=>run();
  const canPull=!busy&&!refreshing&&!detail&&!destination&&!filtersOpen&&error!=='permission';
  useEffect(()=>{
    const el=scroll.current;
    if(!el||!canPull)return;
    const events=new AbortController();
    const {signal}=events;
    let start:Touch|undefined,amount=0;
    const reset=()=>{start=undefined;amount=0;pulled(0)};
    el.addEventListener('touchstart',e=>{
      reset();
      if(el.scrollTop<=0&&e.touches.length===1&&!(e.target as Element).closest('input,select,video,dialog'))start=e.touches[0];
    },{signal,passive:true});
    el.addEventListener('touchmove',e=>{
      if(!start)return;
      const finger=e.touches[0],dy=finger.clientY-start.clientY;
      if(e.touches.length!==1||dy<0||el.scrollTop>0||Math.abs(finger.clientX-start.clientX)>dy){reset();return}
      if(e.cancelable)e.preventDefault();
      amount=Math.min(1,dy/88);
      pulled(amount);
    },{signal,passive:false});
    el.addEventListener('touchcancel',reset,{signal});
    el.addEventListener('touchend',()=>{
      if(amount===1){
        refresh(true);
        void reload.current().finally(()=>refresh(false));
      }
      reset();
    },{signal});
    return ()=>{events.abort();pulled(0)};
  },[canPull]);
  const items=[...hub.items].sort((a,b)=>Number(b.update)-Number(a.update)||a.row.card.name.localeCompare(b.row.card.name,locale));
  const types=Array.from(new Set(items.map(item=>item.row.content))).sort();
  const byWorld=searchDirection==='worlds';
  const worldResults=byWorld?matchingWorlds(items,typeof search==='string'?query:search.subject):null;
  const results=byWorld?[...worldResults!.keys()]:items.filter(item=>matches(item,query,searchDirection));
  const direction=byWorld?'':searchDirection;
  const {contracts,examples,candidates}=useMemo(()=>{
    const contracts=direction?contractIndex(hub.items,direction):[];
    const examples=contractExamples(contracts.length?hub.items:[]);
    const candidates=new Set<string>();
    if(hub.authenticated){
      for(const [id,example] of examples)if(standardCandidate(example))candidates.add(id);
      contracts.sort(([a],[b])=>Number(candidates.has(b))-Number(candidates.has(a)));
    }
    return {contracts,examples,candidates};
  },[hub.items,direction,hub.authenticated]);
  const example=examples.get(query.trim());
  const part=query.trim().toLowerCase();
  const suggestions=!part?contracts:results.length?[]:contracts.filter(([id])=>id.toLowerCase().includes(part));
  const filters=[{id:'',label:t(direction?'Packages':'All types'),rows:results}];
  if(!direction&&!byWorld){
    for(const type of types)filters.push({id:type,label:kind(type),rows:results.filter(item=>item.row.content===type)});
  }
  if(example)filters.push({id:'examples',label:t('Templates'),rows:items.filter(item=>example.worlds.has(item))});
  if(count||filter==='updates'){
    const updates=results.filter(item=>item.update);
    if(!direction||updates.length||filter==='updates')filters.push({id:'updates',label:t('Update available'),rows:updates});
  }
  const activeType=filters.find(option=>option.id===filter)??filters[0];
  const filtered=activeType.rows;
  const showingExamples=activeType.id==='examples';
  const offset=Math.min(page,Math.max(0,Math.ceil(filtered.length/pageSize)-1))*pageSize;
  const visible=filtered.slice(offset,offset+pageSize);
  const rail=useRef<HTMLDivElement>(null);
  const gallery=query.trim()||searchDirection?[]:filtered.filter(item=>item.compatible&&item.row.previews.length);
  const index=Math.max(0,gallery.findIndex(item=>item.row.id===feature));
  const featured=gallery[index];
  // Restore the selected package when search, filters or list mode rebuild the rail.
  const reelIds=JSON.stringify(gallery.map(item=>item.row.id));
  useLayoutEffect(()=>{
    if(rail.current)rail.current.scrollLeft=index*rail.current.clientWidth;
  },[compact,reelIds]);
  function switchFeature(direction:number){
    const el=rail.current;
    if(!el)return;
    const next=(index+direction+gallery.length)%gallery.length;
    el.scrollTo({left:next*el.clientWidth,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  const selected=items.find(item=>item.row.id===detail);
  const checkRow=selected?.compatible && selected.row.content==='rintawa.extension@1' && selected.row.subject && !destination
    ? selected.row : null;
  const requestedScope=checkTarget&&checkTarget.id===checkRow?.id?checkTarget.scope:scope;
  const checkScope=worlds.some(world=>'world:'+world.worldId===requestedScope)?requestedScope:'host';
  const check=dependencyCheck?.row===checkRow && dependencyCheck.scope===checkScope &&
    !dependencyCheck.controller.signal.aborted ? dependencyCheck : null;
  const releases=check?.phase==='done'?check.releases:null;
  useLayoutEffect(()=>()=>comparison.current?.abort(),[checkRow,checkScope]);
  useEffect(()=>{
    if(releases && releases[0]?.status!=='ambiguous' && previousDetails.current)previousDetails.current.open=true;
  },[releases]);
  function checkDependencies(){
    if(!checkRow||!selected||busy||check?.phase==='checking')return;
    comparison.current?.abort();
    const controller=new AbortController();
    comparison.current=controller;
    const request={controller,row:checkRow,scope:checkScope};
    setDependencyCheck({...request,phase:'checking'});
    void hub.compare(selected,checkScope,controller.signal).then(releases=>{
      if(!controller.signal.aborted)setDependencyCheck({...request,phase:'done',releases,time:new Date()});
    }).catch(()=>{
      if(!controller.signal.aborted)setDependencyCheck({...request,phase:'failed'});
    });
  }
  function dependencyStatus(digest:string,needsArchive=false){
    if(!releases)return null;
    const index=releases.findIndex(release=>release.digest===digest);
    const release=releases[index];
    if(!release || (index>0 && release.status==='ambiguous'))return null;
    const ready=releases.findIndex(r=>r.status==='ready');
    const match=index===ready&&releases.length>1?'ready':release.status==='available'&&index<ready?'available':undefined;
    return <DependencyStatus release={release} match={match} needsArchive={needsArchive}/>;
  }
  const localBuilds=selected?.compatible?selected.builds.filter(build=>
    build.digest!==selected.row.file.digest&&!selected.history.some(release=>release.file.digest===build.digest)):[];
  const downloadError=selected&&downloadRequest?.id===selected.row.id?error:'';
  useEffect(()=>{
    if(downloadError&&!selected?.history.some(release=>release.file.digest===downloadRequest?.digest)&&
      document.activeElement===document.body)downloadNotice.current?.focus();
  },[downloadError,downloadRequest,selected]);
  const [origin,setOrigin]=useState<TemplatePosition>();
  const parent=origin&&items.find(item=>item.row.id===origin.row.id&&item.row.file.digest===origin.row.file.digest);
  function openListing(row:Listing,slide=0,from?:TemplatePosition){
    setOrigin(from);
    setPosition(slide);
    setDownloadRequest(null);
    setCheckTarget(null);
    setDetail(row.id);
  }
  function findRelated(direction:keyof typeof filterLabels,value:string|WorldSearch){
    focusSearch.current='filter';
    setSearchDirection(direction);
    setQuery(value);
    setFilter('');
    setPage(0);
    setDetail(null);
    scroll.current?.scrollTo({top:0});
  }
  const ids=[...visible,...(!compact&&featured?[featured]:[])].map(item=>item.row.id).join(',');
  const keys=useMemo(()=>Array.from(new Set([...(ids?ids.split(','):[]),...(detail?[detail]:[])])),[ids,detail]);
  useEffect(()=>{
    if(!keys.length)return;
    const watch=observeResource({client,interval:4000,points:['rintawa/packages/update-changed/v1'],
      read:async signal=>({revision:reactionRevision.current,data:await domainRead<Metrics>(api,'hub-metrics',{ids:keys},signal)}),
      // A poll started before the write may complete after the acknowledgement.
      apply:({revision,data})=>{if(revision===reactionRevision.current)setMetrics(data)},
      failed:()=>setMetrics(undefined)});
    return ()=>watch.close();
  },[api,client,keys,state?.sequence,state?.outcome?.digest]);
  const like=async(id:string,enabled:boolean)=>{
    setPendingLikes(current=>({...current,[id]:enabled}));setFailure('');
    try{
      await api.request('set-hub-like',{id,enabled});
      reactionRevision.current++;
      setMetrics(current=>current?.rows[id]?{
        ...current,rows:{...current.rows,[id]:withReaction(current.rows[id],enabled)}
      }:current);
    }catch{setFailure('Could not save this reaction.');}
    finally{setPendingLikes(current=>{const next={...current};delete next[id];return next;});}
  };
  function stats({row}:Entry,featured=false){
    const saved=metrics?.rows[row.id];
    const pending=pendingLikes[row.id];
    const score=saved && pending!==undefined ? withReaction(saved,pending) : saved;
    if(featured && !metrics?.enabled)return null;
    return <div className="hub-stats">
      {!featured && <span title={t('GitHub download requests')}><Icon name="download" size={14}/>{score?.downloads?.toLocaleString(locale)??'—'}</span>}
      {metrics?.enabled && <button className="hub-reaction" type="button" aria-label={t('Like {item}',{item:row.card.name})} aria-pressed={!!score?.liked}
          disabled={pending!==undefined || !score} onClick={()=>void like(row.id,!score?.liked)}>
        <Icon name="heart" size={21}/>
        <span className="hub-total" aria-live="polite">{score?.likes?.toLocaleString(locale)??'—'}</span>
      </button>}
    </div>;
  }
  async function download({row,compatible}:Entry,target:string){
    setDownloadRequest({id:row.id,digest:row.file.digest});
    if(compatible && await run(row)){
      const artifact={digest:row.file.digest,subject:row.subject,content:row.content,
        version:row.card.version,name:row.card.name,hubId:row.id};
      if(row.content==='rintawa.world-template@1'){setDetail(null);createWorld(artifact);}
      else if(row.subject)setDestination({scope:target,artifact,listing:row});
    }
  }
  function downloadProgress(id:string,{digest,bytes}:Listing['file']){
    const transfer=state?.transfer;
    return busy && transfer?.id===id && transfer.digest===digest
      ?Math.min(100,Math.floor(100*transfer.received/bytes)):null;
  }
  function releaseHistory({row,history}:Entry){
    if(!history.length)return null;
    return <details className="hub-release-history" ref={previousDetails}>
      <summary><Icon name="archive" size={19}/>{t('Previous releases')}<Icon name="chevron" size={18}/></summary>
      <ul>{history.map(({version,file,cached,contracts})=>{
        const progress=downloadProgress(row.id,file);
        const pending=busy&&downloadRequest?.id===row.id&&downloadRequest.digest===file.digest;
        const label=t(cached?'Open {version} in library':'Download {version} to library',{version});
        return <li key={file.digest}>
          <span><b>{version}</b><code title={file.digest}>{file.digest.slice(7,19)}</code>
            {dependencyStatus(file.digest,!cached && contracts===undefined)}</span>
          <Button aria-label={`${label} · ${file.digest.slice(7,19)}`} aria-disabled={(!cached&&busy)||undefined} onClick={()=>{
            if(cached){library(cached,check?.phase==='done'?check.scope:undefined);return;}
            if(busy)return;
            setDownloadRequest({id:row.id,digest:file.digest});
            void run({id:row.id,file},'history');
          }}>
            <Icon name={cached?'package':'download'} size={16}/>
            {cached?t('Local library'):progress!==null?progress+'%':pending?t('Checking for updates…'):t('Download')}
          </Button>
        </li>;
      })}</ul>
    </details>;
  }
  const allowAccess=error==='permission'&&<Button disabled={busy} title={t('Network permission required')} onClick={()=>void run(undefined,'allow')}>
    <Icon name="unlock"/>{t('Allow access')}
  </Button>;
  function action(item:Entry,expanded=false){
    const {row,cached,active,update,platformMismatch}=item;
    const target=expanded&&check?.phase==='done'&&check.row===row?check.scope:scope;
    if(platformMismatch){
      const required=platformMismatch.required;
      return <Button className="hub-platform-button" aria-haspopup="dialog"
        aria-label={t('Unavailable')+' · '+row.card.name}
        aria-description={platformMessage(platformMismatch)}
        onClick={()=>openListing(row)}>
        <span aria-hidden="true"><span className="hub-alert">!</span>{t('Unavailable')}</span>
        <span aria-hidden="true">{t('For {platform}',{platform:platformNames.get(required)??required})}</span>
      </Button>;
    }

    if(!cached){
      if(expanded&&allowAccess)return allowAccess;
      const progress=downloadProgress(row.id,row.file);
      return <Button className="primary" disabled={busy} aria-label={t('Download {name}',{name:row.card.name})}
        onClick={()=>void download(item,target)}><Icon name="download" size={15}/>
        {progress!==null?progress+'%':t(update && row.subject?'Update Now':'Download')}</Button>;
    }
    const template=row.content==='rintawa.world-template@1';
    return <div className="hub-actions">
      {(row.subject || template) && <Button className="primary" disabled={busy}
        onClick={()=>{
          if(template){setDetail(null);createWorld(cached);}
          else setDestination({artifact:cached,scope:target,listing:row});
        }}>
        {t(template?'Create World…':'Install')}</Button>}
      {expanded ? <>
        {!template && <Button onClick={()=>library(cached,row.subject?target:undefined)}>{t('Local library')}</Button>}
        <Button className="danger" disabled={busy} onClick={()=>{setDetail(null);remove(cached);}}>
          <Icon name="trash" size={15}/>{t('Remove from library')}
        </Button>
      </> : <Button onClick={()=>openListing(row)}>
        {active && <Icon name="check" size={15}/>}{t('Manage')}
      </Button>}
    </div>;
  }
  const problem=(failure || (error && error!=='permission' && !downloadError)) && <Status error>{failure?t(failure):updateError(error)}</Status>;
  const ready=!!state&&state.sequence!=='0';
  return <LiveCatalog.Provider value={ready}><section className="package-hub" ref={scroll} aria-label="RTW Hub">
    {(pull>0||refreshing)&&<div className="hub-pull" role="status" aria-label={t('Checking for updates…')}>
      <span style={{transform:'translateY('+((pull||1)*78-58)+'px) rotate('+pull*180+'deg)'}} data-loading={refreshing}><i/></span>
    </div>}
    <div className="hub-body">
      <div className="hub-filters"><h1>{t('Hub')}</h1>
        <div className="package-search" role="search" data-active={!!searchDirection}>
          <div className="hub-query">
            <Icon name="search" size={18}/>
            <input ref={searchInput} type="search" placeholder={byWorld?t('Extension name or ID'):searchDirection?'contract@major':t('Search packages…')}
              onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();setQuery('');setSearchDirection('');setPage(0)}}}
              aria-label={t(byWorld?'Extension name or ID':searchDirection?'Contract ID and major version':'Search packages')} value={query} title={query||undefined}
              spellCheck={!searchDirection} onChange={e=>{setPage(0);setQuery(e.target.value);}}/>
            {query&&<button type="button" className="icon-button hub-search-clear" aria-label={t('Clear search')} onClick={()=>{
              setQuery('');setPage(0);searchInput.current?.focus();
            }}><Icon name="close" size={18}/></button>}
          </div>
          <Button className="hub-filter-toggle" aria-haspopup="dialog" aria-expanded={filtersOpen} data-active={!!searchDirection}
            title={t('Search filters')} aria-label={t('Search filters')} onClick={()=>setFiltersOpen(true)}>
            <Icon name="slidersHorizontal" size={20}/>
          </Button>
        </div>
        <div className="hub-controls" role="group" aria-label={t('Hub')}>
          <Button aria-pressed={compact} aria-label={t('List view')} title={t('List view')} onClick={()=>setCompact(!compact)}>
            <Icon name={compact?'grid':'list'} size={20}/>
          </Button>
          {error!=='permission'&&<Button className="hub-refresh" disabled={busy} title={t('Check for updates')}
            aria-label={t('Check for updates')} onClick={()=>void run()}>
            <Icon name="refresh" size={20}/>
          </Button>}
        </div>
        {allowAccess}
      </div>
      <nav className="hub-types" data-contract={!!direction||undefined}>
        {searchDirection&&<button className="hub-active-filter" ref={activeFilter} type="button"
          aria-label={t('Remove filter')+' · '+t(filterLabels[searchDirection])}
          onClick={()=>{setSearchDirection('');setQuery('');setPage(0);searchInput.current?.focus();}}>
          {byWorld&&<Icon name="bookOpenText" size={18}/>}
          {t(byWorld?'Worlds by extension':searchDirection==='provides'?'Provides':'Requires')}{byWorld&&<span>{results.length}</span>}<Icon name="close" size={16}/>
        </button>}
        {!byWorld&&!(part&&suggestions.length)&&<div className="hub-type-options">
          {filters.map(option=><button key={option.id} aria-pressed={activeType===option} onClick={()=>{setPage(0);setFilter(option.id);}}>
            {option.label}<span>{option.rows.length}</span>
          </button>)}
        </div>}
      </nav>
      {problem}
      {hub.busy && !refreshing && !state?.transfer && <Status>{t('Checking for updates…')}</Status>}
      {direction && !!suggestions.length && <ContractIndex key={direction+part} rows={suggestions} candidates={candidates} expanded={!!part}
        choose={id=>findRelated(direction,id)}/>}
      {candidates.has(query.trim())&&<p className="hub-contract-note muted">
        <strong>{t('Standard candidate')}</strong> · {t('Multiple publishers offer implementations and include them in templates with consumers.')}
      </p>}
      {showingExamples&&!candidates.has(query.trim())&&<p className="hub-contract-note muted">{t('These templates include both a provider and a consumer of this contract.')}</p>}
      {!visible.length && !suggestions.length && !busy && !error && <div className="packages-empty"><Icon name="search" size={28}/><h3>{t('No matching packages')}</h3>
        <p>{t(byWorld?'Only templates with known extensions appear here.':searchDirection?'Use the exact contract ID and major version.':'Try a different name, version or type.')}</p></div>}
      {!compact&&featured&&<section className="hub-showcase" aria-label={featured.row.card.name}>
        <div className="hub-reels" ref={rail} onScroll={({currentTarget:el})=>{
          if(!el.clientWidth)return;
          const next=gallery[Math.round(el.scrollLeft/el.clientWidth)];
          if(!next||next===featured)return;
          el.children[index]?.querySelector('video')?.pause();
          selectFeature(next.row.id);
          selectSlide(0);
        }}>
          {gallery.map((item,i)=>{
            const current=i===index&&item.row.id===feature&&item.row.previews[slide]?slide:0;
            return <article className="hub-reel" key={item.row.id} inert={i!==index}>
              {Math.abs(i-index)<=1&&<>
                <div className="hub-gallery">
                  <Preview client={client} api={api} row={item.row} position={current}
                    key={item.row.id+item.row.previews[current].digest}/>
                  {item.row.previews.length>1&&<div className="hub-pager">
                    <Button aria-label={t('Previous')} onClick={()=>{selectFeature(item.row.id);selectSlide((current+item.row.previews.length-1)%item.row.previews.length)}}><Icon name="chevronRight" size={17}/></Button>
                    {current+1} / {item.row.previews.length}
                    <Button aria-label={t('Next')} onClick={()=>{selectFeature(item.row.id);selectSlide((current+1)%item.row.previews.length)}}><Icon name="chevronRight" size={17}/></Button>
                  </div>}
                </div>
                <div className="hub-feature-info">
                  {stats(item,true)}
                  <button className="hub-open" onClick={()=>openListing(item.row,current)}>
                    <Avatar item={item} client={client} api={api}/>
                    <span className="hub-byline">{kind(item.row.content)} · {item.row.id.split('/')[0]}</span>
                    <span className="hub-title">{item.row.card.name}</span>
                  </button>
                  <p>{item.row.card.summary}</p>
                  {action(item)}
                </div>
              </>}
            </article>;
          })}
        </div>
        {gallery.length>1&&<div className="reel-controls">
          <Button className="reel-prev" aria-label={t('Previous')} onClick={()=>switchFeature(-1)}><Icon name="arrowLeft"/></Button>
          <span className="reel-position" aria-live="polite" aria-atomic="true">
            {index+1} / {gallery.length}
          </span>
          <Button className="reel-next" aria-label={t('Next')} onClick={()=>switchFeature(1)}><Icon name="arrow"/></Button>
        </div>}
      </section>}
      <div className={compact?"hub-grid hub-list":"hub-grid"}>
        {visible.map(item=>{
          const {row}=item;
          return <article key={row.id} data-hub-id={row.id}>
            {!compact&&row.previews.length>0&&<Preview client={client} api={api} row={row} position={Math.max(0,row.previews.findIndex(p=>!/[.](mp4|webm)$/.test(p.file)))} key={row.previews[0].digest}/>}
            <button className="hub-open" onClick={()=>openListing(row)}>
              <Avatar item={item} client={client} api={api}/>
              <div className="hub-description">
                <h2>{row.card.name}<small>{row.card.version}</small></h2>
                <small>{row.id.split('/')[0]} · {kind(row.content)}</small>
                <p>{row.card.summary}</p>
              </div>
            </button>
            <div className="hub-tags">{row.card.tags.map(tag=><button key={tag} onClick={()=>{setPage(0);setSearchDirection('');setQuery(tag);}}>{tag}</button>)}</div>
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
    <Dialog open={filtersOpen} title={t('Search filters')} onClose={()=>setFiltersOpen(false)}>
      <div className="orbit-group hub-search-modes" role="group" aria-label={t('Search by')}>
        {searchModes.map(([direction,label,icon])=><button type="button" key={direction} className="orbit-row"
          aria-pressed={searchDirection===direction} onClick={()=>{
            focusSearch.current='input';
            setFiltersOpen(false);
            if(direction!==searchDirection)setFilter('');
            if(query && direction!==searchDirection && (byWorld||direction==='worlds'||!direction||!searchDirection)){
              const keep=direction==='worlds'?matchingWorlds(items,query).size:direction
                ?items.some(item=>item.declared?.[direction].some(id=>id.toLowerCase().includes(part)))
                :items.some(item=>matches(item,query));
              setQuery(keep?query:'');
            }
            setSearchDirection(direction);
            setPage(0);
          }}>
          <Icon name={icon}/><span>{t(label)}</span>
          {searchDirection===direction&&<Icon name="check"/>}
        </button>)}
      </div>
    </Dialog>
    <Dialog open={!!selected&&!destination} title={selected?.row.card.name??''}
      titleContent={selected&&<span className="hub-identity">
        <Avatar item={selected} client={client} api={api}/>
        <span>{selected.row.card.name}<small>{selected.row.id.split('/')[0]} · {selected.row.card.version}</small></span>
      </span>}
      onClose={()=>{setDetail(null);setDownloadRequest(null);setCheckTarget(null);}}>
      {selected && !destination && <div className="hub-detail" key={selected.row.id}>
        {parent&&parent!==selected&&<button className="hub-return" type="button"
          onClick={()=>openListing(parent.row,0,origin)}>{t('Back to {name}',{name:parent.row.card.name})}</button>}
        {selected.platformMismatch&&<PlatformNotice platforms={selected.platformMismatch}/>}
        <p className="hub-summary">{selected.row.card.summary}</p>
        {!!selected.row.previews.length&&<MediaStrip row={selected.row} position={position} client={client} api={api}/>}
        <WorldLinks client={client} api={api} entry={selected} items={hub.items} open={(row,from)=>openListing(row,0,from)} find={findRelated}
          verified={hub.authenticated} restore={parent===selected?origin:undefined} contract={showingExamples?query.trim():undefined}
          matched={showingExamples?example?.worlds.get(selected):query.trim()?worldResults?.get(selected):undefined}/>
        {!!selected.row.card.changes.length && <details className="hub-changes">
          <summary><Icon name="notes" size={18}/>{t("What's New")}<Icon name="chevron" size={18}/></summary>
          <ul>{selected.row.card.changes.map((change,i)=><li key={i}>{change}</li>)}</ul>
        </details>}
        <details className="hub-metadata">
          <summary><Icon name={selected.row.subject?'network':'package'} size={18}/>
            {t(selected.row.subject?'Contracts and metadata':'Metadata')}<Icon name="chevron" size={18}/>
          </summary>
          {selected.row.subject && <DeclaredContracts entry={selected} items={items} find={findRelated}/>}
          {selected.row.content==='rintawa.world-template@1'&&!selected.members?.length&&
            <p>{t(selected.members?'No enabled extensions':'Extension list unavailable')}</p>}
          <p>{selected.row.id} · {selected.row.card.license} · {mediaSize(selected.row.file.bytes,locale)}</p>
          <p>{selected.row.content} · {selected.row.platform}</p><code>{selected.row.file.digest}</code>
        </details>
        {checkRow&&<section className="hub-release-check">
          <div className="hub-release-check-controls">
            <label>{t('Check in')}<select className="rtw-input" value={checkScope}
              onChange={event=>{
                comparison.current?.abort();
                setCheckTarget({id:checkRow.id,scope:event.target.value});
              }}>
              <option value="host">{t('General')}</option>
              {worlds.map(world=><option key={world.worldId} value={'world:'+world.worldId}>
                {world.title+(worlds.some(other=>other!==world&&other.title===world.title)?' · '+world.worldId.slice(-6):'')}
              </option>)}
            </select></label>
            <Button disabled={busy||check?.phase==='checking'} onClick={checkDependencies}>
              {t('Check dependencies')}
            </Button>
          </div>
          <div role="status">
            {check?.phase==='checking'&&<p>{t('Checking dependencies…')}</p>}
            {check?.phase==='done'&&<div className="hub-current-dependencies">
              <span>{t('Current release')} · <code title={checkRow.file.digest}>{checkRow.file.digest.slice(7,19)}</code></span>
              {dependencyStatus(checkRow.file.digest)}
              <time dateTime={check.time.toISOString()}>{t('Checked at {time}',{time:check.time.toLocaleTimeString(locale,{timeStyle:'short'})})}</time>
            </div>}
          </div>
          {check?.phase==='failed'&&<p className="hub-release-error" role="alert">
            <span className="hub-alert" aria-hidden="true">!</span>
            {t('Could not verify release dependencies in the current Hub catalog.')}
          </p>}
        </section>}
        {releaseHistory(selected)}
        {downloadError && <p className="hub-release-error" role="alert" tabIndex={-1} ref={downloadNotice}>
          <span className="hub-alert" aria-hidden="true">!</span>
          {downloadError==='stale-release'?t('This release could not be verified in the current Hub catalog.'):updateError(downloadError)}
        </p>}
        {!!localBuilds.length && <div className="hub-local-builds">
          <strong>{t('Local library')} · {selected.row.subject??selected.row.id}</strong>
          {localBuilds.map(build=>
            <Button key={build.digest} title={build.digest} onClick={()=>library(build,check?.phase==='done'?check.scope:undefined)}>
              {selected.row.subject?build.hubId??'RTW':build.name} · {build.version&&build.version+' · '}{build.digest.slice(7,19)}
            </Button>)}
        </div>}
        <footer>{stats(selected)}{selected.compatible&&action(selected,true)}</footer>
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
        {destinationEntry?.platformMismatch ? <div role="status"><PlatformNotice platforms={destinationEntry.platformMismatch}/></div>
          : !destinationEntry&&<Status>{t('The saved configuration changed. Select the package again.')}</Status>}
        <footer>
          <Button onClick={()=>setDestination(null)}>{t('Cancel')}</Button>
          <Button className="primary" disabled={busy||locked||!destinationEntry?.compatible} onClick={()=>{
            setDestination(null);
            install(destination.artifact,destination.scope,destinationEntry!.row);
          }}>{t('Continue')}</Button>
        </footer>
      </>}
    </Dialog>
  </section></LiveCatalog.Provider>;
}
