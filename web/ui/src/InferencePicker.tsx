import {useEffect, useId, useState} from 'react';
import type {Caller, Client} from '@rintawa/bridge';
import {DomainClient, DomainError} from '@rintawa/domain';
import {Icon, Status} from './index';
import {t, useLocale} from './i18n';
import {ModelField} from './ModelField';
import type {ModelChoice} from './model-search';

export type InferenceChoice = {connectionId:string; model:string|null};
type Connection = {connectionId:string; label:string; model:string};

export async function inferenceOptions(client:Client, signal?:AbortSignal) {
  const owners=await client.request('runtime-context.selected-providers',{
    id:'rintawa.inference.text', version:2,
  }) as Caller[];
  if(owners.length!==1)throw Error('inference-unavailable');
  const domain=new DomainClient({
    query:(point,payload,abort)=>client.queryPeer(point,payload,owners[0],abort),
  },'rintawa/ai-provider/v1');
  const {connections}=await domain.request<{connections:Connection[]}>('model-options',{},signal);
  return {
    connections,
    async models(connectionId:string, abort?:AbortSignal) {
      const {models}=await domain.request<{models:ModelChoice[]}>('model-options',{connectionId},abort);
      return models;
    },
    async refreshModels(connectionId:string, signal:AbortSignal) {
      // Acquire the operation even if the picker closes during admission.
      signal.throwIfAborted();
      let operation:string;
      for(let attempt=0;;attempt++){
        try{
          ({operation}=await domain.request<{operation:string}>('model-options',{connectionId,refresh:true}));
          break;
        }catch(error){
          if(!(error instanceof DomainError)||error.code!=='probe-busy'||attempt>=4)throw error;
          await new Promise(resolve=>setTimeout(resolve,120));
          signal.throwIfAborted();
        }
      }
      try{
        const deadline=performance.now()+45000;
        while(performance.now()<deadline){
          signal.throwIfAborted();
          const result=await domain.request<{status:string;models?:ModelChoice[];reason?:string}>('status',{operation},signal);
          if(result.status==='completed'&&result.models)return result.models;
          if(result.status!=='pending')throw Error(result.reason??'inference-unavailable');
          await new Promise(resolve=>setTimeout(resolve,150));
        }
        throw Error('inference-unavailable');
      }finally{
        await domain.request('release',{operation}).catch(()=>{});
      }
    },
  };
}

/** Controlled per-consumer choice. Null follows the selected inference owner's default. */
export function InferencePicker({client,value,onChange,disabled=false}:{
  client:Client; value:InferenceChoice|null; onChange:(choice:InferenceChoice|null)=>void; disabled?:boolean;
}) {
  useLocale();
  const id=useId();
  const [revision,refresh]=useState(0);
  const [options,setOptions]=useState<Awaited<ReturnType<typeof inferenceOptions>>>();
  const [items,setItems]=useState<ModelChoice[]>([]);
  const [error,setError]=useState(false);
  const [modelError,setModelError]=useState(false);
  const [loadingModels,setLoadingModels]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setOptions(undefined);setError(false);
    void inferenceOptions(client,controller.signal).then(result=>{
      if(!controller.signal.aborted)setOptions(result);
    }).catch(()=>{if(!controller.signal.aborted)setError(true);});
    return ()=>controller.abort();
  },[client,revision]);
  const selected=options?.connections.find(c=>c.connectionId===value?.connectionId);
  useEffect(()=>{
    setItems([]);setModelError(false);setLoadingModels(false);
    if(!options||!selected)return;
    const controller=new AbortController();
    const {signal}=controller;
    const run=async()=>{
      const cached=await options.models(selected.connectionId,signal).catch(()=>[]);
      if(signal.aborted)return;
      setItems(cached);setLoadingModels(true);
      try{
        const latest=await options.refreshModels(selected.connectionId,signal);
        if(!signal.aborted)setItems(latest);
      }catch{
        if(!signal.aborted)setModelError(true);
      }finally{
        if(!signal.aborted)setLoadingModels(false);
      }
    };
    void run();
    return ()=>controller.abort();
  },[options,selected]);
  const models=selected&&!items.some(m=>m.id===selected.model)?[{id:selected.model},...items]:items;
  return <div className="rtw-inference-picker">
    <div className="ai-model-input">
      <select className="rtw-input" aria-label="AI Provider" disabled={disabled} value={value?.connectionId??''}
        onChange={e=>{
          const row=options?.connections.find(c=>c.connectionId===e.target.value);
          onChange(row?{connectionId:row.connectionId,model:row.model}:null);
        }}>
        <option value="">{t('Use the default AI model')}</option>
        {value&&!selected&&<option disabled value={value.connectionId}>{value.model||t('Unavailable')}</option>}
        {options?.connections.map(c=><option value={c.connectionId} key={c.connectionId}>{c.label} · {c.model}</option>)}
      </select>
      <button type="button" disabled={disabled} className="icon-button" aria-label={t('Reload AI providers')}
        onClick={()=>refresh(n=>n+1)}><Icon name="refresh" size={16}/></button>
    </div>
    {value&&selected&&<>
      <label htmlFor={id}>{t('Model')}</label>
      <ModelField key={selected.connectionId} id={id} value={value.model??selected.model} models={models}
        disabled={disabled} onChange={model=>onChange({...value,model})}/>
    </>}
    {loadingModels&&<Status>{t('Refreshing models…')}</Status>}
    {modelError&&<Status>{t('Could not refresh models. Check the connection in AI Provider.')}</Status>}
    {(error||options&&value&&!selected)&&<Status error>{t('Check your AI connection and model, then try again.')}</Status>}
    {!error&&options&&!options.connections.length&&<Status>{t('Add a shared connection in AI Provider.')}</Status>}
  </div>;
}
