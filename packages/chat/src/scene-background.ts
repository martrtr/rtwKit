import type { AssetRef } from '@rintawa/bridge';
import type { DomainClient } from '@rintawa/domain';

type Page<T> = { items:T[]; next:string|null };
type Location = { id:string; archived:boolean; background?:AssetRef };
type Reader = Pick<DomainClient,'request'>;

// Preserve the owners' selection and membership order, regardless of Atlas pagination.
export async function sceneMembers(scenes:Reader, itemId:string, signal:AbortSignal) {
  const {selection}=await scenes.request<{selection:{sceneIds:string[]}|null}>('get-selection',{itemId},signal);
  const ids:string[]=[];
  for(const sceneId of selection?.sceneIds??[]){
    const {scene}=await scenes.request<{scene:{revision:string}}>('get-scene',{sceneId},signal);
    let after:string|null=null;
    do {
      const page:Page<{itemId:string}>=await scenes.request('list-members',{sceneId,expectedRevision:scene.revision,after},signal);
      ids.push(...page.items.map(member=>member.itemId));
      after=page.next;
    } while(after);
  }
  return [...new Set(ids)];
}

export type SceneActor={actorId:string;name:string};
export async function sceneActors(characters:Reader, ids:string[], signal:AbortSignal){
  const actors:SceneActor[]=[];
  for(let i=0;i<ids.length;i+=64){
    const itemIds=ids.slice(i,i+64);
    const {items}=await characters.request<{items:SceneActor[]}>('get-actors',{itemIds},signal);
    const cast=new Map(items.map(actor=>[actor.actorId,actor]));
    for(const id of itemIds){
      const actor=cast.get(id);
      if(actor)actors.push(actor);
    }
  }
  return actors;
}

export async function sceneBackground(atlas:Reader, ids:string[], signal:AbortSignal){
  if(!ids.length)return null;
  const positions=new Map(ids.map((id,index)=>[id,index]));
  let result:AssetRef|null=null, first=Infinity, after:string|null=null;
  do {
    const page:Page<Location>=await atlas.request('list-locations',after?{after}:{},signal);
    for(const place of page.items){
      const index=positions.get(place.id);
      if(index===undefined||index>=first||place.archived||!place.background)continue;
      result=place.background;
      first=index;
    }
    after=page.next;
  } while(after&&first>0);
  return result;
}
