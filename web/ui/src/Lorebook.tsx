import {useEffect,useMemo,useRef,useState,type ReactNode,type ComponentProps} from 'react';
import {Icon,Status} from './index';
import {usePresentationTranslator} from './Notifications';
import {activation,filterLore,groups,modeOf,modePatch,modes,nextMode,toggleRange,type LoreMode,type Group,type Lore,type LoreSummary,type LoreRecord} from './lore-index';
import './lorebook.css';
import {TextEditor,type TextSelection} from './TranslationDialog';
export {LoreActions} from './LoreActions';

export {loreError,newLore,type LoreRecord} from './lore-index';
const perPage=20;

export function useLoreList(rows:LoreSummary[],initial:number|null,selected=-1) {
  const [query,setQuery]=useState('');
  const [group,setGroup]=useState<Group>('All entries');
  const [page,setPage]=useState<number|null>(Math.floor((initial??0)/perPage));
  const matches=useMemo(()=>filterLore(rows,query,group),[rows,query,group]);
  const preferred=page??Math.max(0,Math.floor(matches.indexOf(selected)/perPage));
  const current=Math.min(preferred,Math.max(0,Math.ceil(matches.length/perPage)-1));
  const start=current*perPage;
  const visible=matches.slice(start,start+perPage);
  return {query,setQuery,group,setGroup,setPage,current,start,matches,visible,rows};
}

type Selection = {ids:ReadonlySet<string>; change:(ids:Set<string>)=>void};

export function LoreList({browser,index,select,onBrowse,detail,disabled=false,selection,cycle}:{
  selection?:Selection; cycle?:(i:number,mode:LoreMode)=>void;
  browser:ReturnType<typeof useLoreList>; index:number; select:(i:number)=>void;
  onBrowse?:()=>void; detail:boolean; disabled?:boolean;
}) {
  const t=usePresentationTranslator();
  const {query,setQuery,group,setGroup,setPage,current,start,matches,visible,rows}=browser;
  const anchor=useRef<string|null>(null);
  const matching=useMemo(()=>matches.map(i=>rows[i].id),[matches,rows]);
  const checked=selection?matching.filter(id=>selection.ids.has(id)).length:0;
  function toggle(id:string,shift:boolean) {
    if(!selection)return;
    selection.change(toggleRange(selection.ids,matching,id,shift&&anchor.current||undefined));
    if(!shift||!anchor.current)anchor.current=id;
  }
  function toggleAll() {
    if(!selection)return;
    const next=new Set(selection.ids);
    for(const id of matching) {
      if(checked===matching.length)next.delete(id);
      else next.add(id);
    }
    anchor.current=null;
    selection.change(next);
  }
  const title=(entry:LoreSummary,i:number)=>entry.name.trim()||t('Lore {count}',{count:i+1});
  function browse(nextQuery:string,nextGroup:Group) {
    setQuery(nextQuery);
    setGroup(nextGroup);
    setPage(null);
    onBrowse?.();
  }
  function turn(nextPage:number) {
    setPage(nextPage);
    onBrowse?.();
  }
  const list = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const pane=list.current, active=pane?.querySelector('[aria-current=true]');
    if(!pane||!active)return;
    const bounds=pane.getBoundingClientRect(), target=active.getBoundingClientRect();
    if(target.top<bounds.top)pane.scrollTop+=target.top-bounds.top;
    else if(target.bottom>bounds.bottom)pane.scrollTop+=target.bottom-bounds.bottom;
  },[current,group,query,detail,index]);
  return <aside aria-label={t('Lorebook')}>
    <div className="book-tools">
      <div className="book-search">
        <Icon name="search" size={17}/><input type="search" placeholder={t('Name or keyword')} aria-label={t('Name or keyword')}
          value={query} onChange={e=>browse(e.target.value,group)}/>
      </div>
      <div className="book-filter">
      {selection&&<label className="book-pick" title={t('Select all results')}>
        <input type="checkbox" aria-label={t('Select all results')} disabled={disabled||!matching.length}
          ref={node=>{if(node)node.indeterminate=checked>0&&checked<matching.length;}}
          checked={!!matching.length&&checked===matching.length} onChange={toggleAll}/>
      </label>}
      <select value={group} aria-label={t('Activation')} onChange={e=>browse(query,e.target.value as Group)}>
        {groups.map(g=><option key={g} value={g}>{t(g)} · {g==='All entries'?rows.length:rows.filter(r=>activation(r)===g).length}</option>)}
      </select>
      </div>
    </div>
    <div className="book-list" ref={list} key={JSON.stringify([current,group,query])}>
      {visible.map(i=>{
        const entry=rows[i], mode=activation(entry);
        const label=title(entry,i), next=nextMode(entry);
        const hint=t(modes[modeOf(entry)])+' → '+t(modes[next]);
        return <div className="book-row" key={entry.id} data-selected={selection?.ids.has(entry.id)}>
          {selection?<label className="book-pick">
            <input type="checkbox" aria-label={label} checked={selection.ids.has(entry.id)} disabled={disabled}
              onChange={e=>toggle(entry.id,(e.nativeEvent as MouseEvent).shiftKey)}/>
          </label>:<span className="book-index">{i+1}</span>}
          <button className="book-open" disabled={disabled} type="button" aria-current={i===index}
            onClick={e=>selection&&(e.ctrlKey||e.metaKey||e.shiftKey)?toggle(entry.id,e.shiftKey):select(i)}>
            <strong>{label}</strong><small>{[...entry.keys,...entry.secondaryKeys].join(' · ')||t(mode)}</small>
          </button>
          {cycle?<button className="book-cycle" type="button" disabled={disabled}
            title={hint} aria-label={label+' · '+hint} onClick={()=>cycle(i,next)}>
            <span className="book-dot" data-mode={modeOf(entry)}/>
          </button>:<span className="book-dot" data-mode={modeOf(entry)} title={t(mode)}/>}
        </div>;
      })}
      {!matches.length && <Status>{t('No matching entries.')}</Status>}
    </div>
    <nav className="book-pages">
      <button className="icon-button" disabled={!current} aria-label={t('Back')} onClick={()=>turn(current-1)}><Icon name="chevron"/></button>
      <span>{matches.length?start+1:0}–{start+visible.length} / {matches.length}</span>
      <button className="icon-button" disabled={start+perPage>=matches.length} aria-label={t('Next')} onClick={()=>turn(current+1)}><Icon name="chevron"/></button>
    </nav>
  </aside>;
}

