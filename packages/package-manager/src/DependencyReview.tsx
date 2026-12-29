import {useMemo,useState} from 'react';
import {Button,Dialog,Icon} from '@rintawa/ui';
import {resolve,type Choice,type Plan,type Provider} from './dependencies';
import type {WorldImpact} from './extension-updates';
import type {Selection} from './scope';
import {t,useLocale} from './i18n';

const errors={
  missing:'No matching provider available. Check disabled extensions and the Hub.',
  offline:'No local solution. The Hub catalog is unavailable.',
  conflict:'These builds need the same installation slot.',
  size:'Too many extensions for one installation.',
  limit:'Search limit reached. Choose a provider to narrow the search.',
};

export function DependencyReview({plan,title,accept,close,retry,allow}:{
  plan:Plan;title:string;accept:(providers:Provider[])=>void;close:()=>void;retry:()=>void;allow?:()=>void;
}){
  const locale=useLocale();
  const [picks,setPicks]=useState(new Map<string,string>());
  const steps=useMemo(()=>resolve(plan,picks),[plan,picks]);
  const offline=steps.at(-1)?.problem==='offline';
  const roots=new Set(plan.roots.map(c=>c.artifact.name));
  function choose(index:number,digest:string){
    const prefix=new Map(steps.slice(0,index).map(s=>[s.contract,s.selected!.artifact.digest]));
    setPicks(prefix.set(steps[index].contract,digest));
  }
  return <Dialog open title={t('Required extensions')} onClose={close}>
    <section className="dependency-review">
      <p className="dependency-scope"><span>{title}</span>{[...roots].join(', ')}</p>
      {plan.separate&&<p>{t('Install the providers in General first, then retry the update.')}</p>}
      <div className="orbit-group">
        {steps.map(({contract,options,selected,problem},index)=>{
          const consumers=[...plan.missing.get(contract)??[]].filter(name=>!roots.has(name));
          const requiredBy=consumers.length>0&&<small>{t('Required by {names}',{names:consumers.join(', ')})}</small>;
          if(!selected){
            const subject=!options.length && (problem==='conflict'||problem==='offline') && plan.occupied.get(contract);
            return <div key={contract} className="orbit-row dependency-issue" role="alert">
              <Icon name="info"/><div><code>{contract}</code>{requiredBy}
                {subject&&<p>{t('The default slot for {subject} is taken. Check the selected version and whether it is enabled.',{subject})}</p>}
                {(!subject||problem!=='conflict')&&<p>{t(offline&&allow?'Allow network access to find missing extensions in the Hub.':errors[problem!])}</p>}
              </div>
            </div>;
          }
          const {artifact,cached,listing}=selected;
          const used=new Set(steps.slice(0,index).map(s=>s.selected!.artifact.subject));
          const available=options.filter(p=>!used.has(p.artifact.subject));
          return <div className="orbit-row dependency-choice" key={contract}>
            <span className="orbit-tile"><Icon name={cached?'archive':'download'}/></span>
            <div>
              <strong>{artifact.name}</strong> <small>{artifact.version}</small>
              <small>{cached?t('Local library'):listing?.id}</small>{requiredBy}
            </div>
            {available.length>1&&<>
              <Icon name="chevron"/>
              <select aria-label={artifact.name+' · '+contract} value={artifact.digest} onChange={e=>choose(index,e.target.value)}>
                {available.map(({artifact,listing,cached})=><option key={artifact.digest} value={artifact.digest}>
                  {artifact.name} · {artifact.version} · {listing?.id??artifact.subject} · {artifact.digest.slice(7,15)}
                  {listing?.downloads!=null?' · ↓ '+listing.downloads.toLocaleString(locale):''}
                  {cached?' · '+t('Local library'):''}
                </option>)}
              </select>
            </>}
          </div>;
        })}
      </div>
      {steps.some(step=>step.selected)&&<details className="dependency-details">
        <summary>{t('Contracts and metadata')}</summary>
        {steps.map(({contract,selected})=>selected&&<p key={contract}>{selected.artifact.name}
          <code>{contract} · {selected.artifact.digest.slice(7,19)}</code></p>)}
      </details>}
    </section>
    <footer><Button onClick={close}>{t('Cancel')}</Button>
      {offline?<Button className="primary" onClick={allow??retry}>{t(allow?'Allow access':'Retry')}</Button>:
        <Button className="primary" disabled={steps.some(s=>!s.selected)} onClick={()=>accept(steps.map(s=>s.selected!))}>
          {t(steps.some(s=>s.selected&&!s.selected.cached)?'Download and review':'Review installation')}
        </Button>}
    </footer>
  </Dialog>;
}

