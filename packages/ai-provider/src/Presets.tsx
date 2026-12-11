import { displayProviderError } from './provider-errors';
import { t, useLocale } from './i18n.ts';
import {useRef, useState} from 'react';
import { Notice,Button, Dialog, Input, Status, uploadAsset} from '@rintawa/ui';
import {PresetPicker} from './PresetPicker';
import {DomainClient, DomainError} from '@rintawa/domain';
import {BridgeError, type Client} from '@rintawa/bridge';
import {editablePreset, exportTavernPreset, importTavernPreset, newPreset, samplerLimits, type ImportedPrompt, type Preset, type PresetSummary, type SavedPreset, type Sampler} from './tavern-preset';

const MAX_TOKENS = 2147483647;
const samplerLabels: Record<Sampler, string> = {
  temperature:'Temperature', top_p:'Top P', top_k:'Top K', min_p:'Min P', typical_p:'Typical P',
  repetition_penalty:'Repetition penalty', repetition_penalty_range:'Repetition penalty range',
  frequency_penalty:'Frequency penalty', presence_penalty:'Presence penalty', tfs:'Tail-free sampling',
  top_a:'Top A', mirostat_mode:'Mirostat mode', mirostat_tau:'Mirostat tau', mirostat_eta:'Mirostat eta', seed:'Seed',
};
const applied = new Set<Sampler>(['temperature','top_p','frequency_penalty','presence_penalty','seed']);
const openrouter = new Set<Sampler>(['top_k','min_p','top_a','repetition_penalty']);
const integers = new Set<Sampler>(['top_k','seed','mirostat_mode','repetition_penalty_range']);
type Props = {client:Client|null;domain:DomainClient|null; presets:PresetSummary[]; activePresetId:string|null;
  locked:boolean; refresh:()=>Promise<void>; model?:{name:string;context?:number}; allowShared:()=>void};
type Editor = {preset:Preset; expected?:SavedPreset; ignoredFieldCount?:number};
const errorText = (failure: unknown) => failure instanceof Error ? failure.message : 'Preset operation failed.';
function displayError(error: string) {
  for (const [prefix, template, field] of [
    ['Invalid preset field: ', 'Invalid preset field: {field}', 'field'],
    ['Invalid sampler: ', 'Invalid sampler: {name}', 'name'],
  ]) {
    if (error.startsWith(prefix)) return t(template, {[field]:error.slice(prefix.length)});
  }
  return displayProviderError(error);
}
const roleLabels: Record<string,string> = {system:'System',user:'User',assistant:'Assistant',developer:'Developer'};

function NumberField({label,value,onChange,min,max,step=1,disabled=false}:{
  label:string; value:number|undefined|null; onChange:(value:number|undefined)=>void; min:number; max:number; step?:number|'any'; disabled?:boolean;
}) {
  return <label className="ai-preset-field">{label}<Input type="number" min={min} max={max} step={step}
    placeholder={t('Default')} value={value??''} disabled={disabled} onChange={event=>onChange(event.target.value===''?undefined:event.target.valueAsNumber)}/></label>;
}

