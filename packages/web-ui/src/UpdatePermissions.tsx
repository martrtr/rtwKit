import { useState } from 'react';
import { BridgeError, type Caller, type RootBridge, type View } from '@rintawa/bridge';
import { Button, Dialog, Status } from '@rintawa/ui';
import { t, useLocale } from './i18n';
import { permissionLabels, type Snapshot } from './Permissions';

type Component = { componentId:string; requested:string[] };
type Update = { instanceId:string; previous:string; digest:string; version:string; components:Component[]; important:boolean };
type Rights = Component & { actions:Record<string,string>; additional:string[] };
export type UpdateReview = { update:Update; rights:Rights[]; decide:(value:boolean)=>void };
const digest = /^sha256:[0-9a-f]{64}$/;
const identifier = /^[a-zA-Z0-9._-]{1,160}$/;

function valid(value:Record<string,unknown>):value is Update {
  return typeof value.instanceId==='string' && identifier.test(value.instanceId)
    && typeof value.previous==='string' && digest.test(value.previous)
    && typeof value.digest==='string' && digest.test(value.digest) && value.digest!==value.previous
    && typeof value.version==='string' && value.version.length<=128 && typeof value.important==='boolean'
    && Array.isArray(value.components) && value.components.length<=64
    && value.components.every(c=>c && typeof c.componentId==='string' && identifier.test(c.componentId)
      && Array.isArray(c.requested) && c.requested.length<=64
      && c.requested.every((p:unknown)=>typeof p==='string' && identifier.test(p)))
    && new Set(value.components.map(c=>c.componentId)).size===value.components.length;
}

async function snapshot(bridge:RootBridge, instanceId:string, componentId:string) {
  return await bridge.client.request('runtime-policy.live-component',{scopeId:'host',instanceId,componentId}) as Snapshot;
}

export async function inspectUpdate(bridge:RootBridge, source:View, args:Record<string,unknown>) {
  if (source.worldId || !valid(args)) throw new BridgeError('invalid-request','not-started');
  const owners = await bridge.client.request('runtime-context.selected-providers',{id:'rintawa.packages',version:1}) as Caller[];
  if (owners.length!==1 || owners[0].instanceId!==source.restoreKey.instanceId) throw new BridgeError('permission-denied','not-started');
  const rights:Rights[] = [];
  for (const component of args.components) {
    if (!component.requested.length) continue;
    const current = await snapshot(bridge,args.instanceId,component.componentId).catch(error=>{
      // A component first introduced by this build has no live identity yet.
      if (error instanceof BridgeError && ['not-found','rejected'].includes(error.code)) return null;
      throw error;
    });
    if (current && current.target.artifact!==args.previous) throw new BridgeError('rejected','not-started');
    const actions = component.requested.includes('native-action') ? current?.nativeActions ?? {} : {};
    const additional = component.requested.filter(p=>!current?.persisted.granted.includes(p));
    rights.push({...component,actions,additional});
  }
  return {update:args,rights};
}

// The outgoing Packages frame can disappear during its own update. The shell
// waits for the exact new activation and never retries a permission mutation.
async function apply(bridge:RootBridge, update:Update, rights:Rights[], keep:boolean, selected:Set<string>) {
  const deadline=Date.now()+30000;
  for (const {componentId,actions,additional} of rights) {
    const grants=additional.filter(p=>selected.has(componentId+'/'+p));
    const transfer=keep && Object.keys(actions).length>0;
    if (!transfer && !grants.length) continue;
    let live:Snapshot|null=null;
    while (Date.now()<deadline) {
      live=await snapshot(bridge,update.instanceId,componentId).catch(error=>{
        if (error instanceof BridgeError && ['unavailable','rejected','not-found','limit-exceeded'].includes(error.code)) return null;
        throw error;
      });
      if (live && live.target.artifact!==update.previous) break;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    if (!live || live.target.artifact!==update.digest) throw Error('stale activation');
    const target=live.target;
    // Reusable access is build-specific. The new activation may need the
    // explicitly selected native-action runtime grant before rebinding.
    if (grants.length) await bridge.client.request('runtime-policy.apply-live-change',{change:{target,delta:{grantRuntime:grants}}});
    if (transfer) await bridge.client.request('runtime-policy.apply-live-change',{change:{
      target,previousArtifact:update.previous,nativeActions:actions,
    }});
  }
}

export function UpdatePermissions({bridge,review,failed}:{bridge:RootBridge;review:UpdateReview;failed:()=>void}) {
  useLocale();
  const {update,rights,decide}=review;
  const [keep,setKeep]=useState(true);
  const [selected,setSelected]=useState(new Set<string>());
  const actions=rights.flatMap(c=>Object.keys(c.actions).map(name=>({component:c.componentId,name})));
  const extras=rights.flatMap(c=>c.additional.map(name=>({id:c.componentId+'/'+name,name})));
  const confirm=()=>{
    decide(true);
    void apply(bridge,update,rights,keep,selected).catch(failed);
  };
  return <Dialog open title={t('Switch version')} onClose={()=>decide(false)}>
    <div className="update-consent">
      <strong>{update.instanceId} · {update.version}</strong>
      <div className="permission-artifact"><code title={update.previous}>{update.previous.slice(7,19)}</code> → <code title={update.digest}>{update.digest.slice(7,19)}</code></div>
      {update.important && <Status>{t('This can immediately interrupt Rintawa or make its browser interface unavailable. Recovery may require the CLI.')}</Status>}
      <details><summary>{t('Requested runtime access')}</summary>
        {rights.map(c=><p key={c.componentId}>{c.componentId} · {c.requested.join(', ')}</p>)}
      </details>
      {extras.length>0 && <section>
        <label className="permission-choice"><input type="checkbox" checked={selected.size===extras.length}
          onChange={e=>setSelected(new Set(e.target.checked?extras.map(c=>c.id):[]))}/>{t('Allow all additional permissions')}</label>
        {extras.map(({name,id})=><label key={id} className="permission-choice">
          <input type="checkbox" checked={selected.has(id)} onChange={e=>{
            const next=new Set(selected);
            if(e.target.checked) next.add(id); else next.delete(id);
            setSelected(next);
          }}/><span>{t(permissionLabels[name]??name)}<code>{id}</code></span></label>)}
      </section>}
      {actions.length>0 && <section>
        {actions.map(({component,name})=><div key={component+'/'+name}>
          {name==='rintawa.application.replace' && <strong>{t('Update Core and the launcher')}</strong>}
          <code>{component} · {name}</code>
        </div>)}
      </section>}
    </div>
    <footer>
      {actions.length>0 && <label className="permission-choice"><input type="checkbox" checked={keep} onChange={e=>setKeep(e.target.checked)}/>{t('Keep permissions')}</label>}
      <Button onClick={()=>decide(false)}>{t('Cancel')}</Button>
      <Button className="primary" onClick={confirm}>{t('Switch version')}</Button>
    </footer>
  </Dialog>;
}
