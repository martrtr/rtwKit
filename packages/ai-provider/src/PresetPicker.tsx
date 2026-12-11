import { t } from '@rintawa/ui/i18n';
import {useId, useRef, useState} from 'react';
import {Icon, Input} from '@rintawa/ui';
import type {PresetSummary} from './tavern-preset';

const profiles: Record<string,{icon:string;description:string}> = {
  '7f201f59-51c7-5c78-8e28-12251be7d7b9':{icon:'default',description:'Balanced settings for everyday writing.'},
  '612cd83d-735a-5abb-9f63-bc96ffce8cbf':{icon:'creative',description:'More variety for brainstorming and storytelling.'},
  '0592f3df-f62e-565d-aa62-02076680250a':{icon:'precise',description:'Lower randomness for focused answers.'},
  'ff5afbc0-e0e0-5155-8549-bf48733c91a1':{icon:'deterministic',description:'A fixed seed for more repeatable replies.'},
  'c2f444c8-1d3a-5456-bd0d-c70a9143bafb':{icon:'longform',description:'Less repetition in longer passages.'},
  '0224b43c-5725-548f-b0ac-e23d8c5f26e5':{icon:'mirostat',description:'Adaptive sampling settings for Mirostat exports.'},
};
const icons=import.meta.glob<string>('./preset-icons/*.png',{eager:true,import:'default',query:'?inline'});
const provider:PresetSummary={id:'',name:'From provider',promptCount:0,contextTokens:undefined,responseTokens:undefined};
function displayName(preset:PresetSummary) { return !preset.id || preset.builtIn ? t(preset.name) : preset.name; }
function description(preset:PresetSummary) {
  if(!preset.id)return t('Use the provider’s generation settings.');
  if(!preset.customized && profiles[preset.id])return t(profiles[preset.id].description);
  const parts=[];
  if(preset.promptCount)parts.push(t('{count} prompts', {count:preset.promptCount}));
  if(preset.responseTokens)parts.push(t('{count} output tokens', {count:preset.responseTokens}));
  return parts.join(' · ') || t('Custom generation settings.');
}
type Props={
  presets:PresetSummary[];activeId:string|null;disabled:boolean;
  onSelect:(id:string|null)=>void;onEdit:(id:string)=>void;onDelete:(id:string)=>void;
  onExport:(id:string)=>void;
};
function sprite(id:string) {
  const key=id?(profiles[id]?.icon??'custom'):'provider';
  return <img alt="" width="32" height="32" src={icons['./preset-icons/'+key+'.png']}/>;
}
export function PresetPicker({presets,activeId,disabled,onSelect,onEdit,onDelete,onExport}:Props) {
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState('');
  const trigger=useRef<HTMLButtonElement>(null);
  const fieldId=useId();
  const selected=presets.find(p=>p.id===activeId)??provider;
  const matches=[provider,...presets].filter(p=>(displayName(p)+' '+p.name).toLowerCase().includes(query.trim().toLowerCase()));
  const finish=(action:()=>void)=>{setOpen(false);trigger.current?.focus();action();};
  return <div className="ai-preset-current" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}
    onKeyDown={e=>{
      if(open&&e.key==='Escape'){e.preventDefault();e.stopPropagation();
        const actions=e.currentTarget.querySelector<HTMLDetailsElement>('details[open]');
        if(actions){actions.open=false;actions.querySelector('summary')?.focus();}
        else finish(()=>{});}
      if(open&&!(e.target as HTMLElement).closest('details')&&(e.key==='ArrowDown'||e.key==='ArrowUp')) {
        const rows=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.ai-preset-select'));
        const index=rows.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();rows[e.key==='ArrowDown'?Math.min(index+1,rows.length-1):Math.max(index-1,0)]?.focus();
      }
    }}>
    <label htmlFor={fieldId} className="ai-preset-field">{t('Active preset')}</label>
    <button type="button" id={fieldId} ref={trigger} className="ai-preset-trigger" aria-disabled={disabled} aria-expanded={open}
      onClick={()=>{if(!disabled){setQuery('');setOpen(!open);}}}>{sprite(selected.id)}<span>{displayName(selected)}</span><Icon name="chevron" size={16}/></button>
    {open&&<div className="ai-model-suggestions">
      <Input autoFocus aria-label={t('Search presets')} placeholder={t('Search presets')} value={query} onChange={e=>setQuery(e.target.value)}/>
      <div className="ai-model-options">{matches.map(p=><div key={p.id} className="ai-preset-row" data-builtin={p.builtIn} data-id={p.id}>
        <button type="button" className="ai-preset-select" disabled={disabled} aria-label={displayName(p)} aria-describedby={fieldId+'-description-'+p.id} aria-pressed={selected.id===p.id}
      onClick={()=>finish(()=>onSelect(p.id||null))}>{sprite(p.id)}<span><strong>{displayName(p)}</strong><small id={fieldId+'-description-'+p.id}>{description(p)}</small></span>{selected.id===p.id&&<Icon name="check" size={16}/>}</button>
        {p.id&&<details className="ai-preset-more" name={fieldId+'-actions'} onBlur={e=>{
          if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;
        }}>
          <summary aria-label={t('Actions for {name}', {name:displayName(p)})} title={t('Actions for {name}', {name:displayName(p)})}>…</summary>
          <div className="ai-preset-commands">
            {([['Edit','edit',onEdit],['Export','download',onExport],['Delete','trash',onDelete]] as const).map(([title,icon,action])=>
              <button type="button" key={title} aria-label={t('{action} {name}', {action:t(title),name:displayName(p)})} disabled={disabled}
                onClick={()=>finish(()=>action(p.id))}><Icon name={icon} size={15}/>{t(title)}</button>)}
          </div>
        </details>}
      </div>)}
      {!matches.length&&<p className="ai-model-empty">{t('No matching presets.')}</p>}</div>
    </div>}
  </div>;
}
