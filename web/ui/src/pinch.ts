// The first finger may already own a node. Cancel its drag before zooming.
export function bindPinch(element: Element, cancel:()=>void, zoom:(ratio:number,x:number,y:number)=>void) {
  const fingers=new Map<number,PointerEvent>();
  const controller=new AbortController();
  const options={capture:true,signal:controller.signal};
  const distance=()=>{
    const [a,b]=fingers.values();
    return Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
  };
  let pinching=false;
  element.addEventListener('pointerdown',event=>{
    const e=event as PointerEvent;
    if(e.pointerType!=='touch')return;
    fingers.set(e.pointerId,e);
    if(fingers.size<2)return;
    if(!pinching)cancel();
    pinching=true;
    e.preventDefault();
    e.stopPropagation();
    element.setPointerCapture(e.pointerId);
  },options);
  element.addEventListener('pointermove',event=>{
    const e=event as PointerEvent;
    if(!fingers.has(e.pointerId))return;
    const old=fingers.size===2?distance():0;
    fingers.set(e.pointerId,e);
    if(!pinching)return;
    e.stopPropagation();
    if(old<4||distance()<4)return;
    const [a,b]=fingers.values();
    zoom(distance()/old,(a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2);
  },options);
  const end=(e:Event)=>{
    fingers.delete((e as PointerEvent).pointerId);
    if(!fingers.size)pinching=false;
  };
  for(const type of ['pointerup','pointercancel','lostpointercapture'])element.addEventListener(type,end,options);
  window.addEventListener('blur',()=>{fingers.clear();pinching=false},options);
  return ()=>controller.abort();
}
