import {useEffect,useMemo,useRef,useState} from 'react';
import type {Client} from '@rintawa/bridge';
import type {DomainClient} from '@rintawa/domain';
import {entries,readCatalog,type Listing,type Page,type Snapshot} from './hub';
import type {Artifact} from './inventory';
import type {Selection} from './scope';
import {domainRead} from './read';

type State={
  sequence:string;checking:boolean;error:string|null;
  transfer:{id:string;received:number}|null;
  outcome:{id:string;digest:string;error:string|null}|null;
};
type Input={
  client:Client|null;api:DomainClient|null;library:Map<string,Artifact>;
  selections:Selection[];refresh:()=>Promise<unknown>;
};

export function useHub({api,client,library,selections,refresh}:Input) {
  const [open,setOpen]=useState(false);
  const [snapshot,setSnapshot]=useState<Snapshot>({rows:[],platform:''});
  const [state,setState]=useState<State|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const checked=useRef(false);
  const stop=useRef<AbortController|null>(null);
  const items=useMemo(()=>entries(snapshot,library,selections),[snapshot,library,selections]);
  const count=items.filter(item=>item.update).length;
  const known=useMemo(()=>Array.from(library.values()).some(a=>a.hubId),[library]);
  useEffect(()=>()=>stop.current?.abort(),[]);
  useEffect(()=>{
    if(api && (open || known) && !checked.current){
      checked.current=true;
      void run();
    }
  },[api,open,known]);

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
      if(!current.checking && !current.transfer){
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
        if(!signal.aborted)setSnapshot(next);
      }
      setError(current.outcome?.error || current.error || '');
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
  return {open,setOpen,items,count,error,busy,state,run};
}
