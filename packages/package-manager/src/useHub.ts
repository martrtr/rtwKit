import {useEffect,useMemo,useRef,useState} from 'react';
import type {Client} from '@rintawa/bridge';
import type {DomainClient} from '@rintawa/domain';
import {compareReleases,entries,matchesPlatform,readCatalog,type Entry,type Listing,type Page,type Snapshot} from './hub';
import {currentSelection,type Contracts} from './dependencies';
import type {Artifact} from './inventory';
import type {Selection} from './scope';
import {cacheRead,cacheWrite} from '@rintawa/ui/cache';
import {domainRead} from './read';
import {requestHubAccess} from './hub-access';

type State={
  sequence:string;checking:boolean;counting:boolean;error:string|null;
  transfer:{id:string;digest:string;received:number}|null;
  outcome:{id:string;digest:string;historical:boolean;error:string|null}|null;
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
  const verified=useRef<{sequence:string;snapshot:Snapshot}|null>(null);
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
  useEffect(()=>{
    if(browse&&error==='permission')return client?.onPermissionsChanged(()=>void run());
  },[browse,client,error,api]);

  async function run(row?:Pick<Listing,'id'|'file'>,mode?:'allow'|'history'){
    if(!api || !client || running.current)return;
    running.current=true;
    const controller=new AbortController();
    const signal=controller.signal;
    stop.current=controller;
    setBusy(true);
    if(mode!=='allow')setError('');
    const poll=()=>domainRead<State>(api,'hub-status',{},signal);
    async function syncCatalog(current:State,force=false){
      if(current.sequence==='0'||(!force&&current.sequence===verified.current?.sequence))return;
      const next=await readCatalog(after=>domainRead<Page>(api!,'hub-page',{sequence:current.sequence,after},signal));
      if(!signal.aborted){
        verified.current={sequence:current.sequence,snapshot:next};
        setSnapshot(next);
        void cacheWrite(client!,catalogKey,new Blob([JSON.stringify(next)],{type:'application/json'}));
      }
    }
    let outcomeError='';
    try{
      if(mode==='allow'){
        await requestHubAccess(client,['http-request']);
        return;
      }
      let current=await poll();
      // Library links can use the backend's signed catalog while the network
      // refresh runs. Never promote a cached browser copy to a verified page.
      if(!browse && !row && !verified.current && current.sequence!=='0'){
        await syncCatalog(current).catch(()=>signal.throwIfAborted());
      }
      const transferring=!!current.transfer || !!row;
      const started=!current.checking && !current.transfer;
      if(started){
        current=row?await api.request<State>('download-hub',{id:row.id,digest:row.file.digest,
          ...(mode==='history'?{historical:true}:{})},signal)
          :await api.request<State>('check-hub',{},signal);
      }
      while(current.checking || current.transfer){
        setState(current);
        await new Promise(resolve=>setTimeout(resolve,350));
        signal.throwIfAborted();
        current=await poll();
      }
      signal.throwIfAborted();
      setState(current);
      // Another panel may have finished downloading the same digest after it
      // moved into history. That is never a receipt for an ordinary install.
      const outcome=row && current.outcome?.id===row.id && current.outcome.digest===row.file.digest
        && current.outcome.historical===(mode==='history')?current.outcome:null;
      const success=started && !!outcome && !outcome.error;
      outcomeError=(row?outcome:current.outcome)?.error || current.error || (mode==='history'&&!success?'download':'');
      if(transferring)await refresh();
      await syncCatalog(current,!row);
      if(!signal.aborted)setError(outcomeError);
      return !signal.aborted && success;
    }catch(failure){
      if(!signal.aborted){
        setError(outcomeError || (failure instanceof Error?failure.message:'network'));
        if(row)void refresh().catch(()=>{});
        // Another view may have refreshed the catalog before our request.
        if(row)await poll().then(async latest=>{
          if(signal.aborted)return;
          setState(latest);
          await syncCatalog(latest);
        }).catch(()=>{});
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
  async function compare(entry:Entry,scopeId:string,signal:AbortSignal){
    // Use only the displayed, authenticated backend page. The shell cache
    // cannot supply declarations, even if an id or a version happens to match.
    const source=verified.current;
    if(!api || source?.snapshot!==snapshot || !snapshot.rows.includes(entry.row))throw Error('stale-release');
    const selections=()=>domainRead<Selection[]>(api,'selections',{scopeId},signal);
    const selected=await selections();
    const results=await compareReleases(entry,selected,library,
      digest=>domainRead<Partial<Contracts>>(api,'contracts',{digest},signal),
      snapshot.rows.filter(row=>matchesPlatform(row,snapshot.platform)));
    const latest=await selections();
    const status=await domainRead<State>(api,'hub-status',{},signal);
    if(status.checking || status.error || status.sequence!==source.sequence || source!==verified.current ||
      selected.length!==latest.length || selected.some(item=>!currentSelection(item,latest)))throw Error('stale-release');
    return results;
  }
  const authenticated=verified.current?.snapshot===snapshot && verified.current.sequence===state?.sequence;
  return {detail,setDetail,items,count,error,busy,state,authenticated,run,providers,compare};
}
