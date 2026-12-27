import {useEffect,useState} from 'react';
import type {Client} from '@rintawa/bridge';
import {readRoleplayRoles,type RoleplayRoles} from '@rintawa/domain';
import {Icon,Status} from './index';
import {discover,search,type Item} from './catalogs';

/** Only edit ids presented by a live catalog. Other memberships stay untouched. */
export function SceneFields({client,members,change,disabled,t,narratorToggle}:{
  narratorToggle?:{checked:boolean;change:(checked:boolean)=>void};
  client:Client;members:string[];change:(ids:string[])=>void;disabled:boolean;t:(s:string)=>string
}){
  const [query,filter]=useState('');
  const [roles,setRoles]=useState<RoleplayRoles|null>(null);
  const [data,setData]=useState<{characters?:Item[];locations?:Item[]}>({});
  const [error,setError]=useState('');
  useEffect(()=>{
    const abort=new AbortController(),signal=abort.signal;
    async function load(){
      const [catalogs,cast]=await Promise.all([discover(client,signal),readRoleplayRoles(client,signal).catch(()=>null)]);
      if(signal.aborted)return;
      setRoles(cast);
      for(const id of ['locations','characters'] as const){
        const available=catalogs.items.filter(c=>c.id===id);
        if(!available.length)continue;
        const items=new Map<string,Item>();
        for(const catalog of available){
          const seen=new Set<string>();
          let after:string|null=null;
          do{
            const page=await search(client,catalog,'',after,signal);
            if(signal.aborted)return;
            for(const item of page.items)items.set(item.itemId,item);
            after=page.next;
            if(after&&seen.has(after))throw Error('Invalid catalog cursor');
            if(after)seen.add(after);
          }while(after);
        }
        setData(old=>({...old,[id]:[...items.values()]}));
      }
    }
    void load().catch(e=>{if(!signal.aborted)setError(e.message)});
    return ()=>abort.abort();
  },[client]);
  const people=data.characters?.filter(c=>c.itemId!==roles?.playerId&&c.itemId!==roles?.narratorId);
  const narratorName=data.characters?.find(p=>p.itemId===roles?.narratorId)?.label;
  const locations=data.locations?.filter(p=>members.includes(p.itemId))??[];
  return <>
    {data.locations&&<label className="scene-field">{t('Location')}
      <select disabled={disabled} value={locations[0]?.itemId??''} onChange={e=>{
        const other=members.filter(id=>!locations.some(p=>p.itemId===id));
        change(e.target.value?[...other,e.target.value]:other);
      }}>
        <option value="">{t('No location')}</option>
        {data.locations.map(p=><option key={p.itemId} value={p.itemId}>{p.label}</option>)}
      </select>
    </label>}
    {people&&<div className="manage-stack scene-cast">
      <h3>{t('Participants')}</h3>
      {people.length>6&&<label className="manage-search"><Icon name="search"/><input type="search" placeholder={t('Find a character')} aria-label={t('Find a character')}
        value={query} onChange={e=>filter(e.currentTarget.value)}/></label>}
      <div className="orbit-group">
        {roles&&<label className="orbit-row">
          <span><b>{t('Narrator')}</b>{narratorName&&narratorName!==t('Narrator')&&<small>{narratorName}</small>}</span>
          <input type="checkbox" className="manage-switch" disabled={disabled}
            checked={narratorToggle?.checked??members.includes(roles.narratorId)}
            onChange={e=>narratorToggle?narratorToggle.change(e.target.checked):change(e.target.checked?[...members,roles.narratorId]:members.filter(id=>id!==roles.narratorId))}/>
        </label>}
        {people.filter(p=>people.length<=6||p.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(p=>
          <label className="orbit-row" key={p.itemId}>
            <span>{p.label}</span>
            <input type="checkbox" className="manage-switch" disabled={disabled} checked={members.includes(p.itemId)}
              onChange={e=>change(e.target.checked?[...members,p.itemId]:members.filter(id=>id!==p.itemId))}/>
          </label>)}
      </div>
    </div>}
    {error&&<Status error>{t(error)}</Status>}
  </>;
}
