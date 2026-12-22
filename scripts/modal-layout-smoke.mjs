import { finishImportedSetup } from './native-setup-browser.mjs';
// Real browser/WASM: scoped UI protocols, upfront consent and optional real Ollama.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rtwkit-modal-layout-')),home=join(root,'home'),checks=[];
const model=process.env.RTWKIT_OLLAMA_MODEL??'fixture-model';let origin=process.env.RTWKIT_OLLAMA_ORIGIN??'http://127.0.0.1:11434',server;
let host,chrome,cdp,hostOutput='',chromeOutput='';const requests=[];
const cli=(...args)=>{const r=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(r.status,0,redact(r.stderr));return r.stdout;};
const install=(slug,permissions)=>{const output=cli('install',join(artifacts,slug+'.rtw'));const id=/^instance = (.+)$/m.exec(output)[1];for(const [component,grants]of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',id,component,grant);return id;};
const panel=selector=>eventually(async()=>(await cdp.panelContexts(selector))[0],selector,30000);
const rpc=(method,args={})=>cdp.evaluate(`window.__protocolAdmin.rpc(${JSON.stringify(method)},${JSON.stringify(args)})`);
const query=(world,title,point,call)=>cdp.evaluate(`window.__protocolAdmin.query(${[world,title,point,call].map(JSON.stringify).join(',')})`);
const readQuery=async(...args)=>{for(let i=0;;i++){try{return await query(...args);}catch(error){if(i>=9||!/unavailable/.test(error.message))throw error;await pause(100);}}};
async function settings(){await cdp.openSettings();const renderer=await panel('.settings-layout');await cdp.waitText('Ai Provider',renderer);await cdp.click('Ai Provider',renderer);const ai=await panel('.ai-settings');await cdp.waitText('Ai Provider',ai);await eventually(()=>cdp.evaluate('!!document.querySelector(".ai-toolbar")',ai),'AI settings loaded');return {renderer,ai};}
async function approve(){await eventually(()=>cdp.evaluate('[...document.querySelectorAll("dialog:modal button")].some(b=>b.textContent==="Allow selected"&&!b.disabled)'),'consent ready');await cdp.click('Allow selected');await eventually(()=>cdp.evaluate('![...document.querySelectorAll("dialog:modal h2")].some(h=>h.textContent==="Allow access")'),'consent closed');}
async function upload(file,context){await cdp.call('DOM.enable',{},context.sessionId);const input=await cdp.call('Runtime.evaluate',{expression:'document.querySelector("input[type=file]")',contextId:context.id},context.sessionId);const {node}=await cdp.call('DOM.describeNode',{objectId:input.result.objectId},context.sessionId);await cdp.call('DOM.setFileInputFiles',{backendNodeId:node.backendNodeId,files:[file]},context.sessionId);await cdp.call('Runtime.releaseObject',{objectId:input.result.objectId},context.sessionId);}
async function create(name){await cdp.click('New World');await cdp.chooseTemplate();await cdp.setInput('#world-name',name);await eventually(()=>cdp.evaluate('!!document.querySelector(".template-approval input")'),'creation access ready');await cdp.evaluate('document.querySelector(".template-requirements summary").click()');const text=await cdp.body();assert.ok(text.includes(origin),'known AI origin is in the common permission list');assert.equal(await cdp.evaluate('!!document.querySelector(".template-access-summary")'),false);assert.ok(text.includes('published-preference-write'));assert.equal(await cdp.evaluate('document.querySelector("dialog button[type=submit]").disabled'),true);await cdp.evaluate('document.querySelector(".template-approval input").click()');await cdp.click('Create world');await cdp.waitText('Stop World');const welcome=await panel('.narrator-app');await eventually(()=>cdp.evaluate('!!document.querySelector("#story-card-file:not(:disabled)")',welcome),'Narrator import field ready',90000);return welcome;}
try{
 if(!process.env.RTWKIT_OLLAMA_MODEL){server=createServer((request,response)=>{let data='';request.on('data',b=>data+=b);request.on('end',()=>{if(request.method==='GET'){response.setHeader('content-type','application/json');response.end(JSON.stringify({data:[{id:model}]}));return;}const body=JSON.parse(data);requests.push(body);response.writeHead(200,{'content-type':'text/event-stream'});response.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content:'Hello from the local library.'},finish_reason:'stop'}]})}\n\n`);response.end('data: [DONE]\n\n');});});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;}
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','world-session-write','runtime-policy-write'],home:['background-task','world-session-read']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 const baselineAi=install('ai-provider',{backend:['background-task'],settings:['background-task']});
 cli('package-install',join(artifacts,'TextRoleplay.rtw'));
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 let output='';host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});for(const stream of[host.stdout,host.stderr])stream.on('data',b=>{output+=b;hostOutput+=b;});
 const launch=await eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];},'Host launch',30000);
 chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(root,'chromium')}`,'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeOutput+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'Chrome debugger');const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of['Runtime.enable','Page.enable','Network.enable','Log.enable'])await cdp.call(method);await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 const homeFrame=await panel('.home-content');await cdp.waitText('Your worlds',homeFrame);assert.equal(await cdp.evaluate('!!document.querySelector(".home-content")'),false);checks.push('Home content belongs to the separately selected ordinary Home provider');
 await cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let root,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=reject;ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){root=v.channel;resolve();}else{const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}}};});const rpc=(channel,method,args={})=>new Promise((resolve,reject)=>{const id=String(++n),timer=setTimeout(()=>{pending.delete(id);reject(Error('rpc timeout'));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel,method,args}));});window.__protocolAdmin={rpc:(method,args)=>rpc(root,method,args),query:async(world,title,point,call)=>{const views=await rpc(root,'ui.list'),view=views.filter(v=>v.worldId===world&&v.title===title);if(view.length!==1)throw Error('ambiguous view');const binding=await rpc(root,'ui.mount',{id:view[0].id});try{const handle=await rpc(binding.channel,'transport.begin-query',{point,payload:btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(call))))});for(let i=0;i<200;i++){const replies=await rpc(binding.channel,'transport.poll-query',{handle});if(replies!==null){if(replies.length===0)throw Error('unavailable');if(replies.length!==1)throw Error('ambiguous reply');return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(replies[0]),c=>c.charCodeAt(0))));}await new Promise(r=>setTimeout(r,20));}throw Error('query timeout');}finally{await rpc(root,'ui.unmount',{channel:binding.channel});}}};})()`);

 const snapshots=[];
 const settle=()=>cdp.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
 const rects=async()=>({root:await cdp.evaluate(`(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {body:rect(document.querySelector('.shell-body')),dock:rect(document.querySelector('.world-stage')),frames:[...document.querySelectorAll('.world-stage iframe')].map(rect)};})()`),chat:await Promise.all((await cdp.panelContexts('.chat')).map(frame=>cdp.evaluate(`(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {thread:rect(document.querySelector('.thread')),composer:rect(document.querySelector('.composer-area')),draft:document.querySelector('.composer textarea').value,scroll:document.querySelector('.transcript').scrollTop};})()`,frame)))});
 const capture=async label=>{await settle();const value=await rects();snapshots.push({label,value});await writeFile(join(root,'modal-geometry.json'),JSON.stringify(snapshots,null,2));return value;};
 const stable=async(label,before)=>{const after=await capture(label);assert.deepEqual(after,before,`${label}: modal must preserve underlying workspace, document/composer geometry, draft and scroll`);};
 const shot=async name=>writeFile(join(root,name+'.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
 let before=await capture('Home before Settings');
 await cdp.openSettings();await panel('.settings-layout');await stable('Home Settings open',before);await shot('home-settings-open');await cdp.click('Close dialog');await stable('Home Settings closed',before);
 checks.push('Home Settings has no shell grid row and preserves workspace dimensions while open and after closing');
 let {ai}=await settings();await cdp.click('Add provider',ai);await cdp.click('Ollama',ai);await cdp.setInput('#ai-label','Modal test provider',ai);await cdp.setInput('#ai-url',origin+'/v1',ai);await cdp.setInput('#ai-model',model,ai);await cdp.click('Save provider',ai);await approve();await cdp.waitText('Models loaded',ai);await cdp.click('Close dialog');
 const welcome=await create('Modal World');const world=(await rpc('world-sessions.list-worlds')).find(w=>w.title==='Modal World');
 const card=join(root,'synthetic.json');await writeFile(card,JSON.stringify({spec:'chara_card_v2',spec_version:'2.0',data:{name:'Ada',description:'Synthetic modal test',personality:'',scenario:'',first_mes:'Modal layout greeting.',mes_example:'',creator_notes:'',system_prompt:'',post_history_instructions:'',alternate_greetings:[],tags:[],creator:'test',character_version:'1',extensions:{}}}));await upload(card,welcome);await finishImportedSetup(cdp,welcome);
 let chat=await panel('.chat');await cdp.waitText('Modal layout greeting.',chat);
 const threadWidth=()=>cdp.evaluate('document.querySelector(".thread").getBoundingClientRect().width',chat);
 const initialWidth=await threadWidth();
 await cdp.click('Toggle conversations',chat);
 await eventually(()=>cdp.evaluate('!!document.querySelector(".chat-drawer.right[open]:not(:modal)")',chat),'chat picker');
 assert.equal(await threadWidth(),initialWidth);
 await cdp.click('Close',chat);
 checks.push('chat picker overlays the transcript without changing its width');
 await cdp.setInput('.composer textarea','Keep this unsent draft',chat);before=await capture('World before Settings');
 ({ai}=await settings());await stable('World Settings open',before);await shot('world-settings-open');
 await cdp.click('Add provider',ai);await cdp.click('Ollama',ai);await stable('nested AI editor open',before);await shot('nested-editor-open');await cdp.click('Cancel',ai);await stable('nested AI editor closed',before);await cdp.click('Close dialog');await stable('World Settings closed',before);
 checks.push('World Settings and nested AI editor preserve Chat iframe/composer dimensions, scroll and unsent draft while open and on close');
 const aiView=(await rpc('ui.list')).find(v=>v.worldId===world.worldId&&v.title==='Ai Provider');const targetArgs={scopeId:`world:${world.worldId}`,instanceId:aiView.restoreKey.instanceId,componentId:'backend'};
 let policy=await rpc('runtime-policy.live-component',targetArgs);await rpc('runtime-policy.apply-live-change',{change:{target:policy.target,delta:{revokeRuntime:['http-request']}}});
 ({ai}=await settings());await cdp.waitText('Permission required',ai);await cdp.click('Check connection',ai);await cdp.waitText('Allow access');await stable('nested Native permission dialog open',before);await shot('permission-dialog-open');await cdp.click('Cancel');await stable('Native permission dialog closed',before);await cdp.click('Close dialog');
 policy=await rpc('runtime-policy.live-component',targetArgs);await rpc('runtime-policy.apply-live-change',{change:{target:policy.target,delta:{grantRuntime:['http-request']}}});
 checks.push('Native permission confirmation above Settings preserves the underlying workspace and draft');
 for(const label of ['Export World','Delete World']){
  before=await capture('before '+label);await cdp.click('Workspace controls');await cdp.click(label+'…');await cdp.waitText(label);await stable(label+' open',before);await cdp.click('Cancel');await stable(label+' closed',before);
 }
 before=await capture('before Create World');await cdp.click('New World');await cdp.waitText('Create a world');await stable('Create World open',before);await cdp.click('Cancel');await stable('Create World closed',before);
 before=await capture('before New scene');await cdp.click('New scene',chat);await cdp.waitText('New scene',chat);await stable('New scene open in child',before);await cdp.click('Cancel',chat);await stable('New scene closed in child',before);
 checks.push('Export/Delete/Create World review dialogs, popovers and child New scene dialog preserve layout without executing mutations');
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:640,height:800,deviceScaleFactor:1,mobile:false});await settle();before=await capture('narrow before Settings');await settings();await stable('narrow Settings open',before);await shot('narrow-settings-open');await cdp.click('Close dialog');await stable('narrow Settings closed',before);
 checks.push('narrow Settings preserves the original workspace height and composer position');
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});await settle();
 assert.equal((await cdp.panelContexts('.chat')).length,1);
 before=await capture('wide before Settings');await settings();await stable('wide Settings open',before);await cdp.click('Close dialog');await stable('wide Settings closed',before);
 checks.push('one stage keeps its layout when settings are opened and closed');
 assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);console.log(JSON.stringify({root,checks},null,2));

}finally{
 if(cdp){try{await writeFile(join(root,'last-page.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));await writeFile(join(root,'body.txt'),redact(await cdp.body()));}catch{}}
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures,requests},null,2));await writeFile(join(root,'host.log'),redact(hostOutput));await writeFile(join(root,'chromium.log'),redact(chromeOutput));
 if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),pause(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}
 if(host&&host.exitCode===null){host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(10000)]);if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);}
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}console.log('Evidence:',root);
}