export type Activation='enable'|'disable'|'delete';
export type Warning={selection:Selection;impact:[string,string[]][];worlds:WorldImpact[]} & (
  {action:Activation} | {action:'switch';choice:Choice;providers:Provider[];fromHub:boolean}
);

export function ActivationWarning({warning,blocked,accept,close}:{warning:Warning;blocked:boolean;accept:()=>void;close:()=>void}){
  const {selection,action,impact,worlds}=warning;
  const title=worlds.length?'Affected Worlds':impact.length?'Missing contracts':action==='delete'?'Delete important extension':'Disable important extension';
  const pinned=worlds.some(w=>w.requirements?.length);
  return <Dialog open title={t(title)} onClose={close}>
    <section className="dependency-review activation-warning">
      <h3>{selection.name}{selection.slot?' · '+selection.slot:''}
        {pinned&&<small title={selection.digest}>{selection.version} · {selection.digest.slice(7,19)}</small>}
      </h3>
      {!!worlds.length&&<>
        {pinned&&<p>{t('Worlds that require this build cannot start without it. You can restore it in General.')}</p>}
        <ul className="orbit-group world-impact">
          {worlds.map(({worldId,title,active,pendingActive,copies,requirements})=>
          <li className={'orbit-row'+(requirements?.length?' execution-requirements':'')} key={worldId}>
            <span className="orbit-tile"><Icon name="world"/></span>
            <div><b>{title}</b>
              {worlds.some(w=>w.worldId!==worldId&&w.title===title)&&<small>{worldId}</small>}
              <small>{t(pendingActive!==null?(pendingActive?'Starting…':'Stopping…'):active?'Running':'Stopped')}</small>
              {(!requirements||!copies)&&<p>{t('Some dependencies could not be checked.')}</p>}
              {requirements?.map(r=><code key={r.target}>{r.componentId} · {r.target}</code>)}
              {!!copies?.length&&<p>{t('This World may lose access to shared settings or credentials.')}</p>}
              {copies?.map(({instanceId,slot})=>(slot||copies.length>1)&&<small key={instanceId}>{slot?t('Slot {slot}',{slot}):t('Default slot')}</small>)}
            </div>
          </li>)}
        </ul>
      </>}
      {!!impact.length&&<div className="orbit-group">{impact.map(([contract,names])=>
        <div key={contract} className="orbit-row dependency-issue">
          <Icon name="info"/><div><code>{contract}</code><p>{t('Required by {names}',{names:names.join(', ')})}</p></div>
        </div>)}</div>}
      {(action==='disable'||action==='delete')&&!!selection.important?.length&&<>
        <p>{t('Important: {names}.',{names:selection.important.map(role=>t(role)).join(', ')})}</p>
        <p>{t('This can immediately interrupt Rintawa or make its browser interface unavailable. Recovery may require the CLI.')}</p>
      </>}
    </section>
    <footer><Button onClick={close}>{t('Cancel')}</Button>
      {action==='switch'?<Button className="primary" disabled={blocked} onClick={accept}>{t('Continue')}</Button>:
        <Button className="danger" disabled={blocked} onClick={accept}>{t(action==='delete'?'Delete anyway':action==='disable'?'Disable anyway':'Enable anyway')}</Button>}
    </footer>
  </Dialog>;
}
