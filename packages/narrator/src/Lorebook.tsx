import {useEffect, useMemo, useState} from 'react';
import type {Client} from '@rintawa/bridge';
import {Button, Dialog, Icon, Status, readTextAsset} from '@rintawa/ui';
import type {TextSelection} from '@rintawa/ui/translation';
import {groupLimitations} from './lore-index';
import {LoreActions,LoreEditor,useLoreList,loreError,type LoreRecord} from '@rintawa/ui/lorebook';
import {modePatch,keywordPatch,type LoreEdit} from '@rintawa/ui/lore-index';
import {t} from './i18n';
import './lorebook.css';

const title = (entry: LoreRecord, index: number) => entry.name.trim() || t('Lore {count}', {count:index+1});
const perPage = 20;

export function BookSummary({rows, open, disabled}: {rows:LoreRecord[]; open:()=>void; disabled:boolean}) {
  const enabled = rows.filter(row=>row.enabled).length;
  return <button type="button" className="book-summary" onClick={open} disabled={disabled}>
    <span className="book-cover"><Icon name="book" size={24}/></span>
    <span><strong>{t('Lorebook')}</strong><small>{t('{active} of {total} enabled',{active:enabled,total:rows.length})}</small></span>
    <Icon name="arrow"/>
  </button>;
}

export function ImportReview({paths,rows,accepted,accept,open,disabled}: {
  paths:string[]; rows:LoreRecord[]; accepted:boolean; accept:(value:boolean)=>void; open:(index:number)=>void; disabled:boolean;
}) {
  const issues = useMemo(()=>groupLimitations(paths),[paths]);
  const indexById = new Map(rows.map((row,index)=>[row.id,index]));
  const [expanded,setExpanded]=useState('');
  const [query,setQuery]=useState('');
  const term=query.trim().toLowerCase();
  return <section className="setup-warning import-review" aria-label={t('Import limitations')}>
    <details>
      <summary><Icon name="chevron" size={17}/>{t('Import limitations')}<span>{paths.length || null}</span></summary>
      <p className="setup-note">{t('These imported fields are preserved in the source file but are not used by the story.')}</p>
      {issues.map(({label,items})=>{
        const active=expanded===label;
        const matches=active ? items.filter(({entry,path})=>!term || path.toLowerCase().includes(term)
          || (entry!==undefined && rows[indexById.get(String(entry)) ?? -1]?.name.toLowerCase().includes(term))) : [];
        return <details key={label} open={active} onToggle={e=>{
          if(e.currentTarget.open){setExpanded(label);setQuery('');}
          else setExpanded(old=>old===label?'':old);
        }}>
          <summary><Icon name="chevron" size={15}/>{t(label)}<span>{active&&term?matches.length+' / ':''}{items.length}</span></summary>
          {active&&<>
            {items.length>perPage&&<input type="search" aria-label={t('Search')} placeholder={t('Search')}
              value={query} onChange={e=>setQuery(e.target.value)}/>}
            <ul>{matches.map(({entry,path})=>{
              const index=indexById.get(String(entry));
              return <li key={path}>
                {index!==undefined ? <button type="button" disabled={disabled} onClick={()=>open(index)}>
                  <strong>{title(rows[index],index)}</strong><small>{path}</small><Icon name="arrow" size={16}/>
                </button> : path==='extensions'?t('Extra card settings (extensions)'):path==='data.avatar'?t('Card avatar metadata (avatar)'):path}
              </li>;
            })}</ul>
          </>}
        </details>;
      })}
    </details>
    <label className="checkbox-label"><input type="checkbox" checked={accepted} disabled={disabled}
      onChange={e=>accept(e.target.checked)}/>{t('Start with these limitations')}</label>
  </section>;
}

type Props = {
  rows:LoreRecord[];
  initial:number|null;
  texts:Record<string,string>;
  client:Client;
  disabled:boolean;
  update:(patches:ReadonlyMap<string,Partial<LoreRecord>|null>)=>void;
  create:()=>string;
  write:(id:string,text:string)=>void;
  translate:(selection:TextSelection)=>void;
  close:()=>void;
};

