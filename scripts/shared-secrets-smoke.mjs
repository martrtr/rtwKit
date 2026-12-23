// Real Host/WASM/browser secret entry and authority regression; synthetic values only.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,appendFile,} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rtwkit-secrets-')),home=join(root,'home'),checks=[];
checks.push=(...names)=>{console.log('CHECK:',...names);return Array.prototype.push.apply(checks,names);};
const first='synthetic-'+randomUUID(),rotated='rotated-'+randomUUID();let expected=first,authorized=0;
let host,chrome,cdp,hostOutput='',chromeOutput='';
const server=createServer((request,response)=>{response.setHeader('content-type','application/json');if(request.headers.authorization!==`Bearer ${expected}`){response.writeHead(401);response.end('{}');return;}authorized++;response.end('{"data":[{"id":"synthetic-model"}]}');});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
const storedCredential=id=>{const db=new DatabaseSync(join(home,'credentials/secrets.sqlite3'),{readOnly:true});try{return db.prepare('SELECT value FROM managed WHERE id=?').get(id);}finally{db.close();}};
const cli=(...args)=>{const result=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(result.status,0,redact(result.stderr));return result.stdout;};
const install=(slug,permissions)=>{const id=/^instance = (.+)$/m.exec(cli('install',join(artifacts,slug+'.rtw')))[1];for(const[c,ps]of Object.entries(permissions))for(const p of ps)cli('grant-runtime',id,c,p);return id;};
async function start(){let output='';host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});for(const stream of[host.stdout,host.stderr])stream.on('data',b=>{output+=b;hostOutput+=b;});return eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];},'Host launch',30000);}
async function stop(){if(host&&host.exitCode===null){host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(10000)]);if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);}}
async function admin(){await cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let channel,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=reject;ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){channel=v.channel;resolve();}else{const p=pending.get(v.id);if(p){pending.delete(v.id);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}}};});window.__secretAdmin={rpc:(method,args={},target=channel)=>new Promise((resolve,reject)=>{const id='smoke-'+(++n);pending.set(id,{resolve,reject});ws.send(JSON.stringify({v:1,id,channel:target,method,args}));})};})()`);}
const rpc=(method,args={})=>cdp.evaluate(`window.__secretAdmin.rpc(${JSON.stringify(method)},${JSON.stringify(args)})`);
const operation=async request=>{const handle=await rpc('secret-administration.begin',request);try{return await eventually(async()=>{const status=await rpc('secret-administration.status',{handle});if(status.status==='pending')return null;assert.equal(status.status,'completed',status.code);return status.result;},'secret operation');}finally{await rpc('secret-administration.release',{handle});}};
const open=async()=>{await cdp.openSettingsSection('Ai Provider');return eventually(async()=>(await cdp.panelContexts('.ai-settings'))[0],'AI settings');};
async function addProvider(frame,label){await cdp.click('Add provider',frame);await cdp.click('OpenAI-compatible',frame);await cdp.setInput('#ai-label',label,frame);await cdp.setInput('#ai-url',origin+'/v1',frame);await cdp.setInput('#ai-model','synthetic-model',frame);await cdp.click('Save provider',frame);await cdp.waitText('Saved.',frame);}
// Exercise the preserved trusted picker API directly from the real requester channel.
// Provider settings now use inline scoped controls instead of the old card button.
async function select(frame,index=0,expectDialog=true){
 await cdp.waitText('Add provider',frame);
 await eventually(()=>cdp.evaluate(`!!window.__legacySlots?.[${index}]`),'saved provider slot');
 await cdp.evaluate(`window.__legacyOutcome=null;void window.__legacyPick(${index}).then(outcome=>window.__legacyOutcome=outcome).catch(error=>window.__legacyOutcome=error.message)`);
 if(expectDialog)await cdp.waitText('Select credential');
}
async function closePicker(){await cdp.evaluate(`document.querySelector('dialog:modal .secret-dialog footer button').click()`);await eventually(()=>cdp.evaluate('!document.querySelector(".secret-dialog")'),'picker closed');}
async function selectEntry(id){await eventually(()=>cdp.evaluate(`!!document.querySelector('#secret-choice option[value="${id}"]')`),'saved credential option');await cdp.evaluate(`(()=>{const e=document.querySelector('#secret-choice');e.value=${JSON.stringify(id)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`);}
try{
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});const shell=install('web-ui',{shell:['background-task','world-session-read','world-session-write','runtime-policy-write'],home:['background-task','world-session-read']});install('settings-ui',{settings:['background-task'],appearance:['background-task']});const owner=install('ai-provider',{backend:['background-task','http-request','published-preference-read','published-preference-write','shared-credential-read'],settings:['background-task','secret-prompt','credential-manage']});cli('grant-http-origin',owner,'backend',origin);
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 let launch=await start();chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(root,'chromium')}`,'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeOutput+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'debugger');const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of['Runtime.enable','Page.enable','Log.enable','Network.enable'])await cdp.call(method);await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
 await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`{
 // This legacy-picker fixture creates saved bearer connections through the domain API; the product form now infers authentication from its optional key field.
 const Native=WebSocket;window.__legacySlots=[];
 window.WebSocket=class extends Native{constructor(...args){super(...args);let channel,sequence=0;const pending=new Map();
 const call=(method,args)=>new Promise((resolve,reject)=>{const id='legacy-picker-'+(++sequence);pending.set(id,{resolve,reject});this.send(JSON.stringify({v:1,id,channel,method,args}));});
 this.addEventListener('message',event=>{const v=JSON.parse(event.data),p=pending.get(v.id);if(p){pending.delete(v.id);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}});
 const send=this.send;this.send=text=>{const v=JSON.parse(text);if(v.method==='transport.begin-query-peer'&&v.args.point==='rintawa/ai-provider/v1'){
 channel=v.channel;const q=JSON.parse(atob(v.args.payload));if(q.method==='add-connection'&&q.id){q.config.requiresApiKey=true;v.args.payload=btoa(JSON.stringify(q));text=JSON.stringify(v);const slot='shared.global.ai.connection_'+q.id.replaceAll('-','')+'.api_key';if(!window.__legacySlots.includes(slot))window.__legacySlots.push(slot);}
 window.__legacyPick=async index=>{const a=await call('secrets.request-selection',{componentId:'backend',slot:window.__legacySlots[index]});try{for(;;){const status=await call('secret-prompt.status',{reference:a.reference});if(status.status==='completed')return status.result.outcome;if(status.status==='failed')throw Error(status.code);await new Promise(r=>setTimeout(r,100));}}finally{await call('secret-prompt.release',{reference:a.reference}).catch(()=>{});}};
 }return send.call(this,text);};}};
 }`});
 await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`{const Native=WebSocket;window.__secretCreates=0;window.WebSocket=class extends Native{constructor(...args){super(...args);this.addEventListener('message',event=>{const v=JSON.parse(event.data);if(v.id===this.__drop&&v.ok){this.__drop=undefined;window.__createAckLost=true;event.stopImmediatePropagation();}});}send(text){const v=JSON.parse(text);if(v.method==='secret-administration.begin'&&v.args.operation==='create'){window.__secretCreates++;if(window.__dropCreateAck){window.__dropCreateAck=false;this.__drop=v.id;}}super.send(text);}};}`});
 cdp.rootFrame=(await cdp.call('Page.navigate' ,{url:launch})).frameId;await cdp.waitShell();await admin();let frame=await open();await addProvider(frame,'First consumer');
 await cdp.click('Edit',frame);await cdp.waitText('API key required. Select a saved key or enter a new one.',frame);await cdp.click('Save provider',frame);await cdp.waitText('Saved.',frame);
 await cdp.click('Edit',frame);await cdp.waitText('API key required. Select a saved key or enter a new one.',frame);await cdp.click('Cancel',frame);checks.push('missing saved binding does not silently disable provider authentication');
 await select(frame);await cdp.waitText('Secrets are unavailable');assert.equal(cli('secret-list').includes('shared-sentinel'),false);await closePicker();checks.push('selected shell without secret-manage cannot list or store through real delegated WASM');
 const shellState=await rpc('runtime-policy.live-component',{scopeId:'host',instanceId:shell,componentId:'shell'});await rpc('runtime-policy.apply-live-change',{change:{target:shellState.target,delta:{grantRuntime:['secret-manage']}}});
 // Requester frames must still fail administrative calls after the shell gets its grant.
 const views=await rpc('ui.list');const settings=views.find(v=>v.restoreKey.instanceId===owner&&v.restoreKey.componentId==='settings');const a=await rpc('ui.mount',{id:settings.id}),b=await rpc('ui.mount',{id:settings.id});
 const channelCall=(channel,method,args)=>cdp.evaluate(`window.__secretAdmin.rpc(${JSON.stringify(method)},${JSON.stringify(args)},${JSON.stringify(channel)})`);
 await assert.rejects(()=>channelCall(a.channel,'secret-administration.begin',{operation:'list',offset:0}));
 const admission=await channelCall(a.channel,'secrets.request-selection',{componentId:'backend',slot:'shared.global.ai.fake'});await assert.rejects(()=>channelCall(b.channel,'secret-prompt.status',{reference:admission.reference}));await rpc('ui.unmount',{channel:a.channel});await rpc('ui.unmount',{channel:b.channel});checks.push('forged iframe administration and cross-channel prompt references rejected; requester teardown cancels');
 await select(frame);await cdp.waitText('Target details');await cdp.evaluate(`document.querySelector('.view-dialog-overlay dialog header button[aria-label="Close dialog"]').click()`);await eventually(()=>cdp.evaluate('!document.querySelector(".secret-dialog")'),'requester close retires modal');frame=await open();assert.equal((await operation({operation:'consumers',offset:0})).total,0);checks.push('closing the actual requesting iframe before confirmation closes the modal and cancels binding');
 await select(frame);await cdp.waitText('Create credential');await cdp.click('Create credential');await cdp.setInput('#secret-label','shared-sentinel');await cdp.setInput('#secret-value',first);assert.equal(await cdp.evaluate('getComputedStyle(document.querySelector("#secret-value")).webkitTextSecurity'),'disc');assert.equal((await cdp.body(frame)).includes(first),false);await cdp.click('Save credential');await cdp.waitText('Saved.');assert.equal(await cdp.evaluate('!!document.querySelector("#secret-value")'),false);
 const list=await operation({operation:'list',offset:0});const entry=list.items.find(e=>e.label==='shared-sentinel');assert.ok(entry);const stored=storedCredential(entry.id);assert.ok(stored.value===first,'selected vault contains submitted bytes');assert.equal((await operation({operation:'consumers',offset:0})).total,0,'create does not bind');await selectEntry(entry.id);await cdp.click('Use credential');await eventually(()=>cdp.evaluate('window.__legacyOutcome===\'bound\''),'legacy picker bound');await cdp.click('Check connection',frame);await eventually(()=>authorized>0,'backend receives exact sentinel through existing secret read');checks.push('masked shell entry clears after submit, persists only in selected vault, and explicit Use enables backend live');
 await addProvider(frame,'Second consumer');await select(frame,1);await selectEntry(entry.id);await cdp.click('Use credential');await eventually(async()=>(await operation({operation:'consumers',offset:0})).total===2,'two consumers');
 // A key borrowed through trusted selection is visible, but the inline form cannot administer its source.
 await cdp.evaluate(`[...document.querySelectorAll('.ai-connection-actions button')].find(b=>b.textContent==='Edit').click()`,frame);
 await cdp.waitText('Use an existing key',frame);await cdp.click('Use an existing key',frame);
 await cdp.waitText('shared-sentinel',frame);
 assert.equal(await cdp.evaluate('document.querySelectorAll(".ai-key-row").length',frame),1);
 assert.equal(await cdp.evaluate('[...document.querySelectorAll(".ai-key-row .icon-button")].every(b=>b.disabled)',frame),true);
 await cdp.click('Choose shared key…',frame);await cdp.waitText('Select credential');
 await selectEntry(entry.id);await cdp.click('Use credential');
 await eventually(()=>cdp.evaluate('!document.querySelector(".secret-dialog")'),'shared picker closed');
 await eventually(()=>cdp.evaluate('!![...document.querySelectorAll(".ai-key-popup button")].find(b=>b.textContent==="Add new key"&&!b.disabled)',frame),'scoped key controls ready');
 await cdp.evaluate('document.querySelector(".ai-key-popup dialog header button").click()',frame);
 await cdp.click('Save provider',frame);await cdp.waitText('Saved.',frame);
 checks.push('inline shared-key action opens trusted picker; borrowed metadata is read-only and saving retains the explicit binding');
 const before=authorized;expected=rotated;await operation({operation:'replace',id:entry.id,revision:entry.revision,value:rotated});await cdp.evaluate(`[...document.querySelectorAll('button[aria-label="Check connection"]')].forEach(b=>b.click())`,frame);await eventually(()=>authorized>=before+2,'rotation reaches two consumers');
 const consumers=await operation({operation:'consumers',offset:0});await operation({operation:'disconnect',grant:consumers.items[0]});assert.equal((await operation({operation:'consumers',offset:0})).total,1);const after=authorized;await cdp.evaluate(`[...document.querySelectorAll('button[aria-label="Check connection"]')].forEach(b=>b.click())`,frame);await eventually(()=>authorized>after,'other consumer keeps access');checks.push('shared rotation reaches both consumers; disconnect revokes one while another remains live');
 const snapshot=await rpc('runtime-policy.live-component',{scopeId:'host',instanceId:owner,componentId:'settings'});await rpc('runtime-policy.apply-live-change',{change:{target:snapshot.target,delta:{revokeRuntime:['secret-prompt']}}});await select(frame,0,false);await eventually(()=>cdp.evaluate('window.__legacyOutcome===\'permission-denied\''),'revoked prompt denied');assert.equal((await operation({operation:'consumers',offset:0})).total,1);checks.push('live requester permission revoke rejects a new picker through WASM');
 // Global administration remains privileged; its former Settings toolbar entry is removed.
 await assert.rejects(()=>operation({operation:'create',label:'oversize fixture',value:'x'.repeat(70000)}),/invalid-request/);
 assert.ok(!(await operation({operation:'list',offset:0})).items.some(e=>e.label==='oversize fixture'));
 const multiline='synthetic 多行\r\nsecond line\n';
 const beforeCreates=await cdp.evaluate('window.__secretCreates');await cdp.evaluate('window.__dropCreateAck=true');
 await assert.rejects(()=>cdp.evaluate(`Promise.race([window.__secretAdmin.rpc('secret-administration.begin',${JSON.stringify({operation:'create',label:'multiline fixture',value:multiline})}),new Promise((_,reject)=>setTimeout(()=>reject(Error('lost admission reply')),1000))])`),/lost admission reply/);
 assert.equal(await cdp.evaluate('window.__createAckLost'),true);assert.equal(await cdp.evaluate('window.__secretCreates'),beforeCreates+1,'unknown admission never replays create');
 const auxiliary=(await operation({operation:'list',offset:0})).items.find(e=>e.label==='multiline fixture');assert.ok(auxiliary);
 const raw=storedCredential(auxiliary.id);assert.ok(raw.value===multiline,'native administration preserves UTF-8 and CRLF bytes');
 await operation({operation:'rename',id:auxiliary.id,revision:auxiliary.revision,label:'renamed fixture'});
 const renamed=(await operation({operation:'list',offset:0})).items.find(e=>e.id===auxiliary.id);assert.equal(renamed.label,'renamed fixture');
 await operation({operation:'delete',id:renamed.id,revision:renamed.revision});
 assert.ok(!(await operation({operation:'list',offset:0})).items.some(e=>e.id===auxiliary.id));
 checks.push('privileged administration rejects oversize input, never replays lost create admission, preserves multiline bytes, renames stable ID and deletes');
 assert.ok(!(await cdp.evaluate('JSON.stringify({local:{...localStorage},session:{...sessionStorage}})')).includes(first));assert.ok(!(await cdp.body(frame)).includes(rotated));assert.ok(!hostOutput.includes(first)&&!hostOutput.includes(rotated));
 await stop();launch=await start();await cdp.call('Page.navigate',{url:launch});await cdp.waitShell();await admin();const persisted=await operation({operation:'consumers',offset:0});assert.equal(persisted.total,1);frame=await open();const count=authorized;await cdp.evaluate(`[...document.querySelectorAll('button[aria-label="Check connection"]')].forEach(b=>b.click())`,frame);await eventually(()=>authorized>count,'restart reads rotated credential');checks.push('backend selection, bindings and rotated value survive Host restart; values absent from browser storage, frame and logs');
 console.log('Passed:',checks.length);
}finally{
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));await writeFile(join(root,'host.log'),redact(hostOutput));if(cdp){try{await writeFile(join(root,'body.txt'),redact(await cdp.body()));for(const f of await cdp.panelContexts('.ai-settings'))await writeFile(join(root,'frame.txt'),redact(await cdp.body(f)));}catch{}}
 if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),pause(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}await stop();server.closeAllConnections();await new Promise(r=>server.close(r));console.log('Evidence:',root);
}
