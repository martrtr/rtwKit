import {useState} from 'react';
import {Button,Dialog,Notice} from '@rintawa/ui';
import {cacheAction} from './cache';
import {t} from './i18n';

export const units=['MB','GB','TB','PB','EB'];
const factor=(i:number)=>1000000n*1000n**BigInt(i);
export function CacheDialog({limit,close}:{limit:string;close:()=>void}){
  const [unit,setUnit]=useState(()=>limit==='0'?1:units.reduce((prev,_,i)=>BigInt(limit)%factor(i)===0n?i:prev,0));
  const [amount,setAmount]=useState(()=>String(BigInt(limit)/factor(unit)));
  const [error,fail]=useState(false);
  const [busy,setBusy]=useState(false);
  return <Dialog open title={t('Cache limit')} onClose={()=>{if(!busy)close()}}>
    <form className="manage-stack" onSubmit={async event=>{
      event.preventDefault();if(!/^\d+$/.test(amount)||busy)return;
      setBusy(true);
      try{await cacheAction({kind:'limit',limit:BigInt(amount)*factor(unit)});close()}
      catch{fail(true);setBusy(false)}
    }}>
      <div className="manage-line">
        <input autoFocus inputMode="numeric" required pattern="[0-9]+" aria-label={t('Cache limit')} value={amount} onChange={e=>setAmount(e.currentTarget.value)}/>
        <select aria-label={t('Units')} value={unit} onChange={e=>setUnit(Number(e.target.value))}>
          {units.map((u,i)=><option key={u} value={i}>{u}</option>)}
        </select>
      </div>
      <small>{t('Reducing the limit removes the least recently used downloads first. Zero disables caching. Saved worlds and attachments are kept.')}</small>
      {error&&<Notice level="error" message={t('Cache unavailable')}/>}
      <footer><Button disabled={busy} onClick={close}>{t('Cancel')}</Button><Button type="submit" disabled={busy} className="primary">{t('Save')}</Button></footer>
    </form>
  </Dialog>;
}
