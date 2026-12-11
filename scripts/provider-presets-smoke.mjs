// Native Host + Chromium acceptance for shared generation preset CRUD and sanitized import.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,appendFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'rtwkit-presets-')),home=join(root,'home');
let host,chrome,cdp,hostOutput='',chromeOutput='';const checks=[];
const cli=(...args)=>{const r=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(r.status,0,redact(r.stderr));return r.stdout;};
const install=(slug,permissions)=>{const value=cli('install',join(artifacts,slug+'.rtw'));const id=/^instance = (.+)$/m.exec(value)[1];for(const [component,grants]of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',id,component,grant);return id;};
const start=async()=>{let output='';host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});for(const stream of[host.stdout,host.stderr])stream.on('data',b=>{output+=b;hostOutput+=b;});return eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];},'Host launch',30000);};
const stop=async()=>{if(host&&host.exitCode===null){host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(10000)]);if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);}};
const open=async()=>{await cdp.openSettingsSection('Ai Provider');return eventually(async()=>(await cdp.panelContexts('.ai-settings'))[0],'provider settings');};
const show=async frame=>{
 await eventually(()=>cdp.evaluate('document.querySelector(".ai-preset-trigger")?.getAttribute("aria-disabled")==="false"',frame),'preset picker ready');
 if(!await cdp.evaluate('!!document.querySelector(".ai-preset-select")',frame))await cdp.evaluate('document.querySelector(".ai-preset-trigger").click()',frame,true);
};
const select=async(name,frame)=>{await show(frame);await cdp.click(name,frame);};
const presetAction=async(name,action,frame)=>{await show(frame);
 await cdp.evaluate(`[...document.querySelectorAll('.ai-preset-more summary')].find(el=>el.getAttribute('aria-label')===${JSON.stringify('Actions for '+name)}).click()`,frame,true);
 await cdp.click(action+' '+name,frame);};