export function LoreModeSelect({mode,change,disabled,canEnable=true}:{
  mode?:LoreMode;change:(mode:LoreMode)=>void;disabled?:boolean;canEnable?:boolean;
}) {
  const t=usePresentationTranslator();
  return <label className="book-mode">
    {mode&&<span className="book-dot" data-mode={mode}/>}
    <select aria-label={t('Activation')} value={mode??''} disabled={disabled}
      onChange={event=>change(event.target.value as LoreMode)}>
      {!mode&&<option value="" disabled>{t('Activation')}</option>}
      {Object.entries(modes).map(([value,label])=>
        <option key={value} value={value} disabled={!canEnable&&value!=='disabled'}>{t(label)}</option>)}
    </select>
  </label>;
}

export function LoreHeader({row,title,back,patch,canEnable,newEntry=false,disabled=false}:{
  row:Lore; title:string; back:()=>void; patch:(change:Partial<Lore>)=>void;
  canEnable:boolean; newEntry?:boolean; disabled?:boolean;
}) {
  const t=usePresentationTranslator();
  const [editing,setEditing]=useState(newEntry);
  return <fieldset className="book-header" disabled={disabled}>
    <button className="book-back" onClick={back}><Icon name="chevron" size={16}/>{t('Back')}</button>
    <div className="book-title">
      <h3>{title}</h3>
      <div className="book-controls">
        <LoreModeSelect mode={modeOf(row)} canEnable={canEnable} change={mode=>patch(modePatch(mode))}/>
        <button className="icon-button" aria-expanded={editing} aria-label={t('Settings')} title={t('Settings')} onClick={()=>setEditing(!editing)}>
          <Icon name={editing?'check':'settings'} size={16}/>
        </button>
      </div>
    </div>
    {!editing&&row.caseSensitive&&<small>{t('Case sensitive')}</small>}
    {editing&&<div className="book-options">
      <input autoFocus={newEntry} className="rtw-input" aria-label={t('Name')} placeholder={t('Name')} value={row.name}
        onChange={e=>{if(new TextEncoder().encode(e.target.value).length<=256)patch({name:e.target.value});}}/>
      {([['selective','Require secondary keyword'],['caseSensitive','Case sensitive']] as const).map(([key,label])=>
        <label key={key}><input type="checkbox" checked={row[key]} onChange={e=>patch({[key]:e.target.checked})}/>{t(label)}</label>)}
    </div>}
    {(['keys','secondaryKeys'] as const).map(field=>{
      const keys=row[field];
      if(!keys.length&&!editing)return null;
      const label=t(field==='keys'?'Keywords':'Secondary keywords');
      return <div className="book-terms" key={field}>
        <strong>{label}</strong>
        {keys.map((key,n)=><span key={n}>{key}{editing&&
          <button className="icon-button" aria-label={t('Remove')+' · '+key} onClick={()=>patch({[field]:keys.filter((_,i)=>i!==n)})}>
            <Icon name="close" size={13}/>
          </button>}</span>)}
        {editing&&keys.length<32&&<KeywordInput label={label} add={key=>patch({[field]:[...keys,key]})}/>}
      </div>;
    })}
  </fieldset>;
}

