// Browser acceptance for independently packaged message-view contributions.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CDP, eventually, pause, redact } from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY, artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rtwkit-message-views-')),home=join(root,'home'),checks=[];
await mkdir(home,{mode:0o700});
let host,chrome,cdp,hostOutput='',chromeOutput='',stage='setup';const browserEvents=[],requestUrls=new Map();const rpcPending=new Map(),rpcErrors=[];
function cli(...args){const r=spawnSync(core,['--home',home,...args],{encoding:'utf8'});if(r.status!==0)throw Error(`CLI ${args.join(' ')}: ${r.stderr}`);return r.stdout;}
function install(name,permissions){const output=cli('install',join(artifacts,`${name}.rtw`)),id=/^instance = (.+)$/m.exec(output)?.[1];assert.ok(id);for(const [component,grants] of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',id,component,grant);}
install('web-runtime',{runtime:['background-task','loopback-listen']});
install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','world-session-write'],home:['background-task','world-session-read']});
install('message-view-fixture',{inspector:['background-task']});
const digest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',join(artifacts,'MessageViewAcceptance.rtw')))[1];
const world=/^world = (.+)$/m.exec(cli('world-create','--template',digest,'--approve-runtime-permissions'))[1];
async function startHost(){let phase='';host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});const consume=d=>{phase+=d.toString();hostOutput+=d.toString();};host.stdout.on('data',consume);host.stderr.on('data',consume);return eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(phase)?.[1];},'Host launch',20000);}
async function stopHost(){if(!host||host.exitCode!==null)return;host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(8000)]);if(host.exitCode===null){host.kill('SIGKILL');await new Promise(r=>host.once('exit',r));}}
async function widgets(){return cdp.panelContexts('.message-view-fixture');}
async function data(){return Promise.all((await widgets()).map(c=>cdp.evaluate('window.__messageFixture && {context:window.__messageFixture.context,text:window.__messageFixture.message?.text,error:window.__messageFixtureError}',c)));}
async function openRow(index,panel){await eventually(()=>cdp.evaluate(`(()=>{const row=document.querySelectorAll('article.message')[${index}];const b=[...row?.querySelectorAll('button')??[]].find(b=>b.textContent.trim()==='Message inspector');if(!b||b.disabled)return false;row.scrollIntoView({block:'nearest'});b.click();return true;})()`,panel,true),`open row ${index}`);}
async function count(n){return eventually(async()=>(await widgets()).length===n,`${n} widget frames`);}
try{
 let launch=await startHost();chrome=spawn(process.env.CHROMIUM_BINARY??'/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(root,'chromium')}`,'about:blank'],{env:{...process.env,TMPDIR:'/tmp'},stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',d=>chromeOutput+=d.toString());
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'debugger');const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(v=>v.type==='page').webSocketDebuggerUrl);const handles=new Map();cdp.socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Network.webSocketFrameSent'){try{const v=JSON.parse(m.params.response.payloadData);if(v.id&&v.method){let queryMethod;if(v.method==='transport.begin-query'){try{queryMethod=JSON.parse(Buffer.from(v.args.payload,'base64').toString('utf8')).method;}catch{}}rpcPending.set((m.sessionId??'')+':'+m.params.requestId+':'+v.id,{method:v.method,handle:v.args?.handle,queryMethod});}}catch{}}if(m.method==='Network.webSocketFrameReceived'){try{const v=JSON.parse(m.params.response.payloadData),key=(m.sessionId??'')+':'+m.params.requestId+':'+v.id,request=rpcPending.get(key);if(request){rpcPending.delete(key);if(v.ok===false)rpcErrors.push({method:request.method,queryMethod:request.queryMethod??handles.get(request.handle),error:v.error});else if(request.method==='transport.begin-query'&&request.queryMethod)handles.set(v.value,request.queryMethod);else if(request.method==='transport.poll-query'&&Array.isArray(v.value)){for(const encoded of v.value){try{const result=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));if(result.ok===false)rpcErrors.push({method:request.method,queryMethod:handles.get(request.handle),error:result.error});}catch{}}handles.delete(request.handle);}}}catch{}}});
 cdp.socket.addEventListener('message',event=>{const m=JSON.parse(event.data),key=(m.sessionId??'')+':'+m.params?.requestId;if(m.method==='Network.requestWillBeSent')requestUrls.set(key,redact(m.params.request.url));if(m.method==='Network.loadingFailed')browserEvents.push({stage,method:m.method,url:requestUrls.get(key)??null,errorText:m.params.errorText,type:m.params.type,canceled:m.params.canceled??false,timestamp:m.params.timestamp});if(m.method==='Log.entryAdded'&&m.params.entry.level==='error'){const e=m.params.entry;browserEvents.push({stage,method:m.method,url:e.url?redact(e.url):null,text:redact(e.text),source:e.source,timestamp:e.timestamp});}});
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:2200,deviceScaleFactor:1,mobile:false});for(const m of ['Runtime.enable','Page.enable','Log.enable','Network.enable'])await cdp.call(m);
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 const homePanel=await eventually(async()=>(await cdp.panelContexts('.home-content'))[0],'Home panel');
async function connect(){
 await cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let root,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=()=>reject(Error('auth'));ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){root=v.channel;resolve();return;}const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Object.assign(Error(v.error.code),{outcome:v.error.outcome}));}};});window.__rpc=(channel,method,args={})=>new Promise((resolve,reject)=>{const id=String(++n),timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timeout '+method));},30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel:channel==='ROOT'?root:channel,method,args}));});window.__fixtureReplies=new Map();window.__close=()=>ws.close();})()`);
 let sequence=0;
 return async(channel,method,args={})=>{const id=++sequence;await cdp.evaluate(`void window.__rpc(${JSON.stringify(channel)},${JSON.stringify(method)},${JSON.stringify(args)}).then(value=>window.__fixtureReplies.set(${id},{ok:true,value}),error=>window.__fixtureReplies.set(${id},{ok:false,code:error.message,outcome:error.outcome??"unknown"}))`);const reply=await eventually(()=>cdp.evaluate(`window.__fixtureReplies.get(${id})??null`),method,35000);await cdp.evaluate(`window.__fixtureReplies.delete(${id})`);if(!reply.ok)throw Object.assign(Error(reply.code),{outcome:reply.outcome});return reply.value;};
}
async function callOnce(channel,point,method,args={}){
 const input={point,payload:Buffer.from(JSON.stringify({method,...args})).toString('base64')};
 let handle;
 for(let attempt=1;;attempt++){
  try{handle=await rpc(channel,'transport.begin-query',input);break;}
  catch(error){
   if(attempt>=3||error.outcome!=='not-started'||!['unavailable','limit-exceeded'].includes(error.message))throw error;
   console.log('ADMISSION_RETRY',method,String(error));await pause(50);
  }
 }
 try{let result;await eventually(async()=>{const rows=await rpc(channel,'transport.poll-query',{handle});if(rows===null)return false;handle=undefined;if(!rows.length)throw Error('unavailable');assert.equal(rows.length,1,`${method}: exactly one owner reply`);result=JSON.parse(Buffer.from(rows[0],'base64').toString());return true;},method,30000);if(!result.ok)throw Error(result.error.code);return result.value;}
 finally{if(handle!==undefined)await rpc(channel,'transport.close-query',{handle}).catch(()=>{});}
}
// A transient read/allocation failure may be observed again. Never repeat begin,
// configuration or another mutation after its admission became uncertain.
const readMethods=new Set(['get-setup','status','recent','allocate','get-roles']);
async function call(channel,point,method,args={}){
 const deadline=Date.now()+30000;
 for(;;){try{return await callOnce(channel,point,method,args);}catch(error){
  if(!readMethods.has(method)||Date.now()>=deadline||!/unavailable|limit-exceeded|queue-full/.test(String(error)))throw error;
  console.log('OBSERVE_RETRY',method,String(error));await pause(80);
 }}
}
async function channel(title){
 const view=await eventually(async()=>(await admin('ui.list')).find(v=>v.worldId===world&&v.title===title),'view '+title,45000);
 return (await admin('ui.mount',{id:view.id})).channel;
}
async function mutate(channel,point,method,args){const operation=await call(channel,point,method,args);try{let result;await eventually(async()=>{result=await call(channel,point,'status',{operation:operation.operation});return result.status!=='pending';},method+' completion',120000);assert.equal(result.status,'committed',JSON.stringify(result));return result;}finally{await call(channel,point,'release',{operation:operation.operation}).catch(()=>{});}}
const np='rintawa/roleplay/v2';
let narrator;
const nc=(method,args={})=>call(narrator,np,method,args);
async function upload(channel,text,name='draft.json',mediaType='application/json'){
 const bytes=Buffer.from(text);const handle=await rpc(channel,'user-resources.begin-upload',{mediaType,name,expectedSize:String(bytes.length)});
 for(let offset=0;offset<bytes.length;offset+=32768)await rpc(channel,'user-resources.append-upload',{handle,bytes:bytes.subarray(offset,offset+32768).toString('base64')});return rpc(channel,'user-resources.finish-upload',{handle});
}
async function document(text,mediaType='text/plain'){
 const resource=await upload(narrator,text,mediaType==='text/plain'?'story.txt':'draft.json',mediaType);
 const result=await mutate(narrator,np,'begin-store-document',{resource});return result.asset;
}
const rpc=await connect(),admin=(method,args={})=>rpc("ROOT",method,args);
 await admin('world-sessions.set-active',{worldId:world,active:true});
 narrator=await channel('Narrator');
 const initial=await nc('get-setup');assert.equal(initial.setup.phase,'draft');
 const opening=await document('Fixture message 0');
 const instructions=await document('You are a thoughtful narrator.');
 const draft={narration:'group',title:'Inspector source',story:{narrator:{name:'Guide',description:null,personality:null,portrait:null,promptName:'Guide',instructions,postHistoryInstructions:null,dialogueExamples:null},scenario:null,openings:[{id:'primary',text:opening,groupOnly:false}],lore:[],source:null,report:{unsupported:[]}},player:{revision:'0',name:'Morgan',description:null,personality:null,portrait:null},openingId:'primary',sceneDescription:'A quiet room',acceptedLimitations:false};
 const draftRef=await document(JSON.stringify(draft),'application/json');
 await mutate(narrator,np,'begin-save-draft',{expectedRevision:initial.setup.revision,draft:draftRef});
 const saved=await nc('get-setup');assert.equal(saved.setup.phase,'draft');
 await mutate(narrator,np,'begin-finalize',{expectedRevision:saved.setup.revision,loreCount:draft.story.lore.length});
 assert.equal((await nc('get-setup')).setup.phase,'finalizing');
 const {conversationId}=await mutate(narrator,np,'begin-finalize',{});
 assert.equal((await nc('get-setup')).setup.phase,'ready');
 // Exercise the real roleplay owner without depending on an AI service.
 const {playerId}=await nc('get-roles');
 const chat=await channel('Chat'),cp='rintawa/chat/v1';
 async function append(text){
   const {conversation}=await call(chat,cp,'recent',{conversationId});
   const [messageId,entryId]=await call(chat,cp,'allocate',{count:2});
   await mutate(chat,cp,'begin-attributed-append',{
     conversationId,messageId,entryId,text,attachments:[],
     expectedConversationRevision:conversation.revision,expectedLastEntryId:conversation.lastEntryId,
     attribution:{kind:'player',actorId:playerId,name:'Morgan',generatedBy:null}
   });
 }
 for(let i=1;i<6;i++)await append(`Fixture message ${i}`);
 await cdp.evaluate('document.querySelector(".node[data-id]").click()',homePanel); await cdp.openPanel('Chat');let panel=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat');
 await cdp.selectConversation("Inspector source",panel);
 await eventually(()=>cdp.evaluate('!!document.querySelector(".composer textarea:not(:disabled)")',panel),'composer');
 await cdp.waitText('Fixture message 5',panel);
 await eventually(()=>cdp.evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Message inspector")',panel),'discovery');assert.equal((await widgets()).length,0);checks.push('discovery is inert before an explicit click');
 await openRow(0,panel);await cdp.click('Close Message inspector',panel);await pause(900);await count(0);checks.push('closing before delayed child connection leaves no late view');
 await openRow(0,panel);await count(1);let first=await eventually(async()=>{const v=(await data())[0];return v?.text?v:null;},'fixture read');assert.equal(first.text,'Fixture message 0');assert.deepEqual(Object.keys(first.context).sort(),['action','conversationId','conversationRevision','entryId','expectedRevision','messageId','sourceFormat','sourceHeadEntryId'].sort());assert.ok(Object.values(first.context).every(v=>typeof v==='string'&&v.length));checks.push('fixture reads the selected entry through its own Chat request with exact captured context');
 // Probe clipping while the article still intersects, not after offscreen retirement.
 await cdp.evaluate(`(()=>{const t=document.querySelector('.transcript'),spacer=document.createElement('div');spacer.id='fixture-probe-spacer';spacer.style.height='3000px';document.querySelector('.message-column').append(spacer);const slot=document.querySelector('.message-view-slot');t.scrollTop+=slot.getBoundingClientRect().top-t.getBoundingClientRect().top+45;})()`,panel);
 await pause(500);const geometry={panel:await cdp.evaluate(`(()=>{const r=e=>{const v=e.getBoundingClientRect();return {left:v.left,top:v.top,right:v.right,bottom:v.bottom,width:v.width,height:v.height}};return {transcript:r(document.querySelector('.transcript')),slot:r(document.querySelector('.message-view-slot')),article:r(document.querySelector('article.message'))};})()`,panel),root:await cdp.evaluate(`(()=>{const r=e=>{const v=e.getBoundingClientRect();return {left:v.left,top:v.top,right:v.right,bottom:v.bottom,width:v.width,height:v.height}};return {frames:[...document.querySelectorAll('iframe')].map(r),slots:[...document.querySelectorAll('.rtw-view-slot')].map(r),children:[...document.querySelectorAll('.rtw-view-slot iframe')].map(r)};})()`)};await writeFile(join(root,'clipping-geometry.json'),JSON.stringify(geometry,null,2));const probeShot=await cdp.call('Page.captureScreenshot',{format:'png'});await writeFile(join(root,'clipping-probe.png'),Buffer.from(probeShot.data,'base64'));assert.ok(geometry.root.slots[0].top >= geometry.root.frames[0].top+geometry.panel.transcript.top-1,'widget slot must be clipped to the transcript top');assert.ok(Math.abs(geometry.root.children[0].height-220)<1,'clipping preserves the full child viewport');assert.ok(geometry.root.children[0].top < geometry.root.slots[0].top-40,'child is offset within its clipped box');checks.push('partial clipping preserves the child viewport and offsets it under the transcript edge');
 await cdp.evaluate(`(()=>{document.querySelector('#fixture-probe-spacer').remove();document.querySelector('.transcript').scrollTo(0,0);})()`,panel);await pause(200);
 const fixtureContext=(await widgets())[0];
 const clipCompatibility=await cdp.evaluate(`(async()=>{const {client,context}=window.__messageFixture;const own=(await client.views()).find(v=>v.title==='Message inspector fixture');if(!own)throw Error('fixture view unavailable');const slot=crypto.randomUUID().replaceAll('-','');const rect={x:0,y:0,width:10,height:10};await client.request('ui.slot.mount',{slot,reference:{instanceId:own.restoreKey.instanceId,componentId:own.restoreKey.componentId,activation:own.activation},rect,state:context});let invalid;try{await client.request('ui.slot.update',{slot,rect,clip:{x:0,y:0,width:-1,height:10}});invalid='accepted';}catch(e){invalid=e.code;}finally{await client.request('ui.slot.close',{slot});}return invalid;})()`,fixtureContext);assert.equal(clipCompatibility,'invalid-request');await count(1);checks.push('an omitted clip remains accepted and an invalid clip is rejected');
 const forged=await cdp.evaluate(`(async()=>{const {client,context}=window.__messageFixture;const {conversationId,messageId,expectedRevision}=context;const entryId=crypto.randomUUID();const payload=new TextEncoder().encode(JSON.stringify({method:'get-message',conversationId,entryId,messageId,expectedRevision}));for(let attempt=0;;attempt++){try{const replies=await client.query('rintawa/chat/v1',payload);return JSON.parse(new TextDecoder().decode(replies[0]));}catch(e){if(attempt>=4||e.code!=='unavailable')throw e;await new Promise(r=>setTimeout(r,100));}}})()`,fixtureContext);assert.equal(forged.ok,false);assert.equal(forged.error.code,'not-found');checks.push('forged entry membership is rejected under the widget principal');
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:400,height:900,deviceScaleFactor:1,mobile:false});
 await cdp.call('Page.bringToFront');
 await cdp.call('Emulation.setFocusEmulationEnabled',{enabled:true});
 await cdp.evaluate("document.querySelector('.world-host .rtw-view-slot iframe').focus()",undefined,true);
 await eventually(()=>cdp.evaluate(`(()=>{const b=document.querySelector('button[aria-label="Close Message inspector"]');if(!b)return false;b.blur();b.focus();return document.hasFocus()&&document.activeElement===b;})()`,panel),'keyboard close focus');
 await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',text:'\r',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await count(0);checks.push('close receives keyboard focus and Enter closes it at narrow width');
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:2200,deviceScaleFactor:1,mobile:false});
 for(let i=0;i<4;i++){await openRow(i,panel);await count(i+1);await cdp.evaluate(`document.querySelectorAll('.message-view-slot').forEach(e=>e.style.height='96px')`,panel);}const beforeShift=await cdp.evaluate(`Array.from(document.querySelectorAll('.rtw-view-slot'),e=>e.getBoundingClientRect().top)`);const resizeTarget=await cdp.evaluate(`(()=>{const r=document.querySelector('.message-view-slot').getBoundingClientRect();return {right:r.right,bottom:r.bottom,height:r.height};})()`,panel);await pause(150);const parentBox=await cdp.evaluate(`(()=>{const r=document.querySelector('iframe').getBoundingClientRect();return {left:r.left,top:r.top};})()`);const x=parentBox.left+resizeTarget.right-3,y=parentBox.top+resizeTarget.bottom-3;await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:y+64,button:'left',buttons:1});await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y:y+64,button:'left',buttons:0,clickCount:1});await pause(500);const resizeResult={before:resizeTarget,after:await cdp.evaluate(`(()=>{const r=document.querySelector('.message-view-slot').getBoundingClientRect();return {height:r.height,right:r.right,bottom:r.bottom};})()`,panel),parentBox,x,y};await writeFile(join(root,'resize-probe.json'),JSON.stringify(resizeResult,null,2));assert.ok(resizeResult.after.height>resizeTarget.height+30,'pointer dragging the resize grip increases the slot height');await eventually(async()=>{const positions=await cdp.evaluate(`Array.from(document.querySelectorAll('.rtw-view-slot'),e=>e.getBoundingClientRect().top)`);return positions.length===4&&positions[1]>=beforeShift[1]+30;},'second slot tracks resized first slot');checks.push('pointer resizing the first slot moves the second root-owned view');await openRow(4,panel);await pause(350);assert.equal((await widgets()).length,4,'fifth request does not evict an open view');checks.push('four views are retained and a fifth does not mount');
 await cdp.click('Close Message inspector',panel);await count(3);await openRow(4,panel);await count(4);checks.push('capacity is reusable after close');
 // Moving the transcript far away retires the clipped rows.
 await cdp.evaluate(`(()=>{const spacer=document.createElement('div');spacer.style.height='3000px';spacer.id='fixture-scroll-spacer';document.querySelector('.message-column').append(spacer);document.querySelector('.transcript').scrollTo(0,document.querySelector('.transcript').scrollHeight);})()`,panel);await count(0);checks.push('scrolling the rows offscreen closes their views');
 // Changing history invalidates any remaining captured revision.
 await cdp.evaluate('document.querySelector("#fixture-scroll-spacer")?.remove();document.querySelector(".transcript").scrollTo(0,0)',panel);await openRow(0,panel);await count(1);
 await append('Revision change');await cdp.waitText('Revision change',panel);await count(0);checks.push('conversation revision change closes all captured views');
 await cdp.evaluate('document.querySelector(".transcript").scrollTo(0,0)',panel);await openRow(0,panel);await count(1);const source=await eventually(async()=>{const x=(await data())[0];return x?.text?x:null;},'source context');
 await cdp.evaluate(`(()=>{const row=document.querySelectorAll('article.message')[1];row.querySelector('.history-trigger').click();[...row.querySelectorAll('button')].find(button=>button.textContent.trim()==='Edit').click();})()`,panel,true);await cdp.setInput('.history-editor','Edited second message',panel);await cdp.click('Save',panel);await cdp.waitText('Edited second message',panel);await count(0);await openRow(0,panel);await count(1);
 const branch=await eventually(async()=>{const x=(await data())[0];return x?.text?x:null;},'branch context');assert.equal(branch.text,source.text);assert.equal(branch.context.messageId,source.context.messageId);assert.notEqual(branch.context.conversationId,source.context.conversationId);assert.notEqual(branch.context.entryId,source.context.entryId);checks.push('editing creates a version sharing the first body with a distinct entry');
 await cdp.click('Previous version',panel);await count(0);await cdp.waitText('Revision change',panel);checks.push('changing selection closes the captured view');
 await openRow(0,panel);await count(1);await eventually(async()=>(await data())[0]?.text,'widget read before World stop');stage='world-stop';await cdp.click('Stop World');await count(0);await cdp.waitText('Not running');checks.push('World stop retires the active provider and its view');await cdp.click('Start World');panel=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat after World restart');await cdp.selectConversation('Inspector source',panel);await cdp.waitText('Fixture message 0',panel);await count(0);checks.push('World restart does not automatically reopen a view');await openRow(0,panel);await count(1);await eventually(async()=>(await data())[0]?.text,'widget read before Host stop');stage='host-stop';await stopHost();await cdp.waitText('Reconnect');stage='host-restart';launch=await startHost();cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 // A restored foreground World remains stopped after Host restart. Opening
 // it from Home starts it immediately.
 if(await cdp.evaluate('!!document.querySelector(".home-page")')) {
   await cdp.openWorld('Message view acceptance');
 } else {
   await cdp.waitText('Not running');
   await cdp.click('Start World');
 }
 panel=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat after restart');await cdp.selectConversation('Inspector source',panel);await cdp.waitText('Fixture message 0',panel);await count(0);checks.push('restart does not reopen a message view');
 assert.deepEqual(cdp.errors,[],'browser errors');assert.deepEqual(cdp.resourceFailures,[],'failed resources');await writeFile(join(root,'result.json'),JSON.stringify({status:'passed',checks,rpcErrors,browserEvents,errors:cdp.errors,resourceFailures:cdp.resourceFailures},null,2));console.log(JSON.stringify({status:'passed',checks,artifacts:root}));
}catch(error){await writeFile(join(root,'failure.json'),JSON.stringify({error:redact(String(error)),checks,body:await cdp?.body().catch(()=>'<unavailable>'),panels:cdp?await Promise.all((await cdp.panelContexts('.chat')).map(c=>cdp.body(c).catch(()=>'<gone>'))):[],widgets:cdp?await data().catch(()=>[]):[],rootGeometry:cdp?await cdp.evaluate(`(()=>{const r=e=>{const x=e.getBoundingClientRect();return {top:x.top,bottom:x.bottom,width:x.width,height:x.height}};return {slots:[...document.querySelectorAll('.rtw-view-slot')].map(r),frames:[...document.querySelectorAll('iframe')].map(r)};})()`).catch(()=>null):null,chatGeometry:cdp?await Promise.all((await cdp.panelContexts('.chat')).map(c=>cdp.evaluate(`(()=>{const r=e=>{const x=e.getBoundingClientRect();return {top:x.top,bottom:x.bottom,width:x.width,height:x.height}};return {transcript:r(document.querySelector('.transcript')),rows:[...document.querySelectorAll('article.message')].map(r),slots:[...document.querySelectorAll('.message-view-slot')].map(r)};})()`,c).catch(()=>null))):[],rpcErrors,browserEvents,errors:cdp?.errors??[],resourceFailures:cdp?.resourceFailures??[]},null,2));console.error(`Message view smoke failed: ${redact(String(error))}; evidence ${root}`);process.exitCode=1;
}finally{cdp?.socket.close();if(chrome&&chrome.exitCode===null)chrome.kill('SIGTERM');await stopHost();await writeFile(join(root,'host.log'),redact(hostOutput));await writeFile(join(root,'chromium.log'),redact(chromeOutput));}
