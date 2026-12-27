import { useEffect, useRef, useState, type ReactNode } from 'react';
import { type RootBridge, type View, type ViewState, type WorldContext } from '@rintawa/bridge';
import { Button, Dialog, Icon, userError } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';

/** An exact UI binding, independent of Home, world navigation or modal chrome. */
export function Surface({bridge,view,label,state,unavailable,onClose,inert,onFrame,onMessage,workspace}:{workspace?:WorldContext;onMessage?:(state:ViewState,reply:(value:ViewState)=>void)=>void;bridge:RootBridge;view:View|null;label:string;state?:ViewState;unavailable?:{title:string;description:string};onClose?:()=>void;inert?:boolean;onFrame?:(frame:HTMLIFrameElement)=>()=>void}) {
  useLocale();
  const element=useRef<HTMLDivElement>(null);
  const current=useRef({view,state,onClose,onMessage});current.current={view,state,onClose,onMessage};
  const context=useRef(workspace);context.current=workspace;
  const mounted=useRef<Awaited<ReturnType<RootBridge['mount']>>|null>(null);
  useEffect(()=>{if(workspace)mounted.current?.updateWorkspace(workspace)},[workspace]);
  const [failure,setFailure]=useState('');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    setFailure('');
    if(!view||!element.current)return;
    let disposed=false,mount:{close:()=>Promise<void>}|undefined, unbindFrame: (()=>void)|undefined;
    const abort=new AbortController();
    bridge.mount(view,element.current,{workspace,onMessage:onMessage?(value,reply)=>{if(!disposed)current.current.onMessage?.(value,reply)}:undefined,onClosed:()=>{unbindFrame?.();unbindFrame=undefined;if(!disposed)setFailure('This view closed its channel.');},state,signal:abort.signal,onCloseRequest:onClose?()=>{
      const target=current.current;
      if(!disposed&&target.view?.id===view.id&&target.view.activation===view.activation&&target.state===state)target.onClose?.();
    }:undefined})
      .then(value=>{
        if(disposed)void value.close().catch(()=>{});
        else { mount=value; mounted.current=value;
          if(context.current)value.updateWorkspace(context.current);
          unbindFrame=onFrame?.(value.frame); }
      })
      .catch(error=>{if(!disposed)setFailure(userError(error));});
    return()=>{disposed=true;mounted.current=null;unbindFrame?.();abort.abort();void mount?.close().catch(()=>{});};
  },[bridge,view?.id,view?.activation,state,attempt,!!onClose,onFrame,!!workspace]);
  return <div className="view-surface" inert={inert}><div ref={element} className="frame-container"/>
    {(!view||failure)&&<div className="view-placeholder">
      <h2>{!view?t(unavailable?.title??'View unavailable'):t('View disconnected')}</h2>
      <p>{!view?t(unavailable?.description??'No unique selected {label} provider is active in this scope.',{label}):t(failure)}</p>
      {!!view&&<Button onClick={()=>setAttempt(value=>value+1)}>{t('Reopen view')}</Button>}
    </div>}
  </div>;
}

/** Root-owned modal presentation of exactly the same Surface used by panels. */
export function ViewDialog({bridge,view,title,titleContent,state,headerActions,onPresent,onClose}:{
  bridge:RootBridge;view:View|null;title:string;titleContent?:ReactNode;state?:ViewState;headerActions?:ReactNode;onPresent?:()=>void;onClose:()=>void;
}) {
  useLocale();
  return <div className="view-dialog-overlay"><Dialog open title={title} titleContent={titleContent} onClose={onClose}
    headerActions={<>{headerActions}{onPresent&&<button type="button" className="icon-button view-panel-action" aria-label={t('Open full screen')} title={t('Open full screen')} onClick={onPresent}><Icon name="arrowUpRight" size={18}/></button>}</>}>
    <Surface bridge={bridge} view={view} label={title} state={state} onClose={onClose}/>
  </Dialog></div>;
}
