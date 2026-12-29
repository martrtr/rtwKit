import { profileRequests, grantInstalled, grants } from './profile';
import { useState } from 'react';
import { BridgeError, type Caller, type RootBridge, type View } from '@rintawa/bridge';
import { Button, Dialog, Icon, Status } from '@rintawa/ui';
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
type Choice = Grant & {id:string; local?:boolean; checked?:boolean};
type ReviewItem = Item & {choices:Choice[]; transfers:Transfer[]};
type Group = {scopeId:string; title:string; items:ReviewItem[]};
type World = {worldId:string;title:string;active:boolean;pendingActive:boolean|null};
type Launcher = {selected:string;approved:[string,string][]};
export type UpdateReview = {groups:Group[]; restart:boolean; launcher:string|null; skipped:string[]; onCheckFailed:()=>void; begin:()=>boolean; decide:(value:boolean)=>void};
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
  const grouped = 'groups' in args;
  const input = grouped ? args.groups : [args];
  const restart = grouped && args.restart === true;
  const skipped = grouped ? args.skipped ?? [] : [];
  if (source.worldId !== null || !Array.isArray(input) || (!input.length && !restart)
    || !Array.isArray(skipped) || skipped.some(x=>typeof x!=='string'||x.length>768))
    throw new BridgeError('invalid-request','not-started');
  async function selected(id:string){
    // A scope can have either owner installed independently. An undefined
    // contract is rejected by the Host and grants no authority.
    const owners = await bridge.client.request('runtime-context.selected-providers',{id,version:1}).catch(error=>{
      if(error instanceof BridgeError && error.code==='rejected')return [];
      throw error;
    }) as Caller[];
    return owners.length===1 && owners[0].instanceId===source.restoreKey.instanceId;
  }
  if (!await selected('rintawa.packages') && !await selected('rintawa.development'))
    throw new BridgeError('permission-denied','not-started');
  const worlds = input.some(g=>g?.scopeId!=='host') ? await listWorlds(bridge) : [];
  const groups:Group[]=[];
  for(const group of input){
    if(!group || typeof group.scopeId!=='string' || groups.some(g=>g.scopeId===group.scopeId)
      || !Array.isArray(group.items) || !group.items.length || group.items.length>64 || !group.items.every(valid)
      || (grouped && group.items.some((item:Item)=>!item.previous || item.previous.artifact===item.artifact)))
      throw new BridgeError('invalid-request','not-started');
    groups.push(await inspectGroup(bridge,group,worlds,restart));
  }
  groups.sort((a,b)=>Number(a.scopeId==='host')-Number(b.scopeId==='host'));
  const settings = restart ? await bridge.client.request('ui.launcher.settings') as Launcher|null : null;
  if(settings && !settings.approved.some(([id])=>id===settings.selected))
    throw new BridgeError('rejected','not-started');
  return {groups,restart,launcher:settings?.selected??null,skipped:skipped as string[]};
}

const listWorlds=(bridge:RootBridge)=>bridge.client.request('world-sessions.list-worlds') as Promise<World[]>;
async function stopWorlds(bridge:RootBridge) {
  const deadline=Date.now()+30000;
  const stopping=new Set<string>();
  for(;;){
    const worlds=await listWorlds(bridge);
    if(worlds.every(w=>!w.active && w.pendingActive==null))return;
    if(Date.now()>=deadline)throw Error('world stop timeout');
    for(const {worldId,active,pendingActive} of worlds){
      if(active && pendingActive==null && !stopping.has(worldId)){
        await bridge.client.request('world-sessions.set-active',{worldId,active:false});
        stopping.add(worldId);
      }
    }
    await new Promise(resolve=>setTimeout(resolve,150));
  }
}

