import { t } from './i18n.ts';
import {useState} from 'react';
import type {Relation} from './relationship-view';
import {observationResponse} from './observation-response';
import {Button} from '@rintawa/ui';
export type Affect = {revision:string;model:string;enabled:boolean;valence:number;activation:number;dominance:number;stress:number;elapsedSeconds:string;appliedCount:string;lastRecordId:string|null};
export type Deltas = {valence:number;activation:number;dominance:number;stress:number};
export type Appraisal = {model:string;recordRevision:string;elapsedSeconds:number;deltas:Deltas;resultingStateRevision:string};
const secondsValid=(v:string)=>v.trim()!==''&&Number.isInteger(Number(v))&&Number(v)>=0&&Number(v)<=86400;
export function AffectControls({state,disabled,onToggle,onAdvance}:{state:Affect|null;disabled:boolean;onToggle:()=>void;onAdvance:(seconds:number)=>void}){
 const [seconds,setSeconds]=useState('600');
 return <section aria-label={t('Fictional affect')}><label className="memory-toggle"><span>{t('Simulate mood')}</span><input className="manage-switch" type="checkbox" role="switch" checked={!!state?.enabled} disabled={disabled} onChange={onToggle}/></label>
 <div className="actions"><label>{t('Elapsed story time (seconds)')}<input aria-label={t('Affect elapsed seconds')} type="number" min={0} max={86400} step={1} value={seconds} disabled={disabled||!state?.enabled} onChange={e=>setSeconds(e.target.value)}/></label>
 <Button disabled={disabled||!state?.enabled||!secondsValid(seconds)} onClick={()=>onAdvance(Number(seconds))}>{t('Advance time')}</Button></div></section>;
}
export function AppraisalControls({relationships,label,state,appraisal,recordRevision,disabled,onAppraise}:{relationships:Relation[];label:(id:string)=>string;state:Affect|null;appraisal:Appraisal|null;recordRevision:string;disabled:boolean;onAppraise:(seconds:number,deltas:Deltas)=>void}){
 const [values,setValues]=useState({valence:'0',activation:'0',dominance:'0',stress:'0'});const [seconds,setSeconds]=useState('0');
 const valid=secondsValid(seconds)&&Object.values(values).every(v=>v.trim()!==''&&Number.isInteger(Number(v))&&Number(v)>=-20&&Number(v)<=20);
 if(appraisal)return <section aria-label={t('Applied appraisal')}><h3>{t('Appraisal applied')}</h3><p>{t('Captured record revision {captured} · resulting state revision {resulting}', {captured:appraisal.recordRevision, resulting:appraisal.resultingStateRevision})}</p><small>{t('Deltas: {deltas} · {seconds} seconds. Editing this record does not replay or undo that appraisal.', {deltas:JSON.stringify(appraisal.deltas), seconds:appraisal.elapsedSeconds})}{recordRevision!==appraisal.recordRevision?t(' The record has changed since appraisal.'):''}</small></section>;
 return <section aria-label={t('Appraise recollection')}><h3>{t('Appraise this recollection')}</h3><small>{t('Subjective authored deltas, once per record. Decay applies before these deltas. A new authored recollection may express a later correction.')}</small>
 {relationships.length>0&&<label>{t('Observed object')}<select defaultValue="" disabled={disabled||!state?.enabled} onChange={e=>{
   const target=relationships.find(r=>r.targetId===e.target.value);
   if(target){const response=observationResponse(target);setValues({valence:String(response.valence),activation:String(response.activation),dominance:String(response.dominance),stress:String(response.stress)});}
 }}><option value="" disabled>{t('Use a relationship to suggest a reaction…')}</option>{relationships.map(r=><option key={r.targetId} value={r.targetId}>{label(r.targetId)}</option>)}</select></label>}
 {(['valence','activation','dominance','stress'] as const).map(key=><label key={key}>{t('Change in {axis}', {axis:t(key==='activation'?'Arousal':key[0].toUpperCase()+key.slice(1))})}<input aria-label={t('Change in {axis}', {axis:t(key==='activation'?'Arousal':key[0].toUpperCase()+key.slice(1))})} type="number" min={-20} max={20} step={1} value={values[key]} disabled={disabled||!state?.enabled} onChange={e=>setValues({...values,[key]:e.target.value})}/></label>)}
 <label>{t('Elapsed simulation seconds')}<input aria-label={t('Appraisal elapsed seconds')} type="number" min={0} max={86400} step={1} value={seconds} disabled={disabled||!state?.enabled} onChange={e=>setSeconds(e.target.value)}/></label>
 <Button disabled={disabled||!state?.enabled||!valid} onClick={()=>onAppraise(Number(seconds),{valence:Number(values.valence),activation:Number(values.activation),dominance:Number(values.dominance),stress:Number(values.stress)})}>{t('Apply appraisal once')}</Button></section>;
}
