import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Client, ViewState} from '@rintawa/bridge';
import {contributionLabel, type ContextView} from './contributions.ts';

/** A replacement must be explicitly selected. A new activation needs a new choice. */
export function useRenderer(items: readonly ContextView[]) {
  const [choice, select] = useState('');
  const matches = choice ? items.filter(item => rendererKey(item) === choice) : [];
  const current = matches.length === 1 ? matches[0] : undefined;
  useEffect(() => { if (choice && !current) select(''); }, [choice,current]);
  return {items, current, choice: current ? choice : '', select};
}

function rendererKey(item: ContextView) {
  const {worldId,instanceId,componentId} = item.view.restoreKey;
  return JSON.stringify([worldId,instanceId,componentId,item.action,item.view.activation]);
}

export function RendererPicker({selection,label,original}:{
  selection: ReturnType<typeof useRenderer>; label:string; original:string;
}) {
  if (!selection.items.length) return null;
  return <label className="rtw-renderer-picker">{label}
    <select value={selection.choice} onChange={event=>selection.select(event.currentTarget.value)}>
      <option value="">{original}</option>
      {selection.items.map(item=><option key={rendererKey(item)} value={rendererKey(item)}>
        {contributionLabel(item)} · {item.view.title}
      </option>)}
    </select>
  </label>;
}

/** Mount once per live owner and input. A rerender or catalog poll must not
 * interrupt the child. The owner decides which messages are meaningful. */
export function RendererSlot({client,item,state={},onLeave,onMessage,className}:{
  client:Client; item:ContextView; state?:ViewState; className?:string;
  onLeave:()=>void; onMessage?:(state:ViewState)=>void;
}) {
  const slot=useRef<HTMLDivElement>(null);
  const callbacks=useRef({onLeave,onMessage});
  useLayoutEffect(()=>{callbacks.current={onLeave,onMessage};});
  const input=JSON.stringify({...state,action:item.action});
  const key=rendererKey(item);
  useLayoutEffect(()=>{
    let retired=false;
    let mounted:Awaited<ReturnType<Client['mountView']>> | undefined;
    const leave=()=>{
      if(retired)return;
      retired=true;
      callbacks.current.onLeave();
    };
    if(item.view.worldId!==client.worldId){leave();return;}
    void client.mountView(item.view,slot.current!,JSON.parse(input),leave,
      message=>{if(!retired)callbacks.current.onMessage?.(message);})
      .then(handle=>{
        if(retired)void handle.close().catch(()=>{});
        else mounted=handle;
      },leave);
    return ()=>{retired=true; void mounted?.close().catch(()=>{});};
  },[client,key,input]);
  return <div ref={slot} className={className} data-rtw-part="renderer"/>;
}
