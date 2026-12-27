export function mountLogo(canvas:HTMLCanvasElement):{
  position(x:number,y:number,radius:number):void;
  start(e:PointerEvent):boolean; move(e:PointerEvent):void; leave():void; release(e:Event):void; stop():void;
};
export function mountGesture(root:HTMLElement):()=>void;
