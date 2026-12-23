import { useEffect, useRef, useState } from 'react';
import type { Client, AssetRef } from '@rintawa/bridge';
import { DomainClient, observeResource } from '@rintawa/domain';
import { Status } from '@rintawa/ui';
import { viewContributions, type ViewContribution } from '@rintawa/ui/contributions';
import { sceneBackground, sceneActors, sceneMembers, type SceneActor } from './scene-background';
import { t } from './i18n';

export function useSceneTools(client: Client|null) {
  const [items,setItems]=useState<ViewContribution[]>([]);
  useEffect(()=>{
    if(!client)return;
    const watch=observeResource({client,read:signal=>viewContributions(client,'rintawa/chat/scenes/v1','title',signal),
      apply:next=>setItems(next.items),failed:()=>setItems([])});
    return ()=>watch.close();
  },[client]);
  return items;
}

export function useScenePreview(client:Client|null, id:string|null, background:boolean){
  const [preview,setPreview]=useState<{id:string;art:AssetRef|null;faces:string[];actors:SceneActor[]}>();
  useEffect(()=>{
    if(!client||!id)return;
    const scenes=new DomainClient(client,'rintawa/scenes/v2');
    const atlas=new DomainClient(client,'rintawa/world-atlas/v1');
    const characters=new DomainClient(client,'rintawa/character/v2');
    const watch=observeResource({client,points:['rintawa/scenes/changed/v2','rintawa/world-atlas/changed/v1','rintawa/character/changed/v2'],
      read:async signal=>{
        const members=await sceneMembers(scenes,id,signal);
        // Optional owners may be absent independently.
        const [art,actors]=await Promise.all([
          background?sceneBackground(atlas,members,signal).catch(()=>null):null,
          sceneActors(characters,members,signal).catch(()=>[]),
        ]);
        return {id,art,actors,faces:actors.slice(0,2).map(actor=>actor.actorId)};
      },apply:setPreview,failed:()=>setPreview(undefined),interval:30000});
    return ()=>watch.close();
  },[client,id,background]);
  return client&&preview?.id===id?preview:undefined;
}

export function ScenePanel({client,item,conversationId}:{client:Client;item:ViewContribution;conversationId:string|null}){
  const slot=useRef<HTMLDivElement>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let disposed=false, mount:{close:()=>Promise<void>}|undefined;
    const fail=()=>{if(!disposed)setFailed(true)};
    setFailed(false);
    client.mountView(item.view,slot.current!,conversationId?{conversationId}:{},fail)
      .then(value=>{if(disposed)void value.close().catch(()=>{});else mount=value},fail);
    return ()=>{disposed=true;void mount?.close().catch(()=>{})};
  },[item.id,item.view.activation,conversationId,client]);
  return <>{failed&&<Status error>{t('Unavailable')}</Status>}<div className="scene-slot" ref={slot}/></>;
}
