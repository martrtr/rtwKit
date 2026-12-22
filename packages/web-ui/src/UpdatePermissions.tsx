import { useState } from 'react';
import { BridgeError, type Caller, type RootBridge, type View } from '@rintawa/bridge';
import { Button, Dialog, Status } from '@rintawa/ui';
import { t, useLocale } from './i18n';
import { permissionLabels, type Snapshot } from './Permissions';

type Component = {componentId:string; requested:string[]; granted:string[]};
type Previous = {instanceId:string; artifact:string; enabled:boolean};
type Item = {
  subject:string; slot:string|null; previous:Previous|null; artifact:string; version:string;
  components:Component[]; important:boolean;
};
type Grant = {componentId:string; permission:string};
type Transfer = {componentId:string; actions:Record<string,string>};
type Choice = Grant & {id:string};
type ReviewItem = Item & {choices:Choice[]; transfers:Transfer[]};
export type UpdateReview = {scopeId:string; title:string; items:ReviewItem[]; decide:(value:boolean)=>void};
const digest = /^sha256:[0-9a-f]{64}$/;
const identifier = /^[a-zA-Z0-9._-]{1,160}$/;
const id = (v:unknown):v is string=>typeof v==='string' && identifier.test(v);
const hash = (v:unknown):v is string=>typeof v==='string' && digest.test(v);

function valid(item:Item) {
  return !!item && id(item.subject) && (item.slot===null || id(item.slot)) && hash(item.artifact)
    && (item.previous===null || (item.previous && id(item.previous.instanceId)
      && hash(item.previous.artifact) && typeof item.previous.enabled==='boolean'))
    && typeof item.version==='string' && item.version.length<=128 && typeof item.important==='boolean'
    && Array.isArray(item.components) && item.components.length<=64
    && item.components.every(c=>c && id(c.componentId)
      && [c.requested,c.granted].every(list=>Array.isArray(list) && list.length<=64 && list.every(id) && new Set(list).size===list.length))
    && new Set(item.components.map(c=>c.componentId)).size===item.components.length;
}

async function snapshot(bridge:RootBridge, instanceId:string, componentId:string) {
  return await bridge.client.request('runtime-policy.live-component',{scopeId:'host',instanceId,componentId}) as Snapshot;
}

export async function inspectUpdate(bridge:RootBridge, source:View, args:Record<string,unknown>) {
  const {scopeId,items}=args;
  if (source.worldId || typeof scopeId!=='string' || !Array.isArray(items) || !items.length
    || items.length>64 || !items.every(valid)) throw new BridgeError('invalid-request','not-started');
  async function selected(id:string){
    const owners = await bridge.client.request('runtime-context.selected-providers',{id,version:1}) as Caller[];
    return owners.length===1 && owners[0].instanceId===source.restoreKey.instanceId;
  }
  if (!await selected('rintawa.packages') && !await selected('rintawa.development'))
    throw new BridgeError('permission-denied','not-started');
  let title=t('General');
  if(scopeId!=='host'){
    const worlds=await bridge.client.request('world-sessions.list-worlds') as {worldId:string;title:string;active:boolean;pendingActive:boolean|null}[];
    const world=worlds.find(w=>'world:'+w.worldId===scopeId);
    if(!world || world.active || world.pendingActive!=null)throw new BridgeError('rejected','not-started');
    title=world.title+' · '+world.worldId;
  }
  const reviewed:ReviewItem[]=[];
  for(const item of items as Item[]){
    const choices:Choice[]=[],transfers:Transfer[]=[];
    for(const {componentId,requested,granted} of item.components){
      for(const permission of requested){
        if(!granted.includes(permission))choices.push({componentId,permission,id:[reviewed.length,componentId,permission].join('/')});
      }
      if(scopeId!=='host' || !item.previous?.enabled || item.previous.artifact===item.artifact || !requested.includes('native-action'))continue;
      const current=await snapshot(bridge,item.previous.instanceId,componentId).catch(error=>{
        // A new component may have no live predecessor. Never treat an
        // unreadable existing grant as an empty list of approved actions.
        if(!granted.includes('native-action') && error instanceof BridgeError && ['not-found','rejected'].includes(error.code))return null;
        throw error;
      });
      if(current && current.target.artifact!==item.previous.artifact)throw new BridgeError('rejected','not-started');
      if(current?.nativeActions && Object.keys(current.nativeActions).length)transfers.push({componentId,actions:current.nativeActions});
    }
    reviewed.push({...item,choices,transfers});
  }
  return {scopeId,title,items:reviewed};
}

