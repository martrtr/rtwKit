import {useEffect,useRef,useState} from 'react';
import type {RootBridge,ViewState} from '@rintawa/bridge';
import {Icon,Status,userError} from '@rintawa/ui';
import {contributionLabel,type ViewContribution} from '@rintawa/ui/contributions';
import {templateMetadata} from '@rintawa/ui/packages';
import {Surface} from './Surface';
import {t} from './i18n';

import {templateChoices,type Template} from './world-creation';
type Offer=Omit<Template,'invalidReason'> & {send:(value:ViewState)=>void};
const sourceState={presentedAs:'source',content:'rintawa.world-template@1'};

export function TemplatePicker({bridge,sources,templates,disabled,choose}:{
  bridge:RootBridge;sources:ViewContribution[];templates:Template[];disabled:boolean;
  choose:(digest:string,catalog:Template[])=>void;
}){
  const buffers=useRef(new Map<string,Map<string,Offer>>());
  const [catalogs,setCatalogs]=useState(new Map<string,Offer[]>());
  const [pending,setPending]=useState('');
  const [problem,setProblem]=useState('');
  const [attempt,retry]=useState(0);
  const sourceIds=JSON.stringify(sources.map(s=>[s.id,s.view.activation]));
  const request=useRef<{source:string;digest:string;abort:AbortController} | null>(null);
  useEffect(()=>()=>request.current?.abort.abort(),[]);
  useEffect(()=>{
    if(!pending&&sources.every(s=>catalogs.has(s.id)))return;
    const timer=setTimeout(()=>{
      request.current?.abort.abort();request.current=null;
      setProblem(t('View unavailable'));setPending('');
    },pending?120000:25000);
    return ()=>clearTimeout(timer);
  },[pending,attempt,catalogs,sourceIds]);
  async function receive(source:string,message:ViewState,send:Offer['send']){
    const {event,digest,name,description}=message;
    if(event==='begin'){buffers.current.set(source,new Map());return;}
    const buffer=buffers.current.get(source);
    if(event==='item'&&buffer&&buffer.size<10000&&/^sha256:[0-9a-f]{64}$/.test(digest)&&name?.trim()){
      buffer.set(digest,{digest,name,description:description||'',send});return;
    }
    if(event==='end'&&buffer){
      buffers.current.delete(source);
      if(!request.current&&!message.error)setProblem('');
      setCatalogs(previous=>new Map(previous).set(source,[...buffer.values()]));
      if(message.error&&!buffer.size)setProblem(t('View unavailable'));
      return;
    }
    const active=request.current;
    if(!active||source!==active.source||digest!==active.digest||!['installed','failed'].includes(event))return;
    const {signal}=active.abort;
    try{
      // An extension's completion message never authorizes creation or permissions.
      const catalog=await templateMetadata<Template[]>(bridge.client,'catalog',signal);
      const row=catalog.find(item=>item.digest===digest);
      if(!signal.aborted){
        if(row&&!row.invalidReason)choose(digest,catalog);
        else setProblem(row?.invalidReason||t('Download failed'));
      }
    }catch(error){if(!signal.aborted)setProblem(userError(error));}
    finally{if(request.current===active){request.current=null;setPending('');}}
  }
  const offers=sources.flatMap(source=>(catalogs.get(source.id)??[]).map(offer=>({
    ...offer,invalidReason:null,download:()=>{
      if(request.current)return;
      setProblem('');setPending(offer.digest);
      request.current={source:source.id,digest:offer.digest,abort:new AbortController()};
      offer.send({action:'download',digest:offer.digest});
    }
  })));
  const {options,duplicates}=templateChoices(templates,offers);
  return <>
    <div hidden inert>{sources.map(source=><Surface key={JSON.stringify([source.id,source.view.activation,attempt])} bridge={bridge} label={contributionLabel(source)}
      view={source.view} state={sourceState} onMessage={(message,send)=>void receive(source.id,message,send)}/>)}</div>
    {options.map(row=><button key={row.digest} className="orbit-row"
      data-template={row.download?undefined:row.digest} data-download={row.download?row.digest:undefined}
      disabled={disabled||!!pending||!!row.invalidReason} onClick={row.download??(()=>choose(row.digest,templates))}>
      <span className="orbit-tile"><Icon name="bookOpenText"/></span>
      <span><b>{row.name}{duplicates.has(row.name)&&' · '+row.digest.slice(7,15)}</b>
        {pending===row.digest?<progress aria-label={t('Download .rtw')}/>:<small>{row.invalidReason||row.description||t('Template')}</small>}
      </span><Icon name={row.download?'download':'chevronRight'} size={20}/>
    </button>)}
    {!problem&&sources.some(source=>!catalogs.has(source.id))&&<progress className="template-loading" aria-label={t('From a template')}/>}
    {problem&&<><Status error>{problem}</Status><button className="orbit-row" disabled={!!pending} onClick={()=>{
      buffers.current.clear();setCatalogs(new Map());setProblem('');retry(n=>n+1);
    }}>{t('Retry reads')}</button></>}
  </>;
}