function PromptEditor({preset,update,disabled}:{preset:Preset;update:(value:Partial<Preset>)=>void;disabled:boolean}) {
  const [selectedOrder,setSelectedOrder]=useState(0);
  const order=preset.order[selectedOrder];
  const patchPrompt=(index:number,patch:Partial<ImportedPrompt>)=>update({prompts:preset.prompts.map((p,i)=>i===index?{...p,...patch}:p)});
  const patchOrder=(entries:typeof order.entries)=>update({order:preset.order.map((row,i)=>i===selectedOrder?{...row,entries}:row)});
  const addPrompt=()=>{
    const identifier=crypto.randomUUID();
    update({prompts:[...preset.prompts,{identifier,name:t('New prompt'),role:'system',content:''}],
      order:order ? preset.order.map((row,i)=>i===selectedOrder?{...row,entries:[...row.entries,{identifier,enabled:true}]}:row)
        : [{characterId:100000,entries:[{identifier,enabled:true}]}]});
  };
  const move=(index:number,direction:number)=>{
    const entries=[...order.entries]; const to=index+direction;
    if(to<0||to>=entries.length)return;
    [entries[index],entries[to]]=[entries[to],entries[index]];patchOrder(entries);
  };
  return <section className="ai-preset-section">
    <h3>{t('Prompts & order')}</h3>
    <p className="ai-help">{t('The narrative workflow applies enabled plain-text prompts and supported native sections in order. The global profile (100001), or a single profile, is used. Mandatory identity, latest event and response constraints remain native. Unsupported markers, macro syntax and depth/trigger injection metadata are retained for export without implementing Tavern behavior.')}</p>
    <div className="ai-preset-actions"><Button disabled={disabled||preset.prompts.length>=512} onClick={addPrompt}>{t('Add prompt')}</Button>
      <Button disabled={disabled||preset.order.length>=512} onClick={()=>{let characterId=100000;while(preset.order.some(row=>row.characterId===characterId))characterId++;update({order:[...preset.order,{characterId,entries:preset.prompts.map(p=>({identifier:p.identifier,enabled:true}))}]});setSelectedOrder(preset.order.length);}}>{t('Add order profile')}</Button></div>
    {preset.prompts.map((p,index)=><details key={p.identifier} className="ai-preset-prompt">
      <summary>{p.name||p.identifier} <span>{p.marker?t('Marker'):t(roleLabels[p.role||'system']??p.role??'System')}</span></summary>
      <div className="ai-preset-grid">
        <label className="ai-preset-field">{t('Name')}<Input value={p.name??''} maxLength={256} disabled={disabled} onChange={e=>patchPrompt(index,{name:e.target.value})}/></label>
        <label className="ai-preset-field">{t('Role')}<select value={p.role??'system'} disabled={disabled} onChange={e=>patchPrompt(index,{role:e.target.value})}>{['system','user','assistant','developer'].map(role=><option key={role} value={role}>{t(roleLabels[role])}</option>)}</select></label>
      </div>
      <label className="ai-checkbox"><input type="checkbox" disabled={disabled} checked={!!p.marker} onChange={e=>patchPrompt(index,{marker:e.target.checked})}/>{t('Marker')}</label>
      <label className="ai-preset-field">{t('Content')}<textarea disabled={disabled} rows={5} maxLength={131072} value={p.content??''} onChange={e=>patchPrompt(index,{content:e.target.value})}/></label>
      <p className="ai-help">{t('ID: {id}', {id:p.identifier})}</p>
      <Button disabled={disabled} onClick={()=>update({prompts:preset.prompts.filter((_,i)=>i!==index),order:preset.order.map(row=>({...row,entries:row.entries.filter(e=>e.identifier!==p.identifier)}))})}>{t('Remove prompt')}</Button>
    </details>)}
    {order&&<div className="ai-preset-order">
      <label className="ai-preset-field">{t('Order profile')}<select disabled={disabled} value={selectedOrder} onChange={e=>setSelectedOrder(Number(e.target.value))}>{preset.order.map((row,i)=><option key={i} value={i}>{t('Character {id}', {id:row.characterId})}</option>)}</select></label>
      {order.entries.map((entry,i)=><div className="ai-preset-order-row" key={i}>
        <label><input type="checkbox" checked={entry.enabled} disabled={disabled} onChange={e=>patchOrder(order.entries.map((row,j)=>i===j?{...row,enabled:e.target.checked}:row))}/>{preset.prompts.find(p=>p.identifier===entry.identifier)?.name||entry.identifier}</label>
        <button type="button" className="icon-button" aria-label={t('Move {name} up', {name:entry.identifier})} disabled={disabled||i===0} onClick={()=>move(i,-1)}>↑</button>
        <button type="button" className="icon-button" aria-label={t('Move {name} down', {name:entry.identifier})} disabled={disabled||i===order.entries.length-1} onClick={()=>move(i,1)}>↓</button>
        <button type="button" className="icon-button" aria-label={t('Remove {name} from order', {name:entry.identifier})} disabled={disabled} onClick={()=>patchOrder(order.entries.filter((_,j)=>i!==j))}>×</button>
      </div>)}
      <label className="ai-preset-field">{t('Add entry')}<select disabled={disabled||order.entries.length>=512} value="" onChange={e=>e.target.value&&patchOrder([...order.entries,{identifier:e.target.value,enabled:true}])}><option value="">{t('Select prompt')}</option>{preset.prompts.filter(p=>!order.entries.some(e=>e.identifier===p.identifier)).map(p=><option key={p.identifier} value={p.identifier}>{p.name||p.identifier}</option>)}</select></label>
      <Button disabled={disabled} onClick={()=>{update({order:preset.order.filter((_,i)=>i!==selectedOrder)});setSelectedOrder(0);}}>{t('Remove order profile')}</Button>
    </div>}
  </section>;
}

