import { useEffect, useRef, useState, type ReactNode } from 'react';
import { type RootBridge, type View, type ViewState } from '@rintawa/bridge';
import { Button, Dialog, Icon, userError } from '@rintawa/ui';
import { t, useLocale } from '@rintawa/ui/i18n';

export function selectedView(views: View[], scope: string | null, contract: string): View | null {
  const candidates=views.filter(view=>view.worldId===scope&&view.provides.some(p=>p.id===contract&&p.version===1&&p.selected));
  return candidates.length===1?candidates[0]:null;
}

/** An exact UI binding, independent of Home, Dockview or modal chrome. */
export function Surface({bridge,view,label,state,unavailable,onClose}:{bridge:RootBridge;view:View|null;label:string;state?:ViewState;unavailable?:{title:string;description:string};onClose?:()=>void}) {
  useLocale();
  const element=useRef<HTMLDivElement>(null);
  const current=useRef({view,state,onClose});current.current={view,state,onClose};
  const [failure,setFailure]=useState('');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    setFailure('');
    if(!view||!element.current)return;
    let disposed=false,mount:{close:()=>Promise<void>}|undefined;
    const abort=new AbortController();
    bridge.mount(view,element.current,{onClosed:()=>{if(!disposed)setFailure('This view closed its channel.');},state,signal:abort.signal,onCloseRequest:onClose?()=>{
      const target=current.current;
      if(!disposed&&target.view?.id===view.id&&target.view.activation===view.activation&&target.state===state)target.onClose?.();
    }:undefined})
      .then(value=>{if(disposed)void value.close().catch(()=>{});else mount=value;})
      .catch(error=>{if(!disposed)setFailure(userError(error));});
    return()=>{disposed=true;abort.abort();void mount?.close().catch(()=>{});};
  },[bridge,view?.id,view?.activation,state,attempt,!!onClose]);
  return <div className="view-surface"><div ref={element} className="frame-container"/>
    {(!view||failure)&&<div className="view-placeholder">
      <h2>{!view?t(unavailable?.title??'View unavailable'):t('View disconnected')}</h2>
      <p>{!view?t(unavailable?.description??'No unique selected {label} provider is active in this scope.',{label}):t(failure)}</p>
      {!!view&&<Button onClick={()=>setAttempt(value=>value+1)}>{t('Reopen view')}</Button>}
    </div>}
  </div>;
}

/** Root-owned modal presentation of exactly the same Surface used by panels. */
export function ViewDialog({bridge,view,title,state,headerActions,onOpenPanel,onClose}:{
  bridge:RootBridge;view:View|null;title:string;state?:ViewState;headerActions?:ReactNode;onOpenPanel?:()=>void;onClose:()=>void;
}) {
  useLocale();
  return <div className="view-dialog-overlay"><Dialog open title={title} onClose={onClose}
    headerActions={<>{headerActions}{onOpenPanel&&<button type="button" className="icon-button view-panel-action" aria-label={t('Open as panel')} title={t('Open as panel')} onClick={onOpenPanel}><Icon name="split" size={18}/></button>}</>}>
    <Surface bridge={bridge} view={view} label={title} state={state} onClose={onClose}/>
  </Dialog></div>;
}
