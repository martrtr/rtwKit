import { t } from '@rintawa/ui/i18n';
import {useEffect, useState} from 'react';
import type {Client} from '@rintawa/bridge';
import {discover, search, type Catalog, type Item} from '@rintawa/ui/catalogs';

export function TargetPicker({client, select, excluded}: {
  client: Client; select:(id:string)=>void; excluded:string[];
}) {
  const [catalogs,setCatalogs]=useState<Catalog[]>([]);
  const [key,setKey]=useState('');
  const [query,setQuery]=useState('');
  const [after,setAfter]=useState<string|null>(null);
  const [page,setPage]=useState<{items:Item[];next:string|null}>({items:[],next:null});
  const [error,setError]=useState('');
  const [chosen,setChosen]=useState('');
  useEffect(()=>{
    const stop=new AbortController();
    discover(client,stop.signal).then(result=>{
      if(!stop.signal.aborted)setCatalogs(result.items);
    }).catch(e=>{if(!stop.signal.aborted)setError(String(e));});
    return ()=>stop.abort();
  },[client]);
  const catalog=catalogs.find(c=>c.key===key)??catalogs[0];
  useEffect(()=>{
    if(!catalog)return;
    const stop=new AbortController();
    setPage({items:[],next:null});
    const timer=setTimeout(()=>{search(client,catalog,query,after,stop.signal).then(result=>{
      if(!stop.signal.aborted){setPage(result);setError('');}
    }).catch(e=>{if(!stop.signal.aborted)setError(String(e));});},180);
    return ()=>{clearTimeout(timer);stop.abort();};
  },[client,catalog,query,after]);
  return <div className="target-picker">
    <label>{t('Catalog')}<select value={catalog?.key??''} onChange={e=>{setKey(e.target.value);setAfter(null);}}>{catalogs.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
    <label>{t('Find a character or object')}<input value={query} onChange={e=>{setQuery(e.target.value);setAfter(null);}}/></label>
    <div className="target-results">{page.items.filter(row=>!excluded.includes(row.itemId)).map(row=><button type="button" key={row.itemId} onClick={()=>{select(row.itemId);setChosen(row.label);}}>{row.label} <small>{row.detail}</small></button>)}</div>
    {page.next&&<button type="button" onClick={()=>setAfter(page.next)}>{t('More results')}</button>}
    {chosen&&<strong>{t('Selected · {name}', {name:chosen})}</strong>}{error&&<small role="status">{error}</small>}
  </div>;
}