async function inspectGroup(bridge:RootBridge, {scopeId,items}:{scopeId:string;items:Item[]}, worlds:World[], restart:boolean) {
  let title=t('General');
  if(scopeId!=='host'){
    const world=worlds.find(w=>'world:'+w.worldId===scopeId);
    if(!world || (!restart && (world.active || world.pendingActive!=null)))throw new BridgeError('rejected','not-started');
    title=world.title+(worlds.some(other=>other.worldId!==world.worldId && other.title===world.title)
      ?' · '+world.worldId.slice(-6):'');
  }
  const reviewed:ReviewItem[]=[];
  for(const item of items as Item[]){
    const choices:Choice[]=[],transfers:Transfer[]=[];
    for(const {componentId,requested,granted} of item.components){
      for(const permission of requested){
        if(!granted.includes(permission))choices.push({componentId,permission,id:[scopeId,reviewed.length,componentId,permission].join('/')});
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
    const access=await profileRequests(bridge.client,item.artifact);
    for(const componentId of access.components){
      const checked=grants().some(g=>g.scopeId===scopeId && g.artifact===item.artifact &&
        g.componentId===componentId && g.instanceId===item.previous?.instanceId);
      choices.push({componentId,permission:'profile-read',id:[scopeId,reviewed.length,componentId,'profile-read'].join('/'),local:true,checked});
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

export function UpdatePermissions({bridge,review,failed,current}:{bridge:RootBridge;review:UpdateReview;failed:(scope?:string)=>void;current:()=>RootBridge}) {
  useLocale();
  const {groups,decide,restart,launcher,skipped}=review;
  const items=groups.flatMap(g=>g.items);
  const [keep,setKeep]=useState(!restart);
  const [saving,setSaving]=useState(false);
  const [checkFailed,setCheckFailed]=useState(false);
  const extras=items.flatMap(item=>item.choices);
  const [selected,setSelected]=useState(()=>new Set(extras.filter(c=>c.checked).map(c=>c.id)));
  const saveLocal=async({scopeId,items}:Group)=>{
    for(const item of items)await grantInstalled(current().client,scopeId,item,
      item.choices.filter(c=>c.local).map(c=>({componentId:c.componentId,enabled:selected.has(c.id)})));
  };
  const hasActions=items.some(i=>i.transfers.length);
  const nativeActions=[...new Set(items.flatMap(i=>i.transfers.flatMap(t=>Object.keys(t.actions))))];
  const accessKinds=[...new Set(extras.map(c=>t(permissionLabels[c.permission]??c.permission)))];
  const allowAll=extras.every(c=>selected.has(c.id)) && (!hasActions || keep);
  const install=items.some(item=>!item.previous);
  const repair=items.length>0 && items.every(i=>i.previous?.artifact===i.artifact);
  const missingTask=items.some(i=>i.previous?.enabled!==false && i.choices.some(c=>c.permission==='background-task' && !selected.has(c.id)));
  const missingNative=keep && items.some(item=>item.choices.some(choice=>
    choice.permission==='native-action' && !selected.has(choice.id) &&
    item.transfers.some(transfer=>transfer.componentId===choice.componentId)));
  const action=restart?(launcher?'Apply and restart':'Switch version'):install?'Install':repair?'Allow selected':'Switch version';
  const selectionsFor=({items}:Group)=>items.map(({subject,slot,previous,artifact,choices})=>({
    subject,slot,previous,artifact,
    grants:choices.filter(c=>!c.local&&selected.has(c.id)).map(({componentId,permission})=>({componentId,permission})),
  }));
  const submit=async(scopeId:string,selections:ReturnType<typeof selectionsFor>,checkOnly=false)=>{
    const handle=await bridge.client.request('runtime-policy.begin-selection',{change:{scopeId,selections,
      ...(restart && scopeId==='host'?{updateRequirements:true}:{}),
      ...(checkOnly?{checkOnly:true}:{}),
    }});
    const deadline=Date.now()+60000;
    while(!await bridge.client.request('runtime-policy.poll-selection',{handle})){
      if(Date.now()>=deadline)throw Error('selection timeout');
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  };
  const applyGroup=async(group:Group)=>{
    const {scopeId,items}=group;
    const selections=selectionsFor(group);
    if(repair && selections.every(s=>!s.grants.length))return saveLocal(group);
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
        return saveLocal(group);
      }
    }
    try {
      await submit(scopeId,selections);
    } catch(error) {
      // A new shell or runtime can retire the caller before it receives the
      // receipt. Never replay a selection. Verify its exact saved instances.
      if(!restart || scopeId!=='host' || !(error instanceof BridgeError) ||
        !['channel-closed','unavailable','not-found','permission-denied'].includes(error.code))throw error;
      const deadline=Date.now()+15000;
      while(current()===bridge && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,150));
      for(const item of items){
        const {instances}=await profileRequests(current().client,item.artifact,scopeId);
        if(!instances.some(a=>a.instanceId===item.previous?.instanceId && a.slot===item.slot))throw error;
      }
    }
    await saveLocal(group);
    if(keep && hasActions)await transferActions(bridge,items);
  };
  const confirm=async()=>{
    if(saving || missingTask || missingNative)return;
    setSaving(true);
    // Check the complete Host group before any stop, World save or native
    // transfer. A missing receipt here can never be treated as a saved group.
    const host=groups.find(g=>g.scopeId==='host');
    if(host && (restart || groups.length>1)){
      try{await submit(host.scopeId,selectionsFor(host),true);}
      catch{review.onCheckFailed();setCheckFailed(true);setSaving(false);return;}
    }
    if(!review.begin())return;
    let destination:string|undefined;
    try{
      if(restart)await stopWorlds(bridge);
      for(const group of groups){
        destination=group.title;
        // Transfer bindings while their new principals are live, before
        // replacing providers that can suspend live baseline reconciliation.
        if(restart && group.scopeId==='host' && keep && hasActions){
          const bound=group.items.filter(i=>i.transfers.length);
          const rest=group.items.filter(i=>!i.transfers.length);
          await applyGroup({...group,items:bound});
          if(rest.length)await applyGroup({...group,items:rest});
        }else await applyGroup(group);
      }
      destination=undefined;
      if(launcher){
        const settings=await current().client.request('ui.launcher.settings') as Launcher|null;
        if(settings?.selected!==launcher)throw Error('launcher changed');
        await current().client.request('ui.launcher.select',{entry:launcher,restart:true});
      }
      decide(true);
    }catch{failed(restart?destination:undefined);decide(false);}
  };
  const cancel=()=>{if(!saving)decide(false);};
  if(checkFailed)return <Dialog open title={t('Review updates')} onClose={cancel}>
    <div className="orbit-row update-check-error" role="alert">
      <Icon name="info"/><span>{t('Could not verify the General updates. Nothing was changed.')}</span>
    </div>
    <footer><Button className="primary" onClick={cancel}>{t('Close')}</Button></footer>
  </Dialog>;
  return <Dialog open title={t(restart?'Review updates':install?'Install extension':repair?'Allow access':'Switch version')} onClose={cancel}>
    <div className="update-consent manage-stack">
      {restart && <Status>{t(launcher?'Restarting or quitting stops all running worlds.':'All worlds will stop. Restart Rintawa manually after applying updates.')}</Status>}
      {skipped.length>0 && <p>{t('Skipped')} · {skipped.join(', ')}</p>}
      {!items.length && <p>{t('Installed versions are already current.')}</p>}
      {items.some(i=>i.important) && <Status>{t('This can immediately interrupt Rintawa or make its browser interface unavailable. Recovery may require the CLI.')}</Status>}
      {groups.map(group=><div className="update-target" key={group.scopeId}>
        <strong title={group.scopeId}>{group.title}</strong>
        <ul>{group.items.map((item,index)=><li key={index}>{item.subject}{item.slot && ' · '+item.slot}<span>{item.version}</span></li>)}</ul>
      </div>)}
      {accessKinds.length>0 && <p className="update-access-summary">{accessKinds.join(' · ')}</p>}
      {nativeActions.length>0 && <div className="update-native-summary">
        <Icon name="shieldCheck" size={20}/><div><strong>{t('Keep approved local actions')}</strong>
          <p>{nativeActions.map(name=>t(name==='rintawa.application.replace'?'Update Core and the launcher':name)).join(' · ')}</p>
        </div>
      </div>}
      {(extras.length>0 || hasActions) && <label className="permission-choice orbit-row update-allow-all">
        <input type="checkbox" disabled={saving} checked={allowAll}
          ref={input=>{if(input)input.indeterminate=!allowAll && (selected.size>0 || (hasActions && keep));}}
          onChange={e=>{setSelected(new Set(e.target.checked?extras.map(c=>c.id):[]));setKeep(e.target.checked);}}/>{t('Allow requested access')}</label>}
      {hasActions && !keep && <div className="update-native-warning" role="alert">
        <Icon name="info" size={20}/>{t('Previously approved local actions will stop working if you continue without keeping them.')}
      </div>}
      {missingTask && <Status>{t('Allow background work to start these components.')}</Status>}
      {missingNative && <Status>{t('Allow native access to keep approved actions.')}</Status>}
      {restart && groups.some(g=>g.scopeId==='host') &&
        <p>{t('World dependencies on replaced General builds will also be updated.')}</p>}
      {items.length>0 && <details className="update-details"><summary>{t('Review access details')}</summary>
        {hasActions && <label className="permission-choice orbit-row update-keep"><input className="manage-switch" type="checkbox" disabled={saving} checked={keep} onChange={e=>setKeep(e.target.checked)}/>{t('Keep approved local actions')}</label>}
        {groups.map(({scopeId,title,items})=><div className="selection-group" key={scopeId}>
          <strong title={scopeId}>{title} · {items.length}</strong>
          {items.map(({subject,slot,version,previous,artifact,components,choices,transfers},index)=><section key={index}>
          <h3>{subject}{slot && ' · '+slot} · {version}</h3>
          <div className="permission-artifact">{previous && previous.artifact!==artifact && <><code title={previous.artifact}>{previous.artifact.slice(7,19)}</code> → </>}<code title={artifact}>{artifact.slice(7,19)}</code></div>
          <details><summary>{t('Requested runtime access')}</summary>
            {components.map(c=><p key={c.componentId}>{c.componentId} · {c.requested.join(', ')}</p>)}
          </details>
          <div className="orbit-group">{choices.map(({permission,componentId,id})=><label key={id} className="permission-choice orbit-row">
            <input className="manage-switch" type="checkbox" disabled={saving} checked={selected.has(id)} onChange={e=>{
              const next=new Set(selected);
              if(e.target.checked)next.add(id);else next.delete(id);
              setSelected(next);
            }}/><span>{t(permissionLabels[permission]??permission)}<code>{componentId}/{permission}</code></span></label>)}</div>
          {transfers.flatMap(({componentId,actions})=>Object.keys(actions).map(name=>
            <code key={componentId+'/'+name}>{subject} / {componentId} · {name}</code>))}
        </section>)}
        </div>)}
      </details>}
    </div>
    <footer>
      <Button disabled={saving} onClick={cancel}>{t('Cancel')}</Button>
      <Button className="primary" disabled={saving || missingTask || missingNative || (repair && !selected.size && !extras.some(c=>c.checked))} onClick={()=>void confirm()}>{t(action)}</Button>
    </footer>
  </Dialog>;
}
