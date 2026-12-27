import {useCallback,useLayoutEffect,useMemo,useState} from 'react';
import type {RootBridge,View,StageAction} from '@rintawa/bridge';
import {changePanels,stagePlacement,type WorldPanel} from './presentation';

export function useWorldPanels(bridge:RootBridge,views:View[],color:(seed:string|null)=>void){
  const [open,setOpen]=useState<WorldPanel[]>([]);
  const [width,setWidth]=useState(innerWidth);
  const [stage,setStage]=useState<ReturnType<RootBridge['attachStage']>|null>(null);
  const change=useCallback((id:string,action:StageAction,view?:View)=>{
    setOpen(previous=>changePanels(previous,{id,view},action,innerWidth>=1160));
  },[]);
  const attach=useCallback((frame:HTMLIFrameElement)=>{
    const connection=bridge.attachStage(frame,change,color);
    setStage(connection);
    return ()=>{
      connection.close();
      setStage(null);
      setOpen([]);
    };
  },[bridge,change,color]);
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
    const {left,right,panels}=layout;
    stage?.update({left,right,panels:panels.filter(p=>!p.view).map(({id,side,hidden,expanded})=>({id,side,hidden,expanded}))});
  },[stage,layout]);
  function returnToStage(){
    setOpen(previous=>width<960?[]:previous.slice(0,2).map(p=>({...p,expanded:false})));
  }
  return {attach,change,returnToStage,panels:layout.panels};
}