export function Presets({client,domain,presets,activePresetId,locked,refresh,model,allowShared}:Props) {
  const locale=useLocale();
  const [editor,setEditor]=useState<Editor|null>(null);
  const [removing,setRemoving]=useState<SavedPreset|null>(null);
  const [exporting,setExporting]=useState<{name:string;json:string}|null>(null);
  const [downloadError,setDownloadError]=useState('');const [downloading,setDownloading]=useState(false);
  const exportText=useRef<HTMLTextAreaElement>(null);
  const [busy,setBusy]=useState(false);const [uncertain,setUncertain]=useState(false);
  const [error,setError]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const disabled=locked||busy||uncertain;
  const personal=presets.filter(p=>!p.builtIn);
  const libraryFull=personal.length>=32;
  const patch=(value:Partial<Preset>)=>setEditor(current=>current?{...current,preset:{...current.preset,...value}}:current);
  const mutate=async(method:string,args:Record<string,unknown>)=>{
    if(!domain||disabled)return;
    setBusy(true);setError('');
    try {
      await domain.request(method,args);
      setEditor(null);setRemoving(null);
      try {await refresh();} catch {setUncertain(true);setError('Saved, but preset list could not be refreshed.');}
    } catch(failure) {
      if((failure instanceof DomainError||failure instanceof BridgeError)&&failure.outcome==='not-started'&&failure.code!=='configuration-write-unknown'){
        setError(failure instanceof DomainError&&failure.code==='configuration-changed'?'Preset changed elsewhere. Close this editor and reopen the latest preset.':failure instanceof DomainError&&['limit-exceeded','configuration-too-large','message-too-large'].includes(failure.code)?'The shared preset library has reached its size or count limit. Remove unused data or presets and try again.':errorText(failure));
      } else {setUncertain(true);setError('Save outcome unknown. Refresh the presets before another change.');}
    } finally {setBusy(false);}
  };
  const importFile=async(file:File)=>{
    if(disabled)return;
    setBusy(true);setError('');
    try {
      if(file.size>1024*1024)throw Error('Preset exceeds 1 MiB.');
      const {ignoredFieldCount,...preset}=importTavernPreset(await file.text(),file.name);
      setEditor({preset,ignoredFieldCount});
    } catch(failure){setError(errorText(failure));}finally{setBusy(false);}
  };
  const download=(preset:Preset)=>{setDownloadError('');setExporting({name:preset.name,json:exportTavernPreset(preset)});};
  const saveFile=async()=>{
    if(!client||!exporting||downloading)return;
    setDownloading(true);setDownloadError('');
    try {
      const name=(exporting.name.replace(/[^\p{L}\p{N} _.-]/gu,'_').slice(0,240)||'preset')+'.json';
      const reference=await uploadAsset(client,new File([exporting.json],name,{type:'application/json'}));
      await client.request('ui.asset-download',{reference,name});
      for(;;){
        const value=await client.request('ui.asset-download-status') as {status:string};
        if(value.status==='failed')throw Error('Download failed.');
        if(value.status!=='pending')break;
        await new Promise(resolve=>setTimeout(resolve,250));
      }
    }catch(failure){setDownloadError(errorText(failure));}
    finally{setDownloading(false);}
  };
  const open=(value:Editor)=>{setError('');setEditor(value);};
  const withSaved=async(id:string,action:(saved:SavedPreset)=>void|Promise<void>)=>{
    if(!domain||disabled)return;
    setBusy(true);setError('');
    try {
      const saved=await domain.request<SavedPreset|null>('get-preset',{id});
      if(!saved)throw Error('Preset no longer exists. Reopen the latest library.');
      await action(saved);
    } catch(failure){setError(errorText(failure));}
    finally{setBusy(false);}
  };
  const preset=editor?.preset;
  const invalidBudget=preset?.contextTokens!=null&&preset.responseTokens!=null&&preset.contextTokens<=preset.responseTokens;
  return <section className="ai-presets" aria-label={t('Generation presets')}>
    <PresetPicker presets={presets} activeId={activePresetId} disabled={disabled}
      onSelect={id=>{if(id===activePresetId)return;if(id)void withSaved(id,expected=>mutate('set-active-preset',{expected,expectedActivePresetId:activePresetId}));else void mutate('set-active-preset',{expected:null,expectedActivePresetId:activePresetId});}}
      onEdit={id=>void withSaved(id,saved=>open({preset:editablePreset(saved),expected:saved}))}
      onDelete={id=>void withSaved(id,setRemoving)}
      onExport={id=>void withSaved(id,download)}/>
    <div className="ai-preset-actions">
      <Button disabled={disabled||libraryFull} onClick={()=>open({preset:newPreset(t('New preset'))})}>{t('New preset')}</Button>
      <Button disabled={disabled||libraryFull} onClick={()=>input.current?.click()}>{t('Import JSON')}</Button>
      <input ref={input} type="file" hidden accept=".json,application/json" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void importFile(file);}}/>
    </div>
    {!editor&&!removing&&error&&<Notice level="error" message={displayError(error)} />}{!editor&&!removing&&error==='shared-settings-write-permission-required'&&<Button disabled={disabled} onClick={allowShared}>{t('Allow shared settings…')}</Button>}
    {uncertain&&<Button disabled={busy} onClick={async()=>{setBusy(true);try{await refresh();setUncertain(false);setError('');setEditor(null);setRemoving(null);}catch(failure){setError(errorText(failure));}finally{setBusy(false);}}}>{t('Refresh saved presets')}</Button>}
    <div className="ai-preset-editor"><Dialog open={!!editor} title={editor?.expected? t('Edit generation preset') : t('New generation preset')} onClose={()=>{if(!busy)setEditor(null);}}>
      {editor&&preset&&<div className="ai-preset-form" role="form" aria-label={t('Generation preset')}>
        {editor.ignoredFieldCount!==undefined&&<Status>{t('Imported Chat Completion preset. {count} unrecognized top-level field(s) were discarded, including any provider/account metadata. Review settings before saving.', {count:editor.ignoredFieldCount})}</Status>}
        <label className="ai-preset-field">{t('Preset name')}<Input required maxLength={256} value={preset.name} disabled={disabled} onChange={e=>patch({name:e.target.value})}/></label>
        <section className="ai-preset-section"><h3>{t('Token budget')}</h3>
          <div className="ai-preset-grid"><NumberField label={t('Maximum context tokens')} min={1} max={MAX_TOKENS} disabled={disabled} value={preset.contextTokens} onChange={contextTokens=>patch({contextTokens})}/><NumberField label={t('Maximum output tokens')} min={1} max={MAX_TOKENS} disabled={disabled} value={preset.responseTokens} onChange={responseTokens=>patch({responseTokens})}/></div>
          {invalidBudget&&<Status error>{t('Leave at least one token for input. Maximum context tokens must exceed maximum output tokens.')}</Status>}
          <p className="ai-help">{t('Leave a field empty to use the default behavior. Limits are not a guarantee that the selected model accepts that many tokens.')}</p>
          {model?.context&&preset.contextTokens&&preset.contextTokens>model.context?<Status>{t('Requested context exceeds this model’s reported context size ({count}).', {count:new Intl.NumberFormat(locale).format(model.context)})}</Status>:null}
        </section>
        <section className="ai-preset-section"><h3>{t('Generation')}</h3>
          <label className="ai-preset-field">{t('Streaming')}<select value={preset.stream==null?'default':String(preset.stream)} disabled={disabled} onChange={e=>patch({stream:e.target.value==='default'?undefined:e.target.value==='true'})}><option value="default">{t('Provider default')}</option><option value="true">{t('On')}</option><option value="false">{t('Off')}</option></select></label>
          <div className="ai-preset-grid">{(Object.keys(samplerLimits) as Sampler[]).map(name=><NumberField key={name} label={t(samplerLabels[name])+(applied.has(name)?'':openrouter.has(name)?' · OpenRouter':t(' · export only'))} disabled={disabled} min={samplerLimits[name][0]} max={samplerLimits[name][1]} step={integers.has(name)?1:'any'} value={preset.samplers[name]} onChange={value=>{const samplers={...preset.samplers};if(value===undefined)delete samplers[name];else samplers[name]=value;patch({samplers});}}/>)}</div>
          <p className="ai-help">{t('Temperature, Top P, frequency and presence penalties, nonnegative seed and stop sequences are sent to supported APIs. Top K (nonnegative), Min P, Top A and repetition penalty up to 2 are also sent to the official OpenRouter endpoint; its selected model must support them. Ollama’s OpenAI-compatible endpoint does not support these extra knobs. Other sampler settings are saved for export only. Streaming off waits for the complete response instead of showing incremental text.')}</p>
          <h4>{t('Stop sequences')}</h4>{preset.stops.map((stop,i)=><div className="ai-preset-stop" key={i}><Input aria-label={t('Stop sequence {index}', {index:i+1})} disabled={disabled} value={stop} maxLength={1024} onChange={e=>patch({stops:preset.stops.map((s,j)=>i===j?e.target.value:s)})}/><Button disabled={disabled} onClick={()=>patch({stops:preset.stops.filter((_,j)=>i!==j)})}>{t('Remove')}</Button></div>)}<Button disabled={disabled||preset.stops.length>=64} onClick={()=>patch({stops:[...preset.stops,'']})}>{t('Add stop sequence')}</Button>
        </section>
        <PromptEditor preset={preset} update={patch} disabled={disabled}/>
        {error&&<Notice level="error" message={displayError(error)} />}{error==='shared-settings-write-permission-required'&&<Button disabled={disabled} onClick={allowShared}>{t('Allow shared settings…')}</Button>}
        <footer><Button disabled={busy} onClick={()=>setEditor(null)}>{t('Cancel')}</Button><Button className="primary" disabled={disabled||invalidBudget||!preset.name.trim()} onClick={event=>{const form=event.currentTarget.closest('.ai-preset-form');if(!form||Array.from(form.querySelectorAll('input')).some(field=>!field.reportValidity()))return;void mutate(editor.expected?'edit-preset':'add-preset',{preset:{...preset,name:preset.name.trim()},...(editor.expected?{expected:editor.expected}:{})});}}>{t('Save preset')}</Button></footer>
      </div>}
    </Dialog></div>
    <div className="ai-preset-editor"><Dialog open={!!exporting} title={t('Export generation preset')} onClose={()=>{if(!downloading)setExporting(null);}}>
      {exporting&&<><p className="ai-help">{t('This sanitized Chat Completion JSON can be saved as {name}.json. Connection and account metadata are not included.', {name:exporting.name})}</p>
        <label className="ai-preset-field">{t('JSON')}<textarea ref={exportText} readOnly rows={15} value={exporting.json}/></label>
        {downloadError&&<><Notice level="error" message={displayError(downloadError)} /><Button disabled={downloading} onClick={()=>void client?.request('ui.request-permissions',{componentId:'settings',reuseAcrossScopes:true,runtime:['asset-import','asset-read'],httpOrigins:[],secretRead:[]}).catch(failure=>setDownloadError(errorText(failure)))}>{t('Allow file export…')}</Button></>}
        <footer><Button disabled={downloading} onClick={()=>setExporting(null)}>{t('Close')}</Button><Button disabled={downloading} onClick={()=>{exportText.current?.focus();exportText.current?.select();}}>{t('Select JSON to copy')}</Button><Button className="primary" disabled={downloading||!client} onClick={()=>void saveFile()}>{downloading? t('Preparing download…') : t('Download JSON')}</Button></footer></>}
    </Dialog></div>
    <Dialog open={!!removing} title={t('Delete generation preset')} onClose={()=>{if(!busy)setRemoving(null);}}>
      <p>{t('Delete {name}?', {name:removing?.name ?? ''})} {removing?.id===activePresetId?t('Home and Worlds will return to provider defaults.'):''}</p>{error&&<Notice level="error" message={displayError(error)} />}{error==='shared-settings-write-permission-required'&&<Button disabled={disabled} onClick={allowShared}>{t('Allow shared settings…')}</Button>}
      <footer><Button disabled={busy} onClick={()=>setRemoving(null)}>{t('Cancel')}</Button><Button disabled={disabled} onClick={()=>removing&&void mutate('delete-preset',{expected:removing})}>{t('Delete preset')}</Button></footer>
    </Dialog>
  </section>;
}
