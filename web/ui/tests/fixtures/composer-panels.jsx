// Test-only deterministic provider. No real Host/WASM isolation is claimed here.
import React, {useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ContextComposerActions} from '../../../../packages/chat/src/ContextComposerActions.tsx';
import {Draft} from '../../src/drafts.ts';
const provider={instanceId:'test-provider',componentId:'ui',activation:'7'};
const encode=value=>new TextEncoder().encode(JSON.stringify(value));
const envelope=value=>[encode({ok:true,value})];
const fixture=window.fixture={requests:[],operations:new Map(),views:[],navigations:[],drafts:{},sequence:0};
const client={visible:true,onVisibilityChanged:()=>()=>{},querySourced:async()=>[{provider,payload:encode({actionPoint:'fixture/composer/v1',actions:[{id:'revise',label:'Revise',order:0,shareText:true},{id:'view',label:'Open context',order:1,shareText:false}]})}],
 queryPeer:async(point,bytes,target)=>{
  const call=JSON.parse(new TextDecoder().decode(bytes));fixture.requests.push({point,call,target});
  if(call.method==='applicable')return envelope({items:call.actions.map(id=>({id,enabled:true,reason:null}))});
  if(call.method==='invoke'){
   if(call.actionId==='view')return envelope({status:'completed',proposal:{kind:'open-view',state:{target:'context'}}});
   const operation=String(++fixture.sequence).padStart(43,'x');fixture.operations.set(operation,{released:false,proposal:null});return envelope({status:'pending',operation});
  }
  const operation=fixture.operations.get(call.operation);
  if(call.method==='release'){if(operation)operation.released=true;return envelope(null)}
  if(call.method==='status')return envelope(operation?.proposal?{status:'completed',proposal:operation.proposal}:{status:'pending',operation:call.operation});
  throw Error('unexpected request');
 },views:()=>new Promise(resolve=>fixture.views.push(resolve)),openView:async(view,{state}={})=>fixture.navigations.push({view,state})};
function Panel({id}){
 const draft=useRef(new Draft()),textarea=useRef(null),[version,setVersion]=useState(0),[mounted,setMounted]=useState(true);
 if(!draft.current.conversationId)draft.current.select('00000000-0000-7000-8000-000000000001',id);
 fixture.drafts[id]=draft.current;
 const update=text=>{draft.current.update(text);setVersion(v=>v+1)};
 return <section id={id}><textarea ref={textarea} value={draft.current.text} onChange={event=>update(event.target.value)}/><button onClick={()=>{draft.current.select('00000000-0000-7000-8000-000000000002','Other conversation');setVersion(v=>v+1)}}>Switch conversation</button><button onClick={()=>setMounted(false)}>Close panel</button>{mounted&&<ContextComposerActions client={client} draft={draft.current} revision="1" textarea={textarea} onApply={update} disabled={false} key={id}/>}<output>{version}</output></section>
}
createRoot(document.getElementById('root')).render(<><Panel id="first"/><Panel id="second"/></>);
