import {useState} from 'react';
import {Button,Dialog,Status} from '@rintawa/ui';
import {resolve,type Plan,type Provider} from './dependencies';
import {t,useLocale} from './i18n';

export function DependencyReview({plan,title,accept,close}:{plan:Plan;title:string;accept:(providers:Provider[])=>void;close:()=>void}){
  const locale=useLocale();
  const [picks,setPicks]=useState(new Map<string,string>());
  const steps=resolve(plan,picks);
  const full=steps.length+plan.roots.length>64;
  return <Dialog open title={t('Required extensions')} onClose={close}>
    <p>{title} · {plan.roots.map(c=>c.artifact.name).join(', ')}</p>
    {steps.map(({contract,options,selected})=><label className="dependency-choice" key={contract}>
      <code>{contract}</code>
      {selected?<select className="rtw-input" value={selected.artifact.digest}
        onChange={e=>setPicks(new Map(picks).set(contract,e.target.value))}>
        {options.map(({artifact,listing,cached})=><option key={artifact.digest} value={artifact.digest}>
          {artifact.name} · {artifact.version} · {listing?.id??artifact.subject} · {artifact.digest.slice(7,15)}
          {listing?.downloads!=null?' · ↓ '+listing.downloads.toLocaleString(locale):''}
          {cached?' · '+t('Local library'):''}
        </option>)}
      </select>:<Status error>{t('No compatible provider. Check disabled extensions and the Hub.')}</Status>}
    </label>)}
    {full && <Status error>{t('Too many extensions for one installation.')}</Status>}
    <footer><Button onClick={close}>{t('Cancel')}</Button>
      <Button className="primary" disabled={full||steps.some(s=>!s.selected)} onClick={()=>accept(steps.map(s=>s.selected!))}>{t('Review installation')}</Button>
    </footer>
  </Dialog>;
}
