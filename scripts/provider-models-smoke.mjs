// Real baseline AI settings/WASM, loopback-only model discovery with synthetic draft credentials.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CDP, eventually, pause, redact } from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'rtwkit-models-')),home=join(root,'home');
let host,chrome,cdp,hostOutput='',chromeOutput='',mode='normal';const checks=[],requests=[],live=new Set();
const server=createServer((request,response)=>{
  assert.equal(request.method,'GET');const auth=request.headers.authorization;assert.equal(auth,['draft-auth','delay-auth'].includes(mode)?'Bearer synthetic-models-key':['replacement-auth','delay-replacement'].includes(mode)?'Bearer synthetic-replacement':undefined);requests.push({url:request.url,mode});
  live.add(response);response.on('close',()=>live.delete(response));
  if(mode==='drop'){request.socket.destroy();return;}
  if(['delay','delay-auth','delay-replacement'].includes(mode)){return;}
  if(mode==='unauthorized'){response.writeHead(401);response.end('private upstream error');return;}
  response.setHeader('content-type','application/json');
  if(mode==='invalid'){response.end('{"models":"private upstream error"}');return;}
  if(mode==='large'){response.end('x'.repeat(4*1024*1024+1));return;}
  if(mode==='large-catalog'){response.end(JSON.stringify({data:Array.from({length:700},(_,i)=>({id:'provider/model-'+String(i).padStart(4,'0'),description:'Metadata '.repeat(240)}))}));return;}
  if(mode==='empty'){response.end('{"data":[]}');return;}
  response.end(JSON.stringify({data:mode==='replacement-auth'?[{id:'replacement-model'}]:request.url==='/v2/models'?[{id:'new-destination'}]:[{id:'zeta'},{id:'alpha'},{id:'alpha'}]}));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
const cli=(...args)=>{const r=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(r.status,0,redact(r.stderr));return r.stdout;};
const install=(slug,permissions)=>{const value=cli('install',join(artifacts,slug+'.rtw'));const id=/^instance = (.+)$/m.exec(value)[1];for(const [component,grants]of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',id,component,grant);return id;};
const start=async()=>{let output='';host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});for(const stream of[host.stdout,host.stderr])stream.on('data',b=>{output+=b;hostOutput+=b;});return eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];},'Host launch',30000);};
const stop=async()=>{if(host&&host.exitCode===null){host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(10000)]);if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);}};
const open=async(scope)=>{await cdp.openSettingsSection('Ai Provider',scope);return eventually(async()=>(await cdp.panelContexts('.ai-settings'))[0],'provider settings');};
const saved=frame=>eventually(()=>cdp.evaluate('!document.querySelector("dialog:modal") && !!document.querySelector(".ai-connection")',frame),'saved provider editor closed');
const showModels=async frame=>{if(!await cdp.evaluate('document.querySelector("#ai-model").getAttribute("aria-expanded")==="true"',frame))await cdp.click('Show models',frame);};
const choices=frame=>cdp.evaluate('[...document.querySelectorAll(".ai-model-option")].map(row=>row.dataset.modelId)',frame);
const choose=async(value,frame)=>{await cdp.setInput('#ai-model',value,frame);await eventually(()=>cdp.evaluate(`(()=>{const row=[...document.querySelectorAll(".ai-model-option")].find(r=>r.dataset.modelId===${JSON.stringify(value)});if(!row)return false;row.click();return true;})()`,frame),'matching model choice');};
try{
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 install('web-ui',{shell:['background-task','world-session-read','composition-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 const owner=install('ai-provider',{backend:['background-task','published-preference-read','published-preference-write','shared-credential-read'],settings:['background-task','secret-prompt','credential-manage']});
 cli('package-install',join(artifacts,'TextRoleplay.rtw'));
 let launch=await start();chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(root,'chromium')}`,'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeOutput+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'debugger');const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of['Runtime.enable','Page.enable','Log.enable','Network.enable'])await cdp.call(method);await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`{const Native=WebSocket;window.__policyWrites=0;window.WebSocket=class extends Native{constructor(...args){super(...args);this.addEventListener('message',event=>{const v=JSON.parse(event.data);if(this.__dropPolicyId!==undefined&&v.id===this.__dropPolicyId&&v.ok){window.__lostPolicyAck=true;this.__dropPolicyId=undefined;event.stopImmediatePropagation();}});}send(value){const v=JSON.parse(value);if(v.method==='runtime-policy.apply-live-change'){window.__policyWrites++;if(window.__dropNextPolicyAck){window.__dropNextPolicyAck=false;this.__dropPolicyId=v.id;}}super.send(value);}};}`});cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 let frame=await open();
 const connectPolicyRpc=()=>cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let root,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=reject;ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){root=v.channel;resolve();}else{const p=pending.get(v.id);if(p){pending.delete(v.id);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}}};});window.__policyRpc=(method,args)=>new Promise((resolve,reject)=>{const id=String(++n);pending.set(id,{resolve,reject});ws.send(JSON.stringify({v:1,id,channel:root,method,args}));});})()`);await connectPolicyRpc();
 const inspect=()=>cdp.evaluate(`window.__policyRpc('runtime-policy.live-component',{scopeId:'host',instanceId:${JSON.stringify(owner)},componentId:'backend'})`);
 const before=await inspect();const mounted=await cdp.evaluate('location.href',frame);
 await cdp.click('Add provider',frame);await cdp.click('Ollama',frame);await cdp.setInput('#ai-label','Preserved setup draft',frame);await cdp.setInput('#ai-url',origin+'/v1 ',frame);await cdp.waitText('Permission required',frame);assert.equal(requests.length,0);
 mode='draft-auth';await cdp.setInput('#ai-api-key','synthetic-models-key',frame);await cdp.waitText('Allow access');await eventually(async()=>(await cdp.body()).includes(origin),'exact origin in permission review');
 await cdp.evaluate('window.__dropNextPolicyAck=true');
 await cdp.click('Allow selected');await cdp.waitText('Check current access');assert.equal(await cdp.evaluate('window.__lostPolicyAck'),true);
 const effectiveWhileUnknown=await inspect();assert.ok(effectiveWhileUnknown.granted.includes('http-request'));
 await cdp.click('Check current access');await cdp.waitText('Models loaded',frame);assert.equal(await cdp.evaluate('window.__policyWrites'),1,'reconciliation never repeats the accepted policy change');
 const after=await inspect();assert.deepEqual(after.target,before.target);assert.ok(after.granted.includes('http-request'));assert.deepEqual(after.httpOrigins,[origin]);assert.ok(after.reusable.granted.includes('http-request'));assert.deepEqual(after.reusable.httpOrigins,[origin]);
 assert.equal(await cdp.evaluate('location.href',frame),mounted);assert.equal(await cdp.evaluate('document.querySelector("#ai-label").value',frame),'Preserved setup draft');assert.equal(await cdp.evaluate('document.querySelector("#ai-url").value',frame),origin+'/v1 ');assert.equal(cdp.worldCalls.filter(c=>c.method==='world-sessions.set-active').length,0);
 mode='normal';await cdp.setInput('#ai-api-key','',frame);await cdp.waitText('Models loaded',frame);
 checks.push('entering a draft token automatically opens one grouped live consent and loads models before Save; consent grants HTTP/origin without restart, preserves activation/frame/draft, and reconciles a deliberately lost acknowledgement without replay');
 mode='delay';await cdp.setInput('#ai-model','manual-before-approval',frame);await cdp.click('Save provider',frame);await saved(frame);await eventually(()=>cdp.evaluate('![...document.querySelectorAll("dialog:modal h2")].some(h=>h.textContent==="Allow access")'),'already granted setup needs no extra consent');
 await cdp.click('Close dialog');await eventually(async()=>!(await cdp.panelContexts('.ai-settings')).length,'initial setup unmounted');
 frame=await open();await cdp.click('Edit',frame);await showModels(frame);await eventually(async()=>(await choices(frame)).join()==='alpha,zeta','first successful draft promoted at Save before any saved GET succeeds');
 await cdp.click('Cancel',frame);mode='normal';for(const response of live)response.end(JSON.stringify({data:[{id:'alpha'},{id:'zeta'}]}));await cdp.waitText('Models loaded',frame);
 checks.push('successful draft inventory is promoted only after Save and survives reopening even when no saved GET has completed');

 await cdp.click('Edit',frame);await cdp.waitText('Models loaded',frame);await showModels(frame);assert.deepEqual(await choices(frame),['alpha','zeta']);await choose('zeta',frame);assert.equal(await cdp.evaluate('document.querySelector("#ai-model").value',frame),'zeta');await cdp.click('Save provider',frame);await saved(frame);await cdp.waitText('zeta',frame);await cdp.waitText('Models loaded',frame);assert.ok(requests.every(r=>r.url==='/v1/models'));
 checks.push('automatic GET discovery after approval returns sorted unique model choices; selection saves the model without generation');
 mode='delay';const heldCount=requests.length;await cdp.click('Edit',frame);await showModels(frame);
 await eventually(async()=>(await choices(frame)).join()==='alpha,zeta','cached models remain available during refresh');
 await eventually(()=>requests.length>heldCount&&live.size===1,'held edit refresh');
 await cdp.setInput('#ai-model','alp',frame);assert.deepEqual(await choices(frame),['alpha']);
 mode='normal';for(const response of live)response.end(JSON.stringify({data:[{id:'alpha'},{id:'alphabet'},{id:'zeta'}]}));
 await cdp.waitText('Models loaded',frame);
 assert.deepEqual(await choices(frame),['alpha','alphabet']);assert.equal(await cdp.evaluate('document.querySelector("#ai-model").value',frame),'alp');
 await cdp.click('Cancel',frame);
 checks.push('cached choices are available while refresh is held; active search survives the replacement inventory');
 await cdp.waitText('Models loaded',frame);
 // The panel is destroyed, not just its Edit dialog. Keep the upstream silent
 // throughout each reopen so only durable data can supply these choices.
 await cdp.click('Close dialog');await eventually(async()=>!(await cdp.panelContexts('.ai-settings')).length,'settings iframe unmounted');
 mode='delay';frame=await open();await cdp.click('Edit',frame);await showModels(frame);
 await eventually(async()=>(await choices(frame)).join()==='alpha,zeta','cached inventory after settings remount');
 await cdp.click('Cancel',frame);await cdp.click('Close dialog');
 await cdp.call('Page.navigate',{url:'about:blank'});await stop();
 launch=await start();cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();await connectPolicyRpc();
 frame=await open();await cdp.click('Edit',frame);await showModels(frame);
 await eventually(async()=>(await choices(frame)).join()==='alpha,zeta','cached inventory after actual host restart');
 await choose('zeta',frame);assert.equal(await cdp.evaluate('document.querySelector("#ai-model").value',frame),'zeta');
 mode='normal';for(const response of live)response.end(JSON.stringify({data:[{id:'alpha'},{id:'zeta'}]}));
 await cdp.click('Cancel',frame);await cdp.waitText('Models loaded',frame);
 checks.push('last saved model list remains searchable and selectable during a silent refresh after Settings unmount and full host restart');
 // Verify durable authenticated discovery against the saved native binding,
 // then replace that binding before allowing the new probe to complete.
 await cdp.click('Edit',frame);await cdp.waitText('Models loaded',frame);
 mode='draft-auth';await cdp.setInput('#ai-api-key','synthetic-models-key',frame);await cdp.waitText('Models loaded',frame);
 await cdp.click('Save provider',frame);await saved(frame);await cdp.waitText('Models loaded',frame);
 await cdp.click('Close dialog');await eventually(async()=>!(await cdp.panelContexts('.ai-settings')).length,'authenticated settings unmounted');
 mode='delay-auth';frame=await open();await cdp.click('Edit',frame);await showModels(frame);
 await eventually(async()=>(await choices(frame)).join()==='alpha,zeta','authenticated durable inventory with matching bound key');
 mode='delay-replacement';await cdp.setInput('#ai-api-key','synthetic-replacement',frame);await showModels(frame);
 assert.deepEqual(await choices(frame),[],'credential replacement clears the prior context');
 await cdp.click('Save provider',frame);await saved(frame);await cdp.click('Close dialog');
 await eventually(async()=>!(await cdp.panelContexts('.ai-settings')).length,'replacement settings unmounted');
 const replacementCount=requests.length;frame=await open();await cdp.click('Edit',frame);await showModels(frame);await eventually(()=>requests.slice(replacementCount).some(r=>r.mode==='delay-replacement'),'replacement probe held');
 assert.deepEqual(await choices(frame),[],'old authenticated cache cannot survive save with a replacement key');
 mode='replacement-auth';for(const response of live)response.end(JSON.stringify({data:[{id:'replacement-model'}]}));
 await cdp.waitText('Models loaded',frame);assert.deepEqual(await choices(frame),['replacement-model']);
 await cdp.click('Use an existing key',frame);mode='normal';await cdp.click('Use without API key',frame);
 await cdp.waitText('Models loaded',frame);await cdp.click('Save provider',frame);await saved(frame);await cdp.waitText('Models loaded',frame);
 checks.push('authenticated cache is reusable with the matching native key and invalidated on actual saved credential replacement');


 mode='large-catalog';await cdp.click('Edit',frame);await cdp.waitText('Models loaded',frame);
 await showModels(frame);
 await eventually(()=>cdp.evaluate('document.querySelector(".ai-model-result-count")?.textContent.includes("700 models")',frame),'all 700 models loaded');
 assert.equal((await choices(frame)).length,100,'initial list is bounded');
 await cdp.setInput('#ai-model','0699',frame);
 await eventually(async()=>(await choices(frame)).join()==='provider/model-0699','search reaches last model');
 await cdp.click('Cancel',frame);checks.push('Large gateway catalog loads all 700 model IDs despite megabytes of ignored metadata');
 for(const [next,expected]of[['empty','Models loaded'],['invalid','Incompatible response'],['unauthorized','Authentication failed'],['large','Response too large'],['drop','Offline']]){
  mode=next;await cdp.click('Check connection',frame);await cdp.waitText(expected,frame);assert.ok(!(await cdp.body(frame)).includes('private upstream error'));
 }
 checks.push('empty inventory stays Models loaded; incompatible/401/oversize/transport failures are distinct and hide upstream bodies');
 mode='normal';await cdp.click('Edit',frame);await cdp.waitText('Models loaded',frame);mode='delay';await cdp.click('Refresh models',frame);await eventually(()=>live.size===1,'held discovery');await cdp.setInput('#ai-url',origin+'/v2',frame);await showModels(frame);assert.deepEqual(await choices(frame),[],'old destination list invalidated immediately');mode='normal';for(const response of live)response.end(JSON.stringify({data:[{id:'new-destination'}]}));await cdp.waitText('Models loaded',frame);await showModels(frame);assert.deepEqual(await choices(frame),['new-destination']);await eventually(()=>live.size===0,'old probe released');
 checks.push('changing destination closes the admitted read and stale results cannot replace the current model list');
 const count=requests.length;mode='draft-auth';await cdp.setInput('#ai-api-key','synthetic-models-key',frame);await showModels(frame);assert.deepEqual(await choices(frame),[],'old keyless list is not shown with a new credential');await cdp.waitText('Models loaded',frame);assert.ok(requests.length>count);assert.equal(requests.at(-1).url,'/v2/models');assert.equal(await cdp.evaluate('document.querySelector("#ai-auth")',frame),null);mode='normal';await cdp.setInput('#ai-api-key','',frame);await cdp.waitText('Models loaded',frame);await cdp.click('Cancel',frame);
 checks.push('a typed draft key discovers models at a changed destination; clearing it restores unauthenticated discovery without reusing the saved credential');
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:640,height:900,deviceScaleFactor:1,mobile:false});await cdp.click('Edit',frame);assert.equal(await cdp.evaluate('(()=>{const r=document.querySelector("dialog:modal").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;})()',frame),true);await cdp.click('Cancel',frame);
 checks.push('model picker remains within the narrow Settings viewport');
 await cdp.click('Close dialog');
 await cdp.click('New World');
 await cdp.chooseTemplate();await cdp.setInput('#world-name','Provider models');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".template-approval input")'),'World permission review');
 await cdp.evaluate('document.querySelector(".template-approval input").click()');
 await cdp.click('Create world');
 await eventually(async()=>{
  let worlds;try{worlds=await cdp.evaluate(`window.__policyRpc('world-sessions.list-worlds',{})`);}catch(error){if(error.message.includes('unavailable'))return null;throw error;}
  const world=worlds.find(row=>row.title==='Provider models');if(world?.lastError)throw Error(world.lastError);
  return world?.active&&world.pendingActive===null;
 },'World active after stock-template cold start',60000);
 const beforeWorldProbes=requests.length;
 frame=await open();
 await cdp.waitText('Models loaded',frame);
 assert.ok(requests.slice(beforeWorldProbes).some(r=>r.url==='/v1/models'));
 await cdp.click('Add provider',frame);
 await cdp.click('Ollama',frame);
 await cdp.setInput('#ai-label','Second local provider',frame);
 await cdp.setInput('#ai-url',origin+'/v2',frame);
 await cdp.waitText('Models loaded',frame);
 assert.equal(await cdp.evaluate('document.querySelector("#ai-model").value',frame),'');
 await choose('new-destination',frame);
 await cdp.click('Save provider',frame);
 await saved(frame);
 await eventually(()=>cdp.evaluate('document.querySelectorAll(".ai-connection .ai-connectivity.models-loaded").length === 2',frame),'primary and additional provider both online');
 const providers=await cdp.evaluate(`[...document.querySelectorAll('article.ai-connection')]
   .map(card=>[card.querySelector('h3').textContent,card.dataset.active])`,frame);
 assert.deepEqual(providers,[['Preserved setup draft','true'],['Second local provider','false']]);
 const activeCard=()=>cdp.evaluate('document.querySelector(".ai-connection[data-active=true] h3")?.textContent',frame);
 const clickProvider=async label=>{await cdp.click('Select '+label,frame);await eventually(async()=>await activeCard()===label,'active provider '+label);};
 frame=await open('world');
 await clickProvider('Second local provider');
 assert.equal(await cdp.evaluate('document.querySelector(".ai-default-tag").closest("article").querySelector("h3").textContent',frame),'Preserved setup draft');
 await clickProvider('Preserved setup draft');
 frame=await open('general');await clickProvider('Second local provider');
 frame=await open('world');await eventually(async()=>await activeCard()==='Second local provider','World inherits new Home provider');
 frame=await open('general');await clickProvider('Preserved setup draft');
 frame=await open('world');await eventually(async()=>await activeCard()==='Preserved setup draft','World inherits restored Home provider');
 checks.push('World card selection pins locally; selecting Default follows two successive Home changes');
 checks.push('World model discovery works for a keyless draft before model selection and for both primary and additional saved providers');
 await cdp.evaluate('[...document.querySelectorAll("article.ai-connection")[1].querySelectorAll("button")].find(b=>b.textContent==="Delete").click()',frame,true);
 await cdp.click('Delete provider',frame);await saved(frame);
 await eventually(()=>cdp.evaluate('document.querySelectorAll("article.ai-connection").length===1 && document.querySelector("article.ai-connection h3").textContent==="Preserved setup draft"',frame),'second provider deleted');
 mode='delay';await cdp.click('Add provider',frame);await cdp.click('Ollama',frame);await cdp.setInput('#ai-url',origin+'/v2',frame);await showModels(frame);
 assert.deepEqual(await choices(frame),[],'deleted provider inventory is not reused by a new provider at the same URL');
 await cdp.click('Cancel',frame);mode='normal';for(const response of live)response.end(JSON.stringify({data:[{id:'alpha'},{id:'zeta'}]}));
 checks.push('deleting a provider ends its inventory lifetime; a new provider at the same destination starts without that list');

 assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);console.log(JSON.stringify({root,checks},null,2));
}finally{
 if(cdp){try{for(const frame of await cdp.panelContexts('.ai-settings'))await writeFile(join(root,'frame.txt'),redact(await cdp.body(frame)));await writeFile(join(root,'last-page.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));await writeFile(join(root,'body.txt'),redact(await cdp.body()));}catch{}}
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures,requests},null,2));await writeFile(join(root,'host.log'),redact(hostOutput));await writeFile(join(root,'chromium.log'),redact(chromeOutput));
 if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),pause(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}await stop();for(const response of live)response.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));console.log('Evidence:',root);
}
