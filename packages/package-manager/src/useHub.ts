import {useEffect,useMemo,useRef,useState} from 'react';
import type {Client} from '@rintawa/bridge';
import type {DomainClient} from '@rintawa/domain';
import {entries,matchesPlatform,readCatalog,type Listing,type Page,type Snapshot} from './hub';
import type {Artifact} from './inventory';
import type {Selection} from './scope';
import {cacheRead,cacheWrite} from '@rintawa/ui/cache';
import {domainRead} from './read';

type State={
  sequence:string;checking:boolean;counting:boolean;error:string|null;
  transfer:{id:string;received:number}|null;
  outcome:{id:string;digest:string;error:string|null}|null;
};
type Input={
  client:Client|null;api:DomainClient|null;library:Map<string,Artifact>;
  selections:Selection[];refresh:()=>Promise<unknown>;browse:boolean;
};

export function useHub({api,client,library,selections,refresh,browse}:Input) {
  const [detail,setDetail]=useState<string|null>(null);
  const [snapshot,setSnapshot]=useState<Snapshot>({rows:[],platform:''});
  const [state,setState]=useState<State|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const catalogKey='hub/catalog-v1';
  useEffect(()=>{
    if(!client||!browse)return;
    let mounted=true;
    // Cached descriptions are display-only. Downloads still require a matching
    // id and digest in the backend's authenticated catalog.
    void cacheRead(client,catalogKey).then(async blob=>{
      if(!blob)return;
      const saved:Snapshot=JSON.parse(await blob.text());
      if(mounted&&Array.isArray(saved.rows))setSnapshot(live=>live.rows.length?live:saved);
    }).catch(()=>{});
    return ()=>{mounted=false};
  },[client,browse]);
  const running=useRef(false);
  const checked=useRef(false);
  const stop=useRef<AbortController|null>(null);
  const items=useMemo(()=>entries(snapshot,library,selections),[snapshot,library,selections]);
  const count=items.filter(item=>item.update).length;
  const known=useMemo(()=>Array.from(library.values()).some(a=>a.hubId),[library]);
  useEffect(()=>()=>stop.current?.abort(),[]);
  useEffect(()=>{
    if(api && (browse || known) && !checked.current){
      checked.current=true;
      void run();
    }
  },[api,browse,known]);

  async function run(row?:Listing,allow=false){
    if(!api || !client || running.current)return;
    running.current=true;
    const controller=new AbortController();
    const signal=controller.signal;
    stop.current=controller;
    setBusy(true);setError('');
    try{
      if(allow)await client.request('ui.request-permissions',{
        componentId:'backend',runtime:['http-request'],reuseAcrossScopes:false,httpOrigins:[],secretRead:[],
      });
      const poll=()=>domainRead<State>(api,'hub-status',{},signal);
      let current=await poll();
      const transferring=!!current.transfer || !!row;
      const started=!current.checking && !current.transfer;
      if(started){
        current=row?await api.request<State>('download-hub',{id:row.id,digest:row.file.digest},signal)
          :await api.request<State>('check-hub',{},signal);
      }
      while(current.checking || current.transfer){
        setState(current);
        await new Promise(resolve=>setTimeout(resolve,350));
        signal.throwIfAborted();
        current=await poll();
      }
      setState(current);
      if(transferring)await refresh();
      if(current.sequence!=='0' && (!row || !snapshot.rows.length)){
        const next=await readCatalog(after=>domainRead<Page>(api,'hub-page',{sequence:current.sequence,after},signal));
        if(!signal.aborted){
          setSnapshot(next);
          void cacheWrite(client,catalogKey,new Blob([JSON.stringify(next)],{type:'application/json'}));
        }
      }
      setError(current.outcome?.error || current.error || '');
      return !signal.aborted && started && row && current.outcome?.id===row.id
        && current.outcome.digest===row.file.digest && !current.outcome.error;
    }catch(failure){
      if(!signal.aborted){
        setError(failure instanceof Error?failure.message:'network');
        if(row)void refresh().catch(()=>{});
      }
    }finally{
      running.current=false;
      if(!signal.aborted)setBusy(false);
    }
  }
  async function providers(){
    if(!api)return null;
    const status=()=>domainRead<State>(api,'hub-status');
    let current=await status();
    if(current.sequence==='0' && !current.checking){
      await run();
      current=await status();
    }
    const deadline=Date.now()+5000;
    while((current.checking || current.counting) && Date.now()<deadline){
      await new Promise(resolve=>setTimeout(resolve,250));
      current=await status();
    }
    if(current.sequence==='0')return null;
    const next=await readCatalog(after=>domainRead<Page>(api,'hub-page',{sequence:current.sequence,after}));
    return next.rows.filter(row=>matchesPlatform(row,next.platform));
  }
  return {detail,setDetail,items,count,error,busy,state,run,providers};
}