function KeywordInput({label,add}:{label:string;add:(key:string)=>void}) {
  const t=usePresentationTranslator();
  const [input,setInput]=useState('');
  const value=input.trim();
  function commit(){
    if(!value)return;
    add(value);
    setInput('');
  }
  return <div className="book-add">
    <input aria-label={label} placeholder={label} value={input} onBlur={commit}
      onChange={e=>{if(new TextEncoder().encode(e.target.value).length<=256)setInput(e.target.value);}}
      onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();commit();}}}/>
    <button type="button" className="icon-button" disabled={!value} aria-label={t('Add keyword')} onClick={commit}><Icon name="plus" size={14}/></button>
  </div>;
}

export const loreLimits = {
  priority:['Priority',-10000,10000],
  order:['Order',-1000000,1000000],
  scanDepth:['Scan depth (messages)',0,256],
  tokenBudget:['Token budget (conservative UTF-8 byte bound)',0,65536],
} as const;
export const loreNumericFields=Object.keys(loreLimits) as (keyof typeof loreLimits)[];

function Advanced({row,patch,disabled}:{row:LoreRecord;patch:(change:Partial<LoreRecord>)=>void;disabled:boolean}) {
  const t=usePresentationTranslator();
  return <details className="book-advanced">
    <summary>{t('Advanced settings')}</summary>
    <fieldset className="book-fields" disabled={disabled}>
      <label>{t('Position')}
        <select className="rtw-input" value={row.position} onChange={e=>patch({position:e.target.value as LoreRecord['position']})}>
          <option value="before-character">{t('Before character')}</option>
          <option value="after-character">{t('After character')}</option>
        </select>
      </label>
      {loreNumericFields.map(key=>{
        const [label,min,max]=loreLimits[key];
        return <label key={key}>{t(label)}
          <input className="rtw-input" type="number" value={row[key]} min={min} max={max}
            onChange={e=>patch({[key]:Number(e.target.value)})}/>
        </label>;
      })}
    </fieldset>
  </details>;
}

type EntryEditor = Omit<ComponentProps<typeof LoreHeader>,'row'|'patch'|'disabled'> & {
  row:LoreRecord;
  patch:(change:Partial<LoreRecord>)=>void;
  text?:{value:string;replace:(value:string)=>void;translate?:(selection:TextSelection)=>void};
  loading?:ReactNode;
  error?:string|null;
  footer?:ReactNode;
};

export function LoreEditor({editor,busy,...list}:ComponentProps<typeof LoreList>&{
  editor?:EntryEditor; busy?:boolean;
}) {
  const t=usePresentationTranslator();
  return <div className="book-layout" data-detail={list.detail&&!!editor} aria-busy={busy}>
    <LoreList {...list}/>
    {editor ? <article key={editor.row.id} aria-label={t('Lore editor')}>
      <LoreHeader row={editor.row} title={editor.title} back={editor.back} patch={editor.patch}
        canEnable={editor.canEnable} newEntry={editor.newEntry} disabled={list.disabled}/>
      {editor.text?<TextEditor label={t('Content')} disabled={!!list.disabled} {...editor.text}/>:editor.loading}
      {editor.error&&<Status error>{t(editor.error)}</Status>}
      <Advanced row={editor.row} patch={editor.patch} disabled={!!list.disabled}/>
      {editor.footer}
    </article>:<div className="book-empty"><Icon name="book" size={44}/></div>}
  </div>;
}