// Native bindings remain a separate decision against the new live principal.
async function transferActions(bridge:RootBridge, items:ReviewItem[]) {
  const deadline=Date.now()+30000;
  for(const {previous,artifact,transfers} of items){
    if(!previous)continue;
    for(const {componentId,actions} of transfers){
      let live:Snapshot|null=null;
      while(Date.now()<deadline){
        live=await snapshot(bridge,previous.instanceId,componentId).catch(error=>{
          if(error instanceof BridgeError && ['unavailable','rejected','not-found','limit-exceeded'].includes(error.code))return null;
          throw error;
        });
        if(live && live.target.artifact!==previous.artifact)break;
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      if(!live || live.target.artifact!==artifact)throw Error('stale activation');
      try {
        await bridge.client.request('runtime-policy.apply-live-change',{change:{
          target:live.target,previousArtifact:previous.artifact,nativeActions:actions,
        }});
      } catch (error) {
        if(!(error instanceof BridgeError) || error.outcome!=='unknown')throw error;
        // A lost reply must not replay a write against a different activation.
        const current=await snapshot(bridge,previous.instanceId,componentId);
        if(current.target.artifact!==artifact || current.target.activation!==live.target.activation ||
          !Object.keys(actions).every(name=>Object.hasOwn(current.nativeActions??{},name)))throw error;
      }
    }
  }
}

export function UpdatePermissions({bridge,review,failed}:{bridge:RootBridge;review:UpdateReview;failed:()=>void}) {
  useLocale();
  const {scopeId,title,items,decide}=review;
  const [keep,setKeep]=useState(true);
  const [saving,setSaving]=useState(false);
  const [selected,setSelected]=useState(new Set<string>());
  const extras=items.flatMap(item=>item.choices);
  const hasActions=items.some(i=>i.transfers.length);
  const install=items.some(item=>!item.previous);
  const repair=items.every(i=>i.previous?.artifact===i.artifact);
  const missingTask=items.some(i=>i.previous?.enabled!==false && i.choices.some(c=>c.permission==='background-task' && !selected.has(c.id)));
  const missingNative=keep && items.some(item=>item.choices.some(choice=>
    choice.permission==='native-action' && !selected.has(choice.id) &&
    item.transfers.some(transfer=>transfer.componentId===choice.componentId)));
  const action=install?'Install':repair?'Allow selected':'Switch version';
  const confirm=async()=>{
    if(saving || missingTask || missingNative)return;
    setSaving(true);
    const selections=items.map(({subject,slot,previous,artifact,choices})=>({
      subject,slot,previous,artifact,
      grants:choices.filter(c=>selected.has(c.id)).map(({componentId,permission})=>({componentId,permission})),
    }));
    try{
      if(repair && scopeId==='host' && items.length===1){
        const {previous,artifact,grants}=selections[0];
        const live=previous?.enabled && await snapshot(bridge,previous.instanceId,grants[0].componentId).catch(error=>{
          if(error instanceof BridgeError && ['not-found','rejected'].includes(error.code))return null;
          throw error;
        });
        if(live && live.target.artifact===artifact){
          for(const componentId of new Set(grants.map(g=>g.componentId))){
            const current=await snapshot(bridge,previous.instanceId,componentId);
            if(current.target.artifact!==artifact)throw Error('stale activation');
            const grantRuntime=grants.filter(g=>g.componentId===componentId).map(g=>g.permission);
            await bridge.client.request('runtime-policy.apply-live-change',{change:{target:current.target,delta:{grantRuntime}}});
          }
          decide(true);
          return;
        }
      }
      const handle=await bridge.client.request('runtime-policy.begin-selection',{change:{scopeId,selections}});
      const deadline=Date.now()+60000;
      while(!await bridge.client.request('runtime-policy.poll-selection',{handle})){
        if(Date.now()>=deadline)throw Error('selection timeout');
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      if(keep && hasActions)await transferActions(bridge,items);
      decide(true);
    }catch{failed();decide(false);}
  };
  const cancel=()=>{if(!saving)decide(false);};
  return <Dialog open title={t(install?'Install extension':repair?'Allow access':'Switch version')} onClose={cancel}>
    <div className="update-consent">
      <strong>{title}</strong>
      {items.some(i=>i.important) && <Status>{t('This can immediately interrupt Rintawa or make its browser interface unavailable. Recovery may require the CLI.')}</Status>}
      {extras.length>0 && <label className="permission-choice"><input type="checkbox" disabled={saving} checked={selected.size===extras.length}
        onChange={e=>setSelected(new Set(e.target.checked?extras.map(c=>c.id):[]))}/>{t('Allow all additional permissions')}</label>}
      {missingTask && <Status>{t('Allow background work to start these components.')}</Status>}
      {missingNative && <Status>{t('Select native-action to keep approved actions.')}</Status>}
      {items.map(({subject,slot,version,previous,artifact,components,choices,transfers},index)=><section key={index}>
        <strong>{subject}{slot && ' · '+slot} · {version}</strong>
        <div className="permission-artifact">{previous && previous.artifact!==artifact && <><code title={previous.artifact}>{previous.artifact.slice(7,19)}</code> → </>}<code title={artifact}>{artifact.slice(7,19)}</code></div>
        <details><summary>{t('Requested runtime access')}</summary>
          {components.map(c=><p key={c.componentId}>{c.componentId} · {c.requested.join(', ')}</p>)}
        </details>
        {choices.map(({permission,componentId,id})=><label key={id} className="permission-choice">
          <input type="checkbox" disabled={saving} checked={selected.has(id)} onChange={e=>{
            const next=new Set(selected);
            if(e.target.checked)next.add(id);else next.delete(id);
            setSelected(next);
          }}/><span>{t(permissionLabels[permission]??permission)}<code>{componentId}/{permission}</code></span></label>)}
        {transfers.flatMap(({componentId,actions})=>Object.keys(actions).map(name=><div key={componentId+'/'+name}>
          {name==='rintawa.application.replace' && <strong>{t('Update Core and the launcher')}</strong>}
          <code>{componentId} · {name}</code>
        </div>))}
      </section>)}
    </div>
    <footer>
      {hasActions && <label className="permission-choice"><input type="checkbox" disabled={saving} checked={keep} onChange={e=>setKeep(e.target.checked)}/>{t('Keep permissions')}</label>}
      <Button disabled={saving} onClick={cancel}>{t('Cancel')}</Button>
      <Button className="primary" disabled={saving || missingTask || missingNative || (repair && !selected.size)} onClick={()=>void confirm()}>{t(action)}</Button>
    </footer>
  </Dialog>;
}
