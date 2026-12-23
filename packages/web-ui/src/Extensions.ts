import { useEffect, useState } from 'react';
import { BridgeError, type RootBridge, type View } from '@rintawa/bridge';
import { viewContributions, type ViewContribution } from '@rintawa/ui/contributions';
import { parseThemePreference } from './theme-preference';

const points = {
  sections: 'rintawa/ui/settings/sections/v1',
  navigation: 'rintawa/ui/navigation/v1',
  themes: 'rintawa/ui/themes/v1',
  steps: 'rintawa/ui/setup/steps/v1',
};

export function useExtensions(bridge:RootBridge,views:View[],setup:boolean,updateViews:(views:View[])=>void){
  const [items,update]=useState<Record<keyof typeof points,ViewContribution[]>>({sections:[],navigation:[],themes:[],steps:[]});
  const [ready,setReady]=useState(false);
  // The catalogue refresh also retries contributions registered after initial activation.
  useEffect(()=>{
    const catalog=views.filter(v=>v.worldId===null);
    if(!catalog.length)return;
    const abort=new AbortController();
    async function discover(){
      // Publication can lag behind ui.list on a cold host. Recheck an empty
      // snapshot before offering to skip the contributed setup steps.
      let previous='';
      for(const delay of ready?[0]:[0,200,400,800]){
        if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
        if(delay&&!abort.signal.aborted){
          try {
            const fresh=await bridge.list();
            if(abort.signal.aborted)return;
            const global=fresh.filter(view=>view.worldId===null);
            if(global.length!==catalog.length||global.some(v=>!catalog.some(c=>c.id===v.id&&c.activation===v.activation))){
              updateViews(fresh);
              return;
            }
          } catch {continue}
        }
        let transient=false;
        const published:string[]=[];
        for(const key of Object.keys(points) as (keyof typeof points)[]){
          if(abort.signal.aborted)return;
          try{
            const {items}=await viewContributions(bridge.client,points[key],'title',abort.signal,catalog);
            if(abort.signal.aborted)return;
            const unique=items.filter((item,i,all)=>all.findIndex(x=>x.view.id===item.view.id)===i);
            published.push(...unique.map(item=>key+item.id));
            update(old=>({...old,[key]:unique}));
          }catch(error){
            if(error instanceof BridgeError&&['limit-exceeded','unavailable'].includes(error.code))transient=true;
          }
        }
        const fingerprint=JSON.stringify(published);
        // Two identical early snapshots can both precede registration of a setup step.
        if(!setup&&!transient&&published.length&&fingerprint===previous)break;
        previous=fingerprint;
      }
      if(!abort.signal.aborted)setReady(true);
    }
    void discover();
    return ()=>abort.abort();
  },[bridge,views,setup,updateViews]);
  useEffect(()=>{
    if(ready||!views.length)return;
    // A slow optional provider must not block access to the shell.
    const deadline=setTimeout(()=>setReady(true),2500);
    return ()=>clearTimeout(deadline);
  },[ready,!!views.length]);
  const live=(key:keyof typeof items)=>items[key].filter(item=>views.some(v=>v.id===item.view.id&&v.activation===item.view.activation));
  return {ready,sections:live('sections'),navigation:live('navigation'), steps:live('steps'),
    themes:live('themes').filter(item=>item.theme===undefined || !!parseThemePreference(item.theme))};
}

export const rendererKey=(view:View)=>JSON.stringify([view.restoreKey.instanceId,view.restoreKey.componentId]);
export const rendererSetting='rintawa.ui.renderer';
// The transport consumes the fragment and clears the URL during authentication.
const safeMode=new URLSearchParams(location.search).has('safe-theme');
export function readRenderer(){
  try{return safeMode?'':localStorage.getItem(rendererSetting)??'';}
  catch{return '';}
}
