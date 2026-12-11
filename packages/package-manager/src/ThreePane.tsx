import { t } from '@rintawa/ui/i18n';
import { useRef, useState, type CSSProperties, type ReactNode, type PointerEvent } from 'react';
import { resizePanes, initial, type Sizes } from './pane-sizes';
export function ThreePane({left,center,right}:{left:ReactNode;center:ReactNode;right:ReactNode}){
 const root=useRef<HTMLDivElement>(null);
 const defaults:Sizes=left?initial:[0,.5,.5];
 const [sizes,setSizes]=useState<Sizes>(defaults);
 const drag=useRef<{index:0|1;pointer:number;start:number;width:number;sizes:Sizes}|null>(null);
 const move=(event:PointerEvent<HTMLDivElement>)=>{
  const active=drag.current;if(active&&active.pointer===event.pointerId)setSizes(resizePanes(active.sizes,active.index,(event.clientX-active.start)/active.width));
 };
 const separator=(index:0|1)=><div className="rtw-pane-handle package-pane-handle" data-pane={index===0?'scope':'details'} role="separator" tabIndex={0} aria-orientation="vertical" aria-label={index===0? t('Resize scope and packages') : t('Resize packages and details')} aria-valuemin={12} aria-valuemax={76} aria-valuenow={Math.round(sizes[index]*100)}
  onPointerDown={event=>{if(event.button!==0||drag.current)return;event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);drag.current={index,pointer:event.pointerId,start:event.clientX,width:Math.max(1,root.current!.clientWidth-(left?16:8)),sizes};}}
  onPointerMove={move} onPointerUp={event=>{if(drag.current?.pointer===event.pointerId){move(event);drag.current=null;}}} onPointerCancel={()=>{if(drag.current)setSizes(drag.current.sizes);drag.current=null;}} onLostPointerCapture={()=>{drag.current=null;}}
  onDoubleClick={()=>setSizes(defaults)} onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();setSizes(old=>resizePanes(old,index,(event.key==='ArrowRight'?1:-1)*(event.shiftKey?.05:.02)));}else if(event.key==='Home'){event.preventDefault();setSizes(defaults);}}}/>;
 return <div ref={root} className={left?"packages-workspace":"packages-workspace world-packages"} style={{'--left':(sizes[0]*100)+'fr','--center':(sizes[1]*100)+'fr','--right':(sizes[2]*100)+'fr'} as CSSProperties}>{left}{left&&separator(0)}{center}{separator(1)}{right}</div>;
}
