import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {RootBridge,ViewState} from '@rintawa/bridge';
import {Icon,Status,userError} from '@rintawa/ui';
import {contributionLabel,type ViewContribution} from '@rintawa/ui/contributions';
import {templateMetadata} from '@rintawa/ui/packages';
import {Surface} from './Surface';
import {t} from './i18n';

import {claimTemplateOutcome,templateCatalogReader,templateChoices,type Template,type TemplateDownload} from './world-creation';
type Offer=Omit<Template,'invalidReason'> & {send:(value:ViewState)=>void};
const sourceState={presentedAs:'source',content:'rintawa.world-template@1'};

export function TemplatePicker({bridge,sources,templates,disabled,update,choose}:{
  bridge:RootBridge;sources:ViewContribution[];templates:Template[];disabled:boolean;
  update:(catalog:Template[])=>void;
  choose:(digest:string,catalog:Template[])=>void;
}){
  const buffers=useRef(new Map<string,Map<string,Offer>>());
  const [catalogs,setCatalogs]=useState(new Map<string,Offer[]>());
  const [pending,setPending]=useState('');
  const [problem,setProblem]=useState('');
  const [sourceProblem,setSourceProblem]=useState('');
  const [requestedDigest,setRequestedDigest]=useState<string>();
  const [retrying,setRetrying]=useState(false);
  const [attempt,retry]=useState(0);
  const sourceIds=JSON.stringify(sources.map(s=>[s.id,s.view.activation]));
  const request=useRef<TemplateDownload|null>(null);
  const catalog=useMemo(()=>templateCatalogReader(signal=>templateMetadata<Template[]>(bridge.client,'catalog',signal)),[bridge]);
  useLayoutEffect(()=>{
    setPending('');setRetrying(false);
    if(!disabled){
      setProblem('');
      void catalog.refresh(update,error=>setProblem(userError(error)));
    }
    return ()=>{request.current=null;catalog.cancel();};
  },[catalog,disabled,update]);
  useEffect(()=>{
    if(!pending&&sources.every(s=>catalogs.has(s.id)))return;
    const timer=setTimeout(()=>{
      if(request.current?.reading)catalog.cancel();
      request.current=null;
      if(pending)setProblem(t('Download failed'));
      else setSourceProblem(t('View unavailable'));
      setPending('');
    },pending?120000:25000);
    return ()=>clearTimeout(timer);
  },[pending,attempt,catalogs,sourceIds,catalog]);
  function receive(source:string,message:ViewState,send:Offer['send']){
    const {event,digest,name,description}=message;
    if(event==='begin'){buffers.current.set(source,new Map());return;}
    const buffer=buffers.current.get(source);
    if(event==='item'&&buffer&&buffer.size<10000&&/^sha256:[0-9a-f]{64}$/.test(digest)&&name?.trim()){
      buffer.set(digest,{digest,name,description:description||'',send});return;
    }
    if(event==='end'&&buffer){
      buffers.current.delete(source);
      if(!request.current&&!message.error)setSourceProblem('');
      setCatalogs(previous=>new Map(previous).set(source,[...buffer.values()]));
      if(message.error&&!buffer.size)setSourceProblem(t('View unavailable'));
      return;
    }
    const active=request.current;
    if(!active||!claimTemplateOutcome(active,source,digest,event))return;
    // An extension's completion message never authorizes creation or permissions.
    void catalog.refresh(rows=>{
      const row=rows.find(item=>item.digest===active.digest);
      if(row&&!row.invalidReason){choose(row.digest,rows);return;}
      update(rows);
      if(!row)setProblem(t('Download failed'));
    },error=>setProblem(userError(error))).finally(()=>{
      if(request.current===active){request.current=null;setPending('');}
    });
  }
  const offers=sources.flatMap(source=>(catalogs.get(source.id)??[]).map(offer=>({
    ...offer,invalidReason:null,download:()=>{
      if(request.current)return;
      setProblem('');setSourceProblem('');setRequestedDigest(offer.digest);setPending(offer.digest);
      request.current={source:source.id,digest:offer.digest,reading:false};
      offer.send({action:'download',digest:offer.digest});
    }
  })));
  const {options,duplicates}=templateChoices(templates,offers,requestedDigest);
  const error=problem||sourceProblem;
  return <>
    <div hidden inert>{sources.map(source=><Surface key={JSON.stringify([source.id,source.view.activation,attempt])} bridge={bridge} label={contributionLabel(source)}
      view={source.view} state={sourceState} onMessage={(message,send)=>void receive(source.id,message,send)}/>)}</div>
    {options.map(row=><button key={row.digest} className="orbit-row"
      data-template={row.download?undefined:row.digest} data-download={row.download?row.digest:undefined}
      disabled={disabled||!!pending||retrying||!!row.invalidReason} onClick={row.download??(()=>choose(row.digest,templates))}>
      <span className="orbit-tile"><Icon name="bookOpenText"/></span>
      <span><b>{row.name}{duplicates.has(row.name)&&' · '+row.digest.slice(7,15)}</b>
        {pending===row.digest?<progress aria-label={t('Download .rtw')}/>:<small>{row.invalidReason==='Required exact Host runtime is not installed or enabled'
          ?t('Open this template in Packages to check the required extensions.')
          :row.invalidReason||row.description||t('Template')}</small>}
      </span><Icon name={row.download?'download':'chevronRight'} size={20}/>
    </button>)}
    {!error&&sources.some(source=>!catalogs.has(source.id))&&<progress className="template-loading" aria-label={t('From a template')}/>}
    {error&&<Status error>{error}</Status>}
    {(error||retrying||options.some(row=>row.invalidReason))&&<button className="orbit-row" disabled={disabled||!!pending||retrying} onClick={()=>{
      if(error){buffers.current.clear();setCatalogs(new Map());retry(n=>n+1);}
      setProblem('');setSourceProblem('');
      setRetrying(true);
      void catalog.refresh(rows=>{update(rows);setRetrying(false);},error=>{setProblem(userError(error));setRetrying(false);});
    }}>{t('Retry reads')}</button>}
  </>;
}
