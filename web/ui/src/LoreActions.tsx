import {useState} from 'react';
import {Button,Dialog,Icon,Status} from './index';
import {LoreModeSelect} from './Lorebook';
import {keywordPatch,type KeyField,type KeywordEdit,type LoreEdit as Edit,type LoreSummary} from './lore-index';
import {usePresentationTranslator} from './Notifications';

function Keywords({rows,apply,close}:{rows:LoreSummary[];apply:(op:Edit)=>void;close:()=>void}) {
  const t=usePresentationTranslator();
  const [field,setField]=useState<KeyField>('keys');
  const [action,setAction]=useState<KeywordEdit['action']>('add');
  const [input,setInput]=useState('');
  const values=[...new Set(input.split('\n').map(key=>key.trim()).filter(Boolean))];
  const edit={action,field,values};
  let error='',count=0;
  if(values.length) {
    if(values.some(key=>new TextEncoder().encode(key).length>256))error='A keyword can have up to 256 UTF-8 bytes.';
    else try {count=rows.filter(row=>keywordPatch(row,edit)).length;}
    catch(e){error=(e as Error).message;}
  }
  const options=new Map<string,number>();
  for(const row of rows)for(const k of new Set(row[field]))options.set(k,(options.get(k)??0)+1);
  const common=[...options].sort((a,b)=>b[1]-a[1]).slice(0,24);
  return <Dialog open title={t('Keywords')+' · '+rows.length} onClose={close}>
    <div className="book-bulk">
      <div className="book-fields">
        <select className="rtw-input" value={field} aria-label={t('Keywords')} onChange={e=>{setField(e.target.value as KeyField);setInput('');}}>
          <option value="keys">{t('Keywords')}</option><option value="secondaryKeys">{t('Secondary keywords')}</option>
        </select>
        <select className="rtw-input" aria-label={t('Action')} value={action} onChange={e=>setAction(e.target.value as KeywordEdit['action'])}>
          <option value="add">{t('Add')}</option><option value="remove">{t('Remove')}</option><option value="replace">{t('Replace all')}</option>
        </select>
      </div>
      {common.length>0&&<div className="book-key-choices">
        {common.map(([key,n])=><button key={key} type="button" aria-pressed={values.includes(key)}
          onClick={()=>setInput((values.includes(key)?values.filter(k=>k!==key):[...values,key]).join('\n'))}>
          {key}<small>{n}</small></button>)}
      </div>}
      <textarea className="rtw-input" autoFocus value={input} aria-label={t('One keyword per line')} placeholder={t('One keyword per line')}
        onChange={e=>setInput(e.target.value)}/>
      {error&&<Status error>{t(error)}</Status>}
    </div>
    <footer>
      <Button onClick={close}>{t('Cancel')}</Button>
      <Button className="primary" disabled={!count||!!error} onClick={()=>apply(edit)}>{t(action==='replace'?'Replace all':'Apply')} · {count}</Button>
    </footer>
  </Dialog>;
}

export function LoreActions({rows,hiddenCount,disabled,canRemove,apply,clear}:{
  rows:LoreSummary[];hiddenCount:number;disabled:boolean;canRemove:boolean;apply:(action:Edit)=>void;clear:()=>void;
}) {
  const t=usePresentationTranslator();
  const [dialog,setDialog]=useState<'keywords'|'delete'|null>(null);
  const close=()=>setDialog(null);
  const submit=(action:Edit)=>{close();apply(action);};
  return <div className="book-actions">
    <button className="book-clear" disabled={disabled} title={t('Clear selection')} aria-label={t('Clear selection')} onClick={clear}>
      {t('Selected: {count}',{count:rows.length})}
      {hiddenCount>0&&<small>{t('{count} hidden',{count:hiddenCount})}</small>}<Icon name="close" size={14}/>
    </button>
    <LoreModeSelect disabled={disabled} change={mode=>apply({mode})}/>
    <Button disabled={disabled} onClick={()=>setDialog('keywords')}>{t('Keywords')}</Button>
    {canRemove&&<button className="icon-button book-delete" disabled={disabled} title={t('Delete')} aria-label={t('Delete')}
      onClick={()=>setDialog('delete')}><Icon name="trash" size={17}/></button>}
    {dialog==='keywords'&&<Keywords rows={rows} apply={submit} close={close}/>}
    {dialog==='delete'&&<Dialog open title={t('Delete selected notes?')} onClose={close}>
      <ul className="book-remove-list">{rows.map(row=><li key={row.id}>{row.name||t('Untitled')}</li>)}</ul>
      <footer>
        <Button onClick={close}>{t('Cancel')}</Button>
        <Button className="book-delete" onClick={()=>submit('delete')}>{t('Delete')} · {rows.length}</Button>
      </footer>
    </Dialog>}
  </div>;
}