export function Lorebook({rows,initial,texts,client,disabled,update,create,write,translate,close}:Props) {
  const [opened,setOpened]=useState(rows[initial??0]?.id);
  const [detail,setDetail]=useState(initial!==null);
  const [selected,setSelected]=useState(new Set<string>());
  const [error,setError]=useState('');
  const [canCreate,setCanCreate]=useState(false);
  useEffect(()=>{
    let active=true;
    void client.request('runtime-context.selected-providers',{id:'rintawa.world-atlas',version:1})
      .then(providers=>{if(active)setCanCreate(Array.isArray(providers)&&providers.length===1);})
      .catch(()=>{if(active)setCanCreate(false);});
    return ()=>{active=false;};
  },[client]);
  const openedIndex=rows.findIndex(item=>item.id===opened);
  const browser=useLoreList(rows,initial,openedIndex);
  const index=openedIndex>=0?openedIndex:browser.visible[0];
  const row=rows[index];
  const content=useLoreContent(client,row,texts[row?.id]);
  const chosen=rows.filter(item=>selected.has(item.id));
  const hiddenCount=chosen.length-browser.matches.filter(i=>selected.has(rows[i].id)).length;
  const canEnable=(item:LoreRecord)=>!!(texts[item.id]??item.content);
  function apply(targets:LoreRecord[],action:LoreEdit) {
    setError('');
    try {
      const patches=new Map<string,Partial<LoreRecord>|null>();
      for(const item of targets) {
        if(action==='delete')patches.set(item.id,null);
        else if('mode' in action) {
          const patch=modePatch(action.mode);
          if(patch.enabled&&!canEnable(item))throw Error('Add text before enabling empty notes.');
          patches.set(item.id,patch);
        } else {
          const patch=keywordPatch(item,action);
          if(patch)patches.set(item.id,patch);
        }
      }
      if(patches.size)update(patches);
      if(action==='delete'){
        setSelected(new Set());
        if(opened&&patches.has(opened))setDetail(false);
      }
    } catch(e) {
      setError(e instanceof Error?e.message:String(e));
    }
  }
  function add() {
    setOpened(create());
    setDetail(true);
    browser.setGroup('All entries');
    browser.setQuery('');
    browser.setPage(null);
  }
  return <Dialog open title={t('Lorebook')} onClose={close} headerActions={<div className="book-dialog-actions">
    {chosen.length?<LoreActions rows={chosen} hiddenCount={hiddenCount} disabled={disabled} canRemove
      clear={()=>setSelected(new Set())} apply={action=>apply(chosen,action)}/>:canCreate&&
      <Button className="primary" disabled={disabled||rows.length>=1024} onClick={add}>
        <Icon name="plus" size={16}/>{t('New note')}
      </Button>}
  </div>}>
    <div className="book-dialog-body">
      {error&&<Status error>{t(error)}</Status>}
      <LoreEditor browser={browser} index={index} detail={detail} disabled={disabled}
        select={i=>{setOpened(rows[i].id);setDetail(true);}} selection={{ids:selected,change:setSelected}}
        cycle={(i,mode)=>apply([rows[i]],{mode})} editor={row?{
          row,title:title(row,index),newEntry:row.id.startsWith('draft-')&&!row.name,canEnable:canEnable(row),
          back:()=>setDetail(false),
          patch:change=>{setOpened(row.id);update(new Map([[row.id,change]]));},
          text:content.text===undefined?undefined:{value:content.text,replace:text=>write(row.id,text),translate},
          loading:content.error?<div><Status error>{content.error}</Status><Button onClick={content.retry}>{t('Retry')}</Button></div>:
            <Status>{t('Loading…')}</Status>,
          error:loreError(row,texts[row.id]),
        }:undefined}/>
    </div>
  </Dialog>;
}

function useLoreContent(client:Client,entry:LoreRecord|undefined,value?:string) {
  const [result,setResult]=useState<{asset:NonNullable<LoreRecord['content']>;text?:string;error?:string}>();
  const [attempt,setAttempt]=useState(0);
  const asset=entry?.content;
  useEffect(()=>{
    if(value!==undefined||!asset)return;
    const controller=new AbortController();
    const {signal}=controller;
    void readTextAsset(client,asset,{signal,mediaTypes:['text/plain'],maximumBytes:4194304}).then(
      text=>{if(!signal.aborted)setResult({asset,text});},
      e=>{if(!signal.aborted)setResult({asset,error:e instanceof Error?e.message:String(e)});},
    );
    return ()=>controller.abort();
  },[client,asset,value,attempt]);
  const loaded=result?.asset===asset?result:undefined;
  return {text:value??(asset?loaded?.text:''),error:loaded?.error,
    retry:()=>{setResult(undefined);setAttempt(previous=>previous+1);}};
}
