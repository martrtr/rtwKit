import {useCallback,useLayoutEffect,useMemo,useState} from 'react';
import type {MountedView,View,StageAction} from '@rintawa/bridge';
import {changePanels,stagePlacement,type WorldPanel} from './presentation';

export function useWorldPanels(views:View[],primary:string|undefined,dialog:boolean){
  const [open,setOpen]=useState<WorldPanel[]>([]);
  const [width,setWidth]=useState(innerWidth);
  const [stage,setStage]=useState<MountedView|null>(null);
  const change=useCallback((id:string,action:StageAction,view?:View)=>{
    setOpen(previous=>changePanels(previous,{id,view},action,innerWidth>=1160));
  },[]);
  useLayoutEffect(()=>setOpen([]),[primary]);
  useLayoutEffect(()=>{
    const resize=()=>setWidth(innerWidth);
    window.addEventListener('resize',resize);
    return ()=>window.removeEventListener('resize',resize);
  },[]);
  useLayoutEffect(()=>{
    setOpen(previous=>{
      const active=previous.filter(p=>!p.view||views.some(v=>v.id===p.id&&v.activation===p.view!.activation&&v.launchable));
      return active.length===previous.length?previous:active;
    });
  },[views]);
  const layout=useMemo(()=>stagePlacement(open,width),[open,width]);
  useLayoutEffect(()=>{
    if(!stage)return;
    const {left,right,panels}=layout;
    const local=panels.filter(p=>!p.view).map(({id,side,hidden,expanded})=>({id,side,hidden,expanded}));
    const update=()=>{
      const solid=!!document.querySelector('.stage-drawer.popup[open],.stage-drawer.expanded[open]');
      const regions=solid?null:[...document.querySelectorAll<HTMLElement>('.world-topbar>*,.stage-drawer[open]')].map(el=>{
        const {x,y,width,height}=el.getBoundingClientRect();
        return {x,y,width,height,radius:parseFloat(getComputedStyle(el).borderTopLeftRadius)||0};
      }).filter(r=>r.width&&r.height);
      void stage.layout({left,right,panels:local},regions,solid).catch(()=>{});
    };
    const observer=new ResizeObserver(update);
    document.querySelectorAll('.world-topbar,.world-topbar>*,.stage-drawer[open]').forEach(el=>observer.observe(el));
    update();
    window.addEventListener('resize',update);
    document.addEventListener('animationend',update);
    return ()=>{
      observer.disconnect();
      window.removeEventListener('resize',update);
      document.removeEventListener('animationend',update);
    };
  },[stage,layout,views,dialog]);
  function returnToStage(){
    setOpen(previous=>width<960?[]:previous.slice(0,2).map(p=>({...p,expanded:false})));
  }
  return {setStage,change,returnToStage,panels:layout.panels};
}