const waitNames=async(values,frame)=>{
 await show(frame);
 await eventually(()=>cdp.evaluate(`JSON.stringify([...document.querySelectorAll('.ai-preset-row[data-id]:not([data-id=""]):not([data-builtin=true]) .ai-preset-select strong')].map(s=>s.textContent))===${JSON.stringify(JSON.stringify(values))}`,frame),'preset library');
};
const activeName=frame=>cdp.evaluate('document.querySelector(".ai-preset-trigger span").textContent',frame);
try {
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 install('web-ui',{shell:['background-task','world-session-read','composition-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 install('ai-provider',{backend:['background-task','published-preference-read','published-preference-write','shared-credential-read'],settings:['background-task','secret-prompt','credential-manage','asset-import','asset-read']});
 let launch=await start();chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(root,'chromium')}`,'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeOutput+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'debugger');const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of['Runtime.enable','Page.enable','Log.enable','Network.enable'])await cdp.call(method);await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 let frame=await open();
 await waitNames([],frame);
 assert.equal(await activeName(frame),'From provider');
 assert.deepEqual(await cdp.evaluate(`[...document.querySelectorAll('.ai-preset-row[data-builtin=true] .ai-preset-select strong')].map(o=>o.textContent)`,frame),['Default','Creative','Precise','Deterministic','Long Form','Mirostat']);
 await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".ai-preset-select img")].every(img=>img.naturalWidth===48 && img.naturalHeight===48)',frame),'48px preset artwork');
 await cdp.setInput('input[aria-label="Search presets"]','creat',frame);
 assert.deepEqual(await cdp.evaluate('[...document.querySelectorAll(".ai-preset-select strong")].map(s=>s.textContent)',frame),['Creative']);
 assert.match(await cdp.evaluate('document.querySelector(".ai-preset-select small").textContent',frame),/storytelling/);
 assert.equal(await cdp.evaluate('document.querySelector(".ai-preset-more").open',frame),false);
 await cdp.evaluate('document.querySelector(".ai-preset-more summary").focus()',frame,true);
 const key=async(key,windowsVirtualKeyCode)=>{
   for(const type of ['keyDown','keyUp'])await cdp.call('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode,...(key==='Enter'&&type==='keyDown'?{text:'\r'}:{})});
 };
 assert.equal(await cdp.evaluate('document.activeElement.matches(".ai-preset-more summary")',frame),true);
 await key('Enter',13);
 await eventually(()=>cdp.evaluate('document.querySelector(".ai-preset-more").open',frame),'keyboard opens preset actions');
 assert.deepEqual(await cdp.evaluate('[...document.querySelectorAll(".ai-preset-more[open] button")].map(b=>b.textContent)',frame),['Edit','Export','Delete']);
 await key('Escape',27);
 assert.equal(await cdp.evaluate('document.activeElement.matches(".ai-preset-more summary") && !document.querySelector(".ai-preset-more").open',frame),true);
 await presetAction('Creative','Edit',frame);
 await cdp.waitText('Edit generation preset',frame);
 assert.equal(await cdp.evaluate(`[...document.querySelectorAll('dialog:modal label')].find(l=>l.textContent==='Temperature').querySelector('input').value`,frame),'1.3');
 await cdp.click('Cancel',frame);
 await eventually(()=>cdp.evaluate('document.activeElement.matches(".ai-preset-trigger")',frame),'focus returns to picker after editing');
 await presetAction('Precise','Edit',frame);await cdp.waitText('Edit generation preset',frame);
 await cdp.setInput('.ai-preset-form input[type=text],.ai-preset-form input:not([type])','Focused',frame);
 await cdp.click('Save preset',frame);await show(frame);
 await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".ai-preset-select")].some(b=>b.getAttribute("aria-label")==="Focused" && b.querySelector("small").textContent.includes("output tokens"))',frame),'customized preset description');
 await presetAction('Focused','Delete',frame);
 await cdp.click('Delete preset',frame);await waitNames([],frame);
 assert.equal(await activeName(frame),'From provider');
 assert.equal(await cdp.evaluate('document.querySelectorAll(".ai-preset-row[data-builtin=true]").length',frame),5);
 await cdp.click('New preset',frame);
 await cdp.setInput('.ai-preset-form input[type=text],.ai-preset-form input:not([type])','Manual',frame);
 await cdp.click('Save preset',frame);await waitNames(['Manual'],frame);
 const fixture={preset_name:'Imported',openai_max_context:2147483647,openai_max_tokens:1000000,
   temperature:0.87,top_p:0.999,stream_openai:false,
   prompts:[{identifier:'main',role:'system',name:'Main',content:'Write a story.'},{identifier:'chatHistory',marker:true}],
   prompt_order:[{character_id:100000,order:[{identifier:'main',enabled:true},{identifier:'chatHistory',enabled:true}]}],
   _native_tavern:{providerSettings:{test:{apiKey:'synthetic-not-a-real-key',apiUrl:'https://private.example'}}}};
 await cdp.evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File([${JSON.stringify(JSON.stringify(fixture))}],'preset.json',{type:'application/json'}));const input=document.querySelector('.ai-presets input[type=file]');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`,frame,true);
 await cdp.waitText('Imported Chat Completion preset',frame);
 assert.equal(await cdp.evaluate('document.querySelectorAll(".ai-preset-form input[type=number]")[0].value',frame),'2147483647');
 await cdp.click('Move chatHistory up',frame);
 assert.equal(await cdp.evaluate('document.querySelector(".ai-preset-order-row label").innerText',frame),'chatHistory');
 await cdp.click('Save preset',frame);await waitNames(['Manual','Imported'],frame);
 await select('Imported',frame);await eventually(async()=>await activeName(frame)==='Imported','active imported preset');

 checks.push('created preset and imported sanitized Chat Completion JSON at maximum token limit, reordered prompts and activated it');
 await cdp.click('Close dialog');await eventually(async()=>!(await cdp.panelContexts('.ai-settings')).length,'settings unmounted');
 frame=await open();await waitNames(['Manual','Imported'],frame);assert.equal(await activeName(frame),'Imported');
 await presetAction('Imported','Edit',frame);await cdp.waitText('Edit generation preset',frame);
 assert.equal(await cdp.evaluate('document.querySelector(".ai-preset-order-row label").innerText',frame),'chatHistory');
 await cdp.click('Cancel',frame);
 await cdp.call('Page.navigate',{url:'about:blank'});await stop();
 launch=await start();cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();frame=await open();await waitNames(['Manual','Imported'],frame);assert.equal(await activeName(frame),'Imported');
 checks.push('active preset and edited ordering survived Settings remount and Host restart');
 await presetAction('Imported','Edit',frame);await cdp.waitText('Edit generation preset',frame);
 await cdp.setInput('.ai-preset-grid .ai-preset-field:nth-child(2) input[type=number]','2147483647',frame);
 await cdp.waitText('Leave at least one token for input',frame);
 assert.equal(await cdp.evaluate('[...document.querySelectorAll("dialog:modal button")].find(b=>b.textContent==="Save preset").disabled',frame),true);
 await cdp.setInput('.ai-preset-grid .ai-preset-field:nth-child(2) input[type=number]','2147483646',frame);
 await cdp.click('Save preset',frame);
 await eventually(()=>cdp.evaluate('!document.querySelector("dialog:modal")',frame),'saved near-maximum output limit');
 checks.push('editing rejects output equal to context and saves the largest valid output with one input token reserved');
 await presetAction('Imported','Export',frame);await cdp.waitText('Export generation preset',frame);
 const exported=await cdp.evaluate('document.querySelector("dialog:modal textarea").value',frame);
 assert.doesNotMatch(exported,/synthetic-not-a-real-key|private.example|_native_tavern/);
 assert.equal(JSON.parse(exported).openai_max_context,2147483647);assert.equal(JSON.parse(exported).openai_max_tokens,2147483646);
 assert.equal(JSON.parse(exported).prompt_order[0].order[0].identifier,'chatHistory');
 // Explicitly exercise the trusted root's fallback browser download.
 await cdp.evaluate('window.showSaveFilePicker=undefined');
 await cdp.call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:root});
 const accept=event=>{const message=JSON.parse(event.data);if(message.method==='Page.javascriptDialogOpening')void cdp.call('Page.handleJavaScriptDialog',{accept:true},message.sessionId);};
 cdp.socket.addEventListener('message',accept);
 try {
  await cdp.click('Download JSON',frame);
  const downloaded=await eventually(async()=>{try{return await readFile(join(root,'Imported.json'),'utf8');}catch{return null;}},'preset JSON file download');
  assert.equal(downloaded,exported);
 } finally {cdp.socket.removeEventListener('message',accept);}
 await cdp.click('Close',frame);
 await presetAction('Imported','Delete',frame);await cdp.click('Delete preset',frame);await waitNames(['Manual'],frame);assert.equal(await activeName(frame),'From provider');
 checks.push('export preserved prompt ordering and excluded provider metadata, deleting active preset restored defaults');
 assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);
 console.log(JSON.stringify({root,checks},null,2));
} catch(error) {
 if(cdp){const frames=await cdp.panelContexts('.ai-settings').catch(()=>[]);if(frames[0])await writeFile(join(root,'last-panel.txt'),await cdp.body(frames[0]).catch(()=>''));}
 throw error;
} finally {
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));
 await writeFile(join(root,'host.log'),redact(hostOutput));await writeFile(join(root,'chromium.log'),redact(chromeOutput));
 cdp?.socket.close();chrome?.kill('SIGTERM');await stop();console.log('evidence:',root);
}
