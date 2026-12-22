import {useEffect,useState} from 'react';
import type {RootBridge,View} from '@rintawa/bridge';
import {Button,Status} from '@rintawa/ui';
import {grants,liveTarget,profileRequests,setGrant,type ProfileGrant} from './profile';
import {t} from './i18n';

const id=(g:ProfileGrant)=>JSON.stringify([g.scopeId,g.instanceId,g.componentId,g.artifact]);
export function ProfileAccess({bridge,views,worlds}:{bridge:RootBridge;views:View[];worlds:{worldId:string;title:string}[]}){
  const [allowed,update]=useState(grants);
  const [available,show]=useState<ProfileGrant[]>([]);
  const [error,fail]=useState('');
  useEffect(()=>{
    let active=true;
    async function collect(){
      const targets:ProfileGrant[]=[];
      const declarations=new Map<string,string[]>();
      for(const view of views){
        if(!active)return;
        try{
          const target=await liveTarget(bridge.client,view);
          if(!declarations.has(target.artifact))declarations.set(target.artifact,(await profileRequests(bridge.client,target.artifact)).components);
          if(declarations.get(target.artifact)?.includes(target.componentId))targets.push(target);
        }catch{/* Retired or unavailable components cannot acquire a grant. */}
      }
      if(active)show(targets);
    }
    void collect();
    return ()=>{active=false};
  },[bridge,views]);
  const entries=[...allowed,...available.filter(item=>!allowed.some(g=>id(g)===id(item)))];
  if(!entries.length)return null;
  return <section className="profile-access"><h3>{t('Profile access')}</h3>
    {entries.map(item=>{
      const granted=allowed.some(g=>id(g)===id(item));
      const scope=worlds.find(w=>'world:'+w.worldId===item.scopeId)?.title??(item.scopeId==='host'?t('General'):item.scopeId);
      return <div key={id(item)}><span>{item.label} · {scope}<small title={item.artifact}>{item.instanceId} / {item.componentId} · {item.artifact.slice(7,15)}</small></span>
        <Button onClick={()=>{
          try{setGrant(item,!granted);update(grants());fail('')}catch{fail(t('Could not save profile access.'))}
        }}>{t(granted?'Revoke':'Allow')}</Button></div>
    })}
    {error&&<Status error>{error}</Status>}
  </section>
}
