import {useEffect, useId, useRef, useState} from 'react';
import {getLocale, type Client, type AssetRef} from '@rintawa/bridge';
import {Button, Dialog, Icon, Status, readTextAsset} from './index';
import {checkpoint, translatePassages, type Passage} from './translation-passages';
import {usePresentationTranslator} from './Notifications';
import './translation.css';
import {translationProvider, type TranslationOptions} from './translation-engine';

const translationErrors:Record<string,string>={
  'invalid-translation':'Invalid translation response. Retry the unfinished part.',
  'missing-translator':'Enable Translator in this World.',
  ...Object.fromEntries(['translation-unavailable','credentials-required','invalid-endpoint',
    'configuration-changed','secret-read-permission-required'].map(code=>[code,'Check the connection in Settings → Translator.'])),
  'catalog-unavailable':'Check that Translator is enabled with the same build in General and this World under Manage → Packages.',
  'catalog-permission-required':'Allow access in Settings → Translator.',
  'quota-exceeded':'Translation quota exceeded.',
  'translation-rejected':'Check the language pair and provider settings.',
  'http-permission-required':'Allow access in Settings → Translator.',
  'inference-unavailable':'Check your AI connection and model, then try again.',
  'inference-denied':'Translator needs the AI provider’s “generate” permission.',
  'access-denied':'This editor needs permission to translate.',
};
type Section = 'profile' | 'scenario' | 'instructions' | 'openings' | 'lore';
export type TranslationField = { section:Section; label:string; asset:AssetRef; replace:(asset:AssetRef)=>void };
const sections: Record<Section,string> = {
  profile:'Narrator', scenario:'Story premise', instructions:'Instructions',
  openings:'Openings', lore:'Lorebook',
};
const languages=['ar','zh','cs','nl','en','fi','fr','de','hi','hu','id','it','ja','ko','pl','pt','ru','es','sv','tr','uk','vi'];
export type TranslationSession={
  assets:string;
  options:TranslationOptions;
  revision:string;
  selected:Set<Section>;
  allGreetings:boolean;
  cache:ReturnType<typeof checkpoint>;
  done:number;
  total:number;
};

// Optional consumers can omit the action when this World has no Translator or admission.
export function useTranslationAccess(client:Client) {
  const [allowed,setAllowed]=useState(false);
  useEffect(()=>{
    let active=true;
    void translationProvider(client).then(()=>{if(active)setAllowed(true);})
      .catch(()=>{if(active)setAllowed(false);});
    return ()=>{active=false;};
  },[client]);
  return allowed;
}

export type TextSelection = {label:string; value:string; replace:(text:string)=>void};
type Props={
  session:{current:TranslationSession|null};
  client:Client;
  close:()=>void;
} & (
  | {text:TextSelection; fields?:never; openingId?:never; reviewed?:never; apply?:never}
  | {text?:never; fields:TranslationField[]; openingId:string|null; reviewed:boolean; apply:(changes:Map<TranslationField,string>)=>Promise<void>}
);

