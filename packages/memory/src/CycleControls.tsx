import { t } from './i18n.ts';
import {useState,useEffect} from 'react';
import {EmotionMap} from './PsychologyVisuals';
import {Button,Icon,Slider} from '@rintawa/ui';
export type MoodAxes={valence:number;activation:number;dominance:number;stress:number};
export type CycleSettings={batchSize:number;interpretation:string;temperament:string;values:string[];traits:string[];reactivityPercent:number;baseline:MoodAxes;recoverySeconds:MoodAxes};
export type CycleState={revision:string;model:'affect-pad-v1';enabled:boolean;automaticEnabled:boolean;valence:number;activation:number;dominance:number;stress:number;cycles:string;settings:CycleSettings;history:{elapsedSeconds:string;axes:MoodAxes}[]};
const axisIcons={valence:'smile',activation:'bolt',dominance:'diamond',stress:'drama'} as const;
const keys=['valence','activation','dominance','stress'] as const;
const defaults:CycleSettings={batchSize:8,interpretation:'',temperament:'',values:[],traits:[],reactivityPercent:100,baseline:{valence:0,activation:0,dominance:0,stress:0},recoverySeconds:{valence:600,activation:600,dominance:600,stress:600}};
export function CycleControls({state,disabled,onConfigure,emotions=false}:{emotions?:boolean;state:CycleState|null;disabled:boolean;onConfigure:(enabled:boolean,settings:CycleSettings)=>void}){
 const [batch,setBatch]=useState(String(state?.settings.batchSize??defaults.batchSize));
 const [interpretation,setInterpretation]=useState(state?.settings.interpretation??'');
 const [baseline,setBaseline]=useState(state?.settings.baseline??defaults.baseline);
 const [recovery,setRecovery]=useState(state?.settings.recoverySeconds??defaults.recoverySeconds);
 const [temperament,setTemperament]=useState(state?.settings.temperament??'');
 const [values,setValues]=useState((state?.settings.values??[]).join('\n'));
 const [traits,setTraits]=useState((state?.settings.traits??[]).join('\n'));
 const [reactivity,setReactivity]=useState(state?.settings.reactivityPercent??100);
 const lines=(s:string)=>s.split('\n').map(v=>v.trim()).filter(Boolean);
 const settingsKey=JSON.stringify(state?.settings??defaults);
 useEffect(()=>{const saved=JSON.parse(settingsKey) as CycleSettings;setBatch(String(saved.batchSize));setInterpretation(saved.interpretation);setBaseline(saved.baseline);setRecovery(saved.recoverySeconds);setTemperament(saved.temperament);setValues(saved.values.join('\n'));setTraits(saved.traits.join('\n'));setReactivity(saved.reactivityPercent);},[settingsKey]);
 const valid=(v:string,min:number,max:number)=>v.trim()!==''&&Number.isInteger(Number(v))&&Number(v)>=min&&Number(v)<=max;
 const settings={batchSize:Number(batch),interpretation,temperament,values:lines(values),traits:lines(traits),reactivityPercent:reactivity,baseline,recoverySeconds:recovery};
 const invalid=!valid(String(reactivity),1,200)||new TextEncoder().encode(temperament).length>512||[settings.values,settings.traits].some(v=>v.length>8||v.some(s=>new TextEncoder().encode(s).length>512))||!valid(batch,1,8)||new TextEncoder().encode(interpretation).length>4096||keys.some(k=>!valid(String(baseline[k]),k==='valence'||k==='dominance'?-100:0,100)||!valid(String(recovery[k]),1,86400));
 return <section className="personality-card" aria-label={t(emotions?'Emotional state':'Personality')}>
 {!emotions?<><h2>{t('Personality')}</h2>
 <label>{t('Temperament')}<input value={temperament} placeholder={t('Calm, impulsive, reserved…')} disabled={disabled} onChange={e=>setTemperament(e.target.value)}/></label>
 <div className="personality-fields"><label>{t('Values')}<textarea value={values} placeholder={t('What matters most? One per line.')} disabled={disabled} onChange={e=>setValues(e.target.value)}/></label>
 <label>{t('Traits')}<textarea value={traits} placeholder={t('Distinctive qualities, one per line.')} disabled={disabled} onChange={e=>setTraits(e.target.value)}/></label></div>
 </>:<>
 <EmotionMap state={state?.enabled?state:null} baseline={baseline} history={state?.history} disabled={disabled} onChange={setBaseline}/>
 <div className="mood-sliders">
   {keys.map(key=><Slider key={key} icon={<Icon name={axisIcons[key]} size={18}/>} label={t(key==='activation'?'Arousal':key[0].toUpperCase()+key.slice(1))}
     min={key==='dominance'||key==='valence'?-100:0} value={baseline[key]} disabled={disabled}
     onChange={value=>setBaseline({...baseline,[key]:value})}/>)}
   <Slider icon={<Icon name="heart" size={18}/>} unit="%" label={t('Emotional sensitivity')} ends={[t('Steady'),t('Reactive')]}
     min={1} max={200} value={reactivity} disabled={disabled} onChange={setReactivity}/>
 </div>
 <details><summary>{t('Emotional baseline & recovery')}</summary><div className="baseline-settings"><small>{t('Emotion')}</small><small>{t('Usual level')}</small><small>{t('Recovery (seconds)')}</small>{keys.map(key=><div className="baseline-row" key={key}><span>{t(key==='activation'?'Arousal':key[0].toUpperCase()+key.slice(1))}</span><input aria-label={t('{axis} baseline', {axis:t(key==='activation'?'Arousal':key[0].toUpperCase()+key.slice(1))})} type="number" min={key==='valence'||key==='dominance'?-100:0} max={100} value={baseline[key]} disabled={disabled} onChange={e=>setBaseline({...baseline,[key]:Number(e.target.value)})}/><input aria-label={t('{axis} recovery (seconds)', {axis:t(key==='activation'?'Arousal':key[0].toUpperCase()+key.slice(1))})} type="number" min={1} max={86400} value={recovery[key]} disabled={disabled} onChange={e=>setRecovery({...recovery,[key]:Number(e.target.value)})}/></div>)}</div></details>
 <details><summary>{t('AI interpretation settings')}</summary><div className="memory-advanced-content"><label>{t('Messages per cycle')}<input aria-label={t('Cycle batch size')} type="number" min={1} max={8} value={batch} disabled={disabled} onChange={e=>setBatch(e.target.value)}/></label><label>{t('Interpretation notes')}<textarea aria-label={t('Psychology interpretation')} value={interpretation} disabled={disabled} onChange={e=>setInterpretation(e.target.value)}/></label><small>{t('Automatic analysis sends story events and psychological context to the configured AI provider.')}</small></div></details>
 <label className="memory-toggle"><span>{t('Automatic emotion analysis')}</span><input className="manage-switch" type="checkbox" role="switch" checked={!!state?.automaticEnabled} disabled={disabled||invalid} onChange={e=>onConfigure(e.target.checked,settings)}/></label>
 </>}
 <div className="actions"><Button className="primary" disabled={disabled||invalid} onClick={()=>onConfigure(state?.automaticEnabled??false,settings)}>{t(emotions?'Save baseline':'Save personality')}</Button></div></section>;
}
