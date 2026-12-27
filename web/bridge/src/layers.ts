import type {StageLayout} from './index.ts';

export type Region = {x:number; y:number; width:number; height:number; radius:number};

function bounded(n:unknown): n is number {
  return typeof n==='number' && Number.isFinite(n) && n>=0 && n<=65536;
}

// Only the owner's own iframe can be clipped. Never accept CSS or path data.
export function foregroundClip(value:unknown):string|null {
  if(value===null)return '';
  if(!Array.isArray(value)||value.length>32)return null;
  const paths:string[]=[];
  for(const region of value){
    if(!region||typeof region!=='object')return null;
    const {x,y,width,height,radius}=region;
    if(typeof x!=='number'||typeof y!=='number'||![width,height,radius,Math.abs(x),Math.abs(y)].every(bounded))return null;
    const w=x+width,h=y+height,r=Math.min(radius,width/2,height/2);
    paths.push('M'+(x+r)+' '+y+'H'+(w-r)+'Q'+w+' '+y+' '+w+' '+(y+r)+'V'+(h-r)+'Q'+w+' '+h+' '+(w-r)+' '+h+
      'H'+(x+r)+'Q'+x+' '+h+' '+x+' '+(h-r)+'V'+(y+r)+'Q'+x+' '+y+' '+(x+r)+' '+y+'Z');
  }
  return paths.length?'path("'+paths.join(' ')+'")':'inset(100%)';
}

export function stageLayout(value:unknown):value is StageLayout{
  if(!value||typeof value!=='object')return false;
  const {left,right,panels}=value as StageLayout;
  return bounded(left)&&bounded(right)&&Array.isArray(panels)&&panels.length<=32&&
    panels.every(p=>p&&typeof p.id==='string'&&p.id.length>0&&p.id.length<=256&&
      ['left','right','popup'].includes(p.side)&&typeof p.hidden==='boolean'&&typeof p.expanded==='boolean'&&
      Object.keys(p).length===4)&&Object.keys(value).length===3;
}