export function TranslationDialog({session,client,text,fields=[],openingId,reviewed,close,apply}:Props) {
  const t=usePresentationTranslator();
  const describe=(field:TranslationField)=>field.section==='openings' ? t('Opening')+' · '+field.label
  : field.section==='lore' ? field.label : t(field.label);
  const locale=getLocale();
  const names=new Intl.DisplayNames([locale],{type:'language'});
  const assets=text ? text.value : JSON.stringify([openingId,...fields.map(f=>[f.section,f.asset.digest])]);
  const [previous]=useState(()=>session.current?.assets===assets?session.current:null);
  const [options,setOptions]=useState<TranslationOptions>(previous?.options??{source:'auto',target:locale.split('-')[0],engine:'connection'});
  const [selected,setSelected]=useState(()=>previous?.selected??new Set(fields.map(f=>f.section)));
  const greetings=fields.filter(f=>f.section==='openings');
  const [allGreetings,setAllGreetings]=useState(previous?.allGreetings??true);
  const greeting=greetings.find(f=>f.label===openingId)??greetings[0];
  const [preview,setPreview]=useState<Passage[]>([]);
  const [index,setIndex]=useState(0);
  const [progress,setProgress]=useState<{done:number;total:number}|null>(previous);
  const [running,setRunning]=useState(false);
  const [retrying,setRetrying]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [provider,setProvider]=useState<Awaited<ReturnType<typeof translationProvider>>>();
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    let disposed=false;
    setError('');
    void translationProvider(client).then(catalog=>{
      if(disposed)return;
      setProvider(catalog);
      if(previous && session.current===previous && previous.revision===catalog.revision)return;
      if(previous && session.current===previous){
        session.current=null;
        setProgress(null);
        setError('configuration-changed');
      }
      const connection=catalog.connections.find(row=>row.id===catalog.primary)??catalog.connections[0];
      setOptions(previous=>({...previous,engine:catalog.primary==='ai'||!connection?'ai':'connection',connection:connection?.id}));

    }).catch(e=>{if(!disposed)setError(translationErrors[e.message]?e.message:'missing-translator');});
    return ()=>{disposed=true;};
  },[client,previous,reload,session]);
  const destination=provider?.connections.find(row=>row.id===options.connection);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const chosen=fields.filter(f=>selected.has(f.section)&&(f.section!=='openings'||allGreetings||f===greeting));
  const unique=[...new Map(chosen.map(f=>[f.asset.digest,f.asset])).values()];
  const size=text ? new TextEncoder().encode(text.value).length : unique.reduce((sum,a)=>sum+Number(a.size),0);
  const current=preview[index];
  const stop=()=>{if(!saving){active.current?.abort();close();}};
  async function start(){
    if(active.current||!provider)return;
    const controller=new AbortController();
    active.current=controller;
    const {signal}=controller;
    const job=progress&&session.current?session.current:{
      assets,options,selected,allGreetings,revision:provider.revision,cache:checkpoint(),done:0,total:0,
    };
    session.current=job;
    setError('');setRunning(true);setProgress({done:job.done,total:job.total});
    try{
      const texts:string[]=text ? [text.value] : [];
      for(const asset of unique){
        signal.throwIfAborted();
        texts.push(await readTextAsset(client,asset,{signal,mediaTypes:['text/plain'],maximumBytes:4194304}));
      }
      const results=await translatePassages(texts,async(batch,abort)=>{
        try{return await provider.translate(options,batch,abort);}
        catch(e){
          if(options.engine==='ai'||!(e instanceof Error)||e.message!=='translation-unavailable')throw e;
          abort.throwIfAborted();
          setRetrying(true);
          await new Promise<void>(resolve=>{
            const finish=()=>{clearTimeout(timer);abort.removeEventListener('abort',finish);resolve();};
            const timer=setTimeout(finish,3000);
            abort.addEventListener('abort',finish,{once:true});
          });
          setRetrying(false);
          abort.throwIfAborted();
          return provider.translate(options,batch,abort);
        }
      },signal,(done,total)=>{
        job.done=done;job.total=total;
        setProgress({done,total});
      },options.engine==='ai'?'ai':'service',job.cache);
      signal.throwIfAborted();
      const byDigest=new Map(unique.map((a,i)=>[a.digest,results[i]]));
      setIndex(0);
      setPreview(text ? results : chosen.map(field=>byDigest.get(field.asset.digest)!));
    }catch(e){
      if(!signal.aborted){
        if(e instanceof Error&&e.message==='configuration-changed'){setProvider(undefined);setReload(n=>n+1);}
        else setError(e instanceof Error?e.message:String(e));
      }
    }finally{
      active.current=null;setRunning(false);
    }
  }
  async function save(){
    setSaving(true);setError('');
    try{
      if(text) text.replace(current.translated);
      else {
        const changes=new Map<TranslationField,string>();
        preview.forEach((row,i)=>{if(row.original!==row.translated)changes.set(chosen[i],row.translated);});
        await apply(changes);
      }
      session.current=null;close();
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setSaving(false);}
  }
  function resetCheckpoint(){
    if(!progress)return;
    session.current=null;setProgress(null);setError('');
  }
  function changeOptions(next:TranslationOptions){resetCheckpoint();setOptions(next);}
  const language=(key:'source'|'target')=><select className="rtw-input" disabled={running}
    aria-label={t(key==='source'?'From':'To')} value={options[key]} onChange={e=>changeOptions({...options,[key]:e.target.value})}>
    {key==='source'&&<option value="auto">{t('Detect language')}</option>}
    {languages.map(code=><option key={code} value={code}>{names.of(code)}</option>)}
  </select>;
  return <Dialog open title={text ? t('Translate')+' · '+text.label : t('Translate card')} onClose={stop}>
    <div className="card-translation">
      {current ? <>
        {!text&&<select className="rtw-input" aria-label={t('Preview')} value={index} onChange={e=>setIndex(Number(e.target.value))}>
          {chosen.map((field,i)=><option value={i} key={i}>{i+1} / {preview.length} · {describe(field)}</option>)}
        </select>}
        <div key={index} className="translation-comparison">
          <section><strong>{t('Original')}</strong><p dir="auto">{current.original}</p></section>
          <section><strong>{names.of(options.target)}</strong><p dir="auto">{current.translated}</p></section>
        </div>
        {reviewed && <p className="setup-warning">{t('Applying the translation clears the previous analysis.')}</p>}
        <footer><Button disabled={saving} onClick={()=>{setPreview([]);setError('');}}>{t('Back')}</Button>
          <Button className="primary" disabled={saving} onClick={()=>void save()}><Icon name="check"/>{t(saving?'Saving draft…':'Apply translation')}</Button></footer>
      </> : <>
        <div className="translation-languages">{language('source')}
          <button className="icon-button" disabled={running||options.source==='auto'} aria-label={t('Swap languages')}
            onClick={()=>changeOptions({...options,source:options.target,target:options.source})}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7h18l-4-4M21 17H3l4 4"/></svg>
          </button>{language('target')}
        </div>
        {provider&&<select aria-label={t('Translator')} className="rtw-input" disabled={running}
          value={options.engine==='ai'?'ai':options.connection??''}
          onChange={event=>{
            const id=event.target.value;
            changeOptions({...options,engine:id==='ai'?'ai':'connection',connection:id==='ai'?undefined:id});
          }}>
          {provider.connections.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}
          <option value="ai">{provider.model?'AI Provider · '+provider.model:'AI Provider'}</option>
        </select>}
        <small className="translation-origin">{options.engine==='ai'?t('Uses model tokens'):destination?.endpoint}</small>
        {!text&&<div className="translation-sections">
          {Object.entries(sections).map(([key,label])=>{
            const section=key as Section;
            const count=fields.filter(f=>f.section===section).length;
            return count>0&&<div key={section}><label>
              <input type="checkbox" disabled={running} checked={selected.has(section)} onChange={()=>{
                resetCheckpoint();const next=new Set(selected);if(!next.delete(section))next.add(section);setSelected(next);
              }}/>{t(label)}</label>
              {section==='openings'&&count>1?<select className="rtw-input" aria-label={t(label)}
                value={allGreetings?'all':'one'} disabled={running||!selected.has(section)}
                onChange={e=>{resetCheckpoint();setAllGreetings(e.target.value==='all');}}>
                <option value="one">{t(greeting.label===openingId?'Selected opening':'First opening')}</option>
                <option value="all">{t('All openings')} · {count}</option>
              </select>:<small>{count}</small>}
            </div>;
          })}
        </div>}
        {size>16777216&&<Status error>{t('Select fewer sections.')}</Status>}
        {progress&&<div className="translation-meter" role="status">
          {t(!running?'Paused':retrying?'Retrying…':text||progress.total?'Translating…':'Reading card…')}
          <progress aria-label={t('Translating…')} max={progress.total||1} value={progress.total||!running?progress.done:undefined}/>
          {progress.total>0&&<span>{progress.done} / {progress.total}</span>}
        </div>}
        <footer>
          <small>{(size/1024).toFixed(1)} KiB</small>
          {!provider&&error?<Button onClick={()=>setReload(n=>n+1)}>{t('Retry')}</Button>:running?<Button onClick={()=>active.current?.abort()}>{t('Pause')}</Button>:
            <Button className="primary" disabled={!provider||options.engine==='connection'&&!destination||size>16777216||!size||options.source===options.target} onClick={()=>void start()}>
              {t(progress?(progress.done===progress.total&&progress.total?'Preview':'Resume'):'Translate')}<Icon name="arrow"/></Button>}
        </footer>
      </>}
      {error&&<Status error>{t(translationErrors[error]??error)}</Status>}
    </div>
  </Dialog>;
}

type EditorProps = TextSelection & {
  id?: string;
  disabled: boolean;
  translate?: (selection: TextSelection) => void;
};

export function TextEditor({label, value, replace, translate, disabled, id}: EditorProps) {
  const t=usePresentationTranslator();
  const generated = useId();
  return <div className="setup-text">
    <div className="setup-text-heading">
      <label htmlFor={id ?? generated}>{label}</label>
      {translate && !!value.trim() && <button type="button" className="text-translate" disabled={disabled}
        onClick={()=>translate({label, value, replace})}>
        <Icon name="world" size={15}/>{t('Translate')}
      </button>}
    </div>
    <textarea id={id ?? generated} dir="auto" disabled={disabled} value={value} onChange={e=>replace(e.target.value)}/>
  </div>;
}
