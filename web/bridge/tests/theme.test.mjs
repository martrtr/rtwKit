import assert from 'node:assert/strict';
import test from 'node:test';
import { applyTheme, resolveTheme, RootBridge, connectPanel } from '../src/index.ts';
import { isResolvedTheme } from '../src/theme.ts';

function style() {
  const values=new Map();
  return { colorScheme:'', visibility:'', setProperty:(key,value)=>values.set(key,value), removeProperty:key=>values.delete(key), values };
}
function globals(values) {
  const original=Object.fromEntries(Object.keys(values).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  for(const [key,value] of Object.entries(values))Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
  return ()=>{for(const [key,desc] of Object.entries(original)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key];}};
}
function message(target,fields) {target.dispatchEvent(Object.assign(new Event('message'),fields));}
const pause=()=>new Promise(resolve=>setTimeout(resolve,20));

test('resolved presentation is complete, applies both palette and design, and replaces a previous theme',()=>{
  const el={style:style()};
  const custom=resolveTheme({mode:'light'},{palette:{accent:'#117755'},design:{'radius-dialog':'18px','surface-filter':'blur(12px)','custom-glass-opacity':'0.7'}});
  assert.equal(isResolvedTheme(custom),true);
  assert.equal(isResolvedTheme({...custom,palette:{...custom.palette,'new-semantic-color':'#123456'}}),true);
  assert.equal(isResolvedTheme({...custom,palette:{...custom.palette,'../invalid':'value'}}),false);
  assert.equal(isResolvedTheme({...custom,design:{...custom.design,accent:'#000'}}),false);
  assert.equal(applyTheme(custom,el).accent,'#117755');
  assert.equal(el.style.values.get('--rtw-radius-dialog'),'18px');
  assert.equal(el.style.values.get('--rtw-surface-filter'),'blur(12px)');
  assert.equal(el.style.values.get('--rtw-custom-glass-opacity'),'0.7');
  assert.equal(el.style.colorScheme,'light');
  applyTheme({mode:'dark'},el);
  assert.equal(el.style.values.get('--rtw-background'),'#151222');
  assert.equal(el.style.values.get('--rtw-radius-dialog'),'32px');
  assert.equal(el.style.values.get('--rtw-surface-filter'),'none');
  assert.equal(el.style.values.has('--rtw-custom-glass-opacity'),false);
});

test('changing the theme restores default slider, switch, typography and scroll tokens',()=>{
  const el={style:style()};
  const design={'slider-thumb-width':'24px','switch-width':'52px','font-mono':'monospace','scrollbar-width':'auto'};
  applyTheme(resolveTheme({mode:'light'},{design}),el);
  for(const [key,value] of Object.entries(design))assert.equal(el.style.values.get('--rtw-'+key),value);
  applyTheme({mode:'dark'},el);
  for(const key of Object.keys(design))assert.equal(el.style.values.get('--rtw-'+key),resolveTheme({mode:'dark'}).design[key]);
});

test('panel applies the initial snapshot before resolving its connection',async()=>{
  const win=new EventTarget(), doc=new EventTarget();doc.documentElement={style:style()}; doc.readyState='complete';
  const nonce='a'.repeat(43), origin='http://localhost:1234';let hello;
  win.parent={postMessage:value=>hello=value};
  const restore=globals({window:win,document:doc,location:{hash:'#rtwBridge='+nonce,href:origin+'/bundle/test/index.html'}});
  const ports=new MessageChannel();let client;
  try{
    const ready=connectPanel((theme,palette)=>{assert.equal(theme.mode,'light');assert.equal(palette.background,'#f7f5ff');assert.equal(doc.documentElement.style.colorScheme,'light');});
    assert.equal(hello.themeReady,true);
    const ack=new Promise(resolve=>ports.port1.onmessage=e=>resolve(e.data));
    message(win,{source:win.parent,origin,data:{v:1,type:'rtw:init',nonce,state:{},visible:false,theme:resolveTheme({mode:'light'}),themeRevision:4,worldId:null,locale:'en',localePreference:null},ports:[ports.port2]});
    client=await ready;assert.equal(doc.documentElement.style.values.get('--rtw-background'),'#f7f5ff');
    assert.deepEqual(await ack,{v:1,type:'theme-ready',revision:4});
  }finally{client?.dispose();ports.port1.close();ports.port2.close();restore();}
});

test('new frame stays hidden until its latest bound theme revision is acknowledged',async()=>{
  const win=new EventTarget(),doc=new EventTarget();doc.documentElement={style:style()};
  const frame=new EventTarget();frame.style=style();frame.sandbox={add(){}};frame.remove=()=>{};
  let init;frame.contentWindow={postMessage:(data,_origin,ports)=>{init={data,port:ports[0]};}};
  doc.createElement=()=>frame;
  const restore=globals({window:win,document:doc,location:{origin:'http://localhost:1234'}});
  const socket=new EventTarget();socket.readyState=1;socket.close=()=>{};
  const view={id:'panel',title:'Panel',worldId:null,activation:'1',launchable:true,provides:[],restoreKey:{worldId:null,instanceId:'test',componentId:'ui'}};
  const rpc={request:async(method)=>method==='ui.list'?[view]:method==='ui.mount'?{channel:'channel',url:'/bundle/test/index.html'}:null,close(){}};
  const bridge=new RootBridge(socket,rpc,'root');
  try{
    bridge.theme({mode:'light'});
    await bridge.mount(view,{append(){}});
    assert.equal(frame.style.visibility,'hidden');
    frame.dispatchEvent(new Event('load'));
    const nonce=new URL(frame.src).hash.slice(1).split('=')[1];
    message(win,{origin:'null',source:frame.contentWindow,data:{v:1,type:'rtw:hello',nonce,themeReady:true}});
    assert.equal(init.data.theme.mode,'light');
    assert.equal(init.data.locale,'en');
    assert.equal(init.data.worldId,null);
    assert.equal(frame.style.visibility,'hidden');
    bridge.theme({mode:'dark'});
    // Stale ACK cannot expose the document under the new theme.
    init.port.postMessage({v:1,type:'theme-ready',revision:init.data.themeRevision});
    await pause();assert.equal(frame.style.visibility,'hidden');
    init.port.postMessage({v:1,type:'theme-ready',revision:init.data.themeRevision+1});
    await pause();assert.equal(frame.style.visibility,'');
  }finally{init?.port.close();bridge.disconnect();restore();}
});

test('roleplay colors are optional semantic palette tokens and change with the theme',()=>{
  const el={style:style()};
  applyTheme({mode:'light'},el);
  const light=['--rtw-roleplay-dialogue','--rtw-roleplay-emphasis'].map(key=>el.style.values.get(key));
  assert.equal(new Set([...light,el.style.values.get('--rtw-text')]).size,3);
  applyTheme({mode:'dark'},el);
  const dark=['--rtw-roleplay-dialogue','--rtw-roleplay-emphasis'].map(key=>el.style.values.get(key));
  assert.equal(new Set([...dark,el.style.values.get('--rtw-text')]).size,3);
  assert.notDeepEqual(light,dark);
});
