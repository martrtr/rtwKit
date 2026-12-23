// Real Host/browser acceptance for shared and local providers. Synthetic keys only.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, readFile, appendFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {CDP, eventually, pause, redact} from './browser-driver.mjs';

const core=process.env.RINTAWA_BINARY, artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
assert.ok(core&&artifacts,'Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rtwkit-provider-scope-')),home=join(root,'home');
let host,chrome,cdp,logs='';
const checks=[], hits=new Map();
const expected=new Map([['/global/models','synthetic-global-one'],['/baseline/models','synthetic-baseline-key'],['/local/models','synthetic-world-key']]);
const server=createServer((req,res)=>{
  const key=expected.get(req.url);
  res.setHeader('content-type','application/json');
  if(!key || req.headers.authorization!==`Bearer ${key}`){res.writeHead(401);res.end('{}');return;}
  hits.set(req.url,(hits.get(req.url)??0)+1);
  res.end('{"data":[{"id":"fixture-model"}]}');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
function cli(...args){
  const result=spawnSync(core,['--home',home,...args],{encoding:'utf8'});
  assert.equal(result.status,0,redact(result.stderr));
  return result.stdout;
}
function install(slug,permissions){
  const id=/^instance = (.+)$/m.exec(cli('install',join(artifacts,slug+'.rtw')))[1];
  for(const [component,rights] of Object.entries(permissions))for(const right of rights)cli('grant-runtime',id,component,right);
  return id;
}
async function start(){
  let current='';host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
  for(const s of [host.stdout,host.stderr])s.on('data',b=>{current+=b;logs+=b;});
  return eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(current)?.[1];},'Host launch',60000);
}
async function stop(){
  if(!host||host.exitCode!==null)return;
  host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(15000)]);
  if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);
}
async function leavePage(){
  await cdp.call('Page.navigate',{url:'about:blank'});
  await eventually(()=>cdp.evaluate("location.href==='about:blank'"),'closed app before Host shutdown');
}
async function navigate(url){cdp.rootFrame=(await cdp.call('Page.navigate',{url})).frameId;await cdp.waitShell();}
async function settings(scope){
  await cdp.openSettingsSection('Ai Provider',scope);
  return eventually(async()=>(await cdp.panelContexts('.ai-settings'))[0],'AI settings',30000);
}
async function closeSettings(){
  await eventually(()=>cdp.evaluate('![...document.querySelectorAll("dialog:modal h2")].some(h=>h.textContent==="Allow access")'),'no outstanding permission dialog');
  await cdp.click('Close dialog');
  await eventually(()=>cdp.evaluate('![...document.querySelectorAll("dialog:modal h2")].some(h=>h.textContent==="Settings")'),'closed settings');
}
const labels=frame=>cdp.evaluate('[...document.querySelectorAll(".ai-connections article h3")].map(h=>h.textContent).sort()',frame);
async function expectLabels(frame,expectedLabels){
  await eventually(async()=>JSON.stringify(await labels(frame))===JSON.stringify([...expectedLabels].sort()),'visible provider names '+expectedLabels.join(', '));
}
async function add(frame,label,path,local,scopeLabel){
  await cdp.click('Add provider',frame);await cdp.click('OpenAI-compatible',frame);
  if(local){await cdp.waitText(scopeLabel,frame);await cdp.evaluate('document.querySelector(".ai-checkbox input").click()',frame);}
  await cdp.setInput('#ai-label',label,frame);await cdp.setInput('#ai-url',origin+path,frame);
  await cdp.setInput('#ai-model','fixture-model',frame);
  await eventually(()=>cdp.evaluate('!document.querySelector("#ai-api-key").disabled',frame),'key input ready');
  await cdp.setInput('#ai-api-key',expected.get(path+'/models'),frame);
  await cdp.waitText('Models loaded',frame);await cdp.click('Save provider',frame);await cdp.waitText('Saved.',frame);
}
async function cardAction(frame,label,action){
  await eventually(()=>cdp.evaluate(`(()=>{const card=[...document.querySelectorAll(".ai-connection")].find(c=>c.querySelector("h3")?.textContent===${JSON.stringify(label)});const b=card&&[...card.querySelectorAll("button")].find(b=>b.textContent===${JSON.stringify(action)}||b.getAttribute("aria-label")===${JSON.stringify(action)});if(!b||b.disabled)return false;b.click();return true})()`,frame,true),'provider action '+label+' '+action);
}
async function probe(frame,label,path){
  const before=hits.get(path+'/models')??0;await cardAction(frame,label,'Check connection');
  await eventually(()=>(hits.get(path+'/models')??0)>before,'authenticated request '+label);
}
async function selected(frame,label,masked){
  await cardAction(frame,label,'Edit');
  await eventually(()=>cdp.evaluate(`document.querySelector('#ai-api-key')?.placeholder.includes(${JSON.stringify(masked)})`,frame),'selected masked key '+label);
  await cdp.click('Cancel',frame);
}
async function openWorld(title){
  await cdp.click('Home');await cdp.openWorld(title);
  const status=await eventually(()=>cdp.evaluate(`document.querySelector('.world-title strong')?.textContent===${JSON.stringify(title)} && document.querySelector('.world-power:not(:disabled)')?.textContent.trim()`),'selected World lifecycle');
  if(status==='Start World')await cdp.click('Start World');
  await eventually(()=>cdp.evaluate("document.querySelector('.world-power:not(:disabled)')?.textContent.trim()==='Stop World'"),'World active '+title,60000);
  return settings('world');
}
function pass(message){checks.push(message);console.log('PASS',message);}
try{
  const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
  install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','composition-read','world-session-write','runtime-policy-write','asset-read','asset-import','secret-manage'],home:['background-task','world-session-read','asset-read']});
  install('settings-ui',{settings:['background-task'],appearance:['background-task']});
  install('ai-provider',{backend:['background-task','http-request','published-preference-read','published-preference-write','shared-credential-read'],settings:['background-task','credential-manage','secret-prompt']});
  const digest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',join(artifacts,'TextRoleplay.rtw')))[1];
  const createWorld=title=>/^world = (.+)$/m.exec(cli('world-create','--template',digest,'--title',title,'--approve-runtime-permissions'))[1];
  const first=createWorld('Scope A');
  const profile=await readFile(join(home,'worlds',first,'composition.toml'),'utf8');
  const row=profile.split('[[activations]]').find(s=>s.includes('subject = "rintawa.rtwkit.ai-provider"'));
  const worldOwner=/instance-id = "([^"]+)"/.exec(row)[1];
  cli('grant-http-origin',worldOwner,'backend',origin,'--scope','world:'+first);
  await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
  let url=await start();chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+join(root,'chromium'),'about:blank'],{stdio:'ignore'});
  const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'Chromium debugger');
  const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});
  for(const m of ['Runtime.enable','Page.enable','Log.enable','Network.enable'])await cdp.call(m);
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:950,deviceScaleFactor:1,mobile:false});
  await navigate(url);let frame=await openWorld('Scope A');
  await add(frame,'Global provider','/global',false,'For this World only');
  await cdp.waitText('Allow access');
  await cdp.waitText('Remember for this extension build in Home and all current and future Worlds');
  assert.ok((await cdp.body()).includes(origin));
  await cdp.click('Allow selected');
  await closeSettings();
  frame=await settings('general');
  await expectLabels(frame,['Global provider']);await selected(frame,'Global provider','••••••-one');
  await probe(frame,'Global provider','/global');
  await add(frame,'Baseline provider','/baseline',true,'For baseline only');
  await expectLabels(frame,['Global provider','Baseline provider']);await probe(frame,'Baseline provider','/baseline');
  await closeSettings();
  pass('one approval in an already locally authorized World lets Home use its new shared provider');
  await leavePage();await stop();createWorld('Scope B');
  url=await start();await navigate(url);frame=await openWorld('Scope A');
  await expectLabels(frame,['Global provider']);await selected(frame,'Global provider','••••••-one');await probe(frame,'Global provider','/global');
  await add(frame,'World A provider','/local',true,'For this World only');await expectLabels(frame,['Global provider','World A provider']);await probe(frame,'World A provider','/local');
  pass('World A inherits the selected global key and can create an isolated local provider');
  await cardAction(frame,'Global provider','Edit');await eventually(()=>cdp.evaluate('!document.querySelector("#ai-api-key").disabled',frame),'global key editor');
  expected.set('/global/models','synthetic-global-two');
  await cdp.setInput('#ai-api-key','synthetic-global-two',frame);await cdp.click('Save provider',frame);await cdp.waitText('Saved.',frame);await closeSettings();
  frame=await openWorld('Scope B');await expectLabels(frame,['Global provider']);await selected(frame,'Global provider','••••••-two');await probe(frame,'Global provider','/global');await closeSettings();
  frame=await settings('general');await expectLabels(frame,['Global provider','Baseline provider']);await selected(frame,'Global provider','••••••-two');await probe(frame,'Global provider','/global');
  pass('key rotation from World A changes baseline and World B without separate selection; local providers remain isolated');
  await leavePage();await stop();url=await start();await navigate(url);frame=await openWorld('Scope A');await expectLabels(frame,['Global provider','World A provider']);await selected(frame,'Global provider','••••••-two');await probe(frame,'World A provider','/local');await closeSettings();
  frame=await openWorld('Scope B');await expectLabels(frame,['Global provider']);await probe(frame,'Global provider','/global');
  const db=new DatabaseSync(join(home,'credentials/secrets.sqlite3'),{readOnly:true});
  try{assert.equal(db.prepare('SELECT count(*) AS n FROM shared_selections').get().n,3);}finally{db.close();}
  assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);
  pass('both scopes and canonical key selections survive a complete Host restart; exactly three selections persist');
}finally{
  await writeFile(join(root,'checks.json'),JSON.stringify({checks,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));
  await writeFile(join(root,'host.log'),redact(logs));
  if(cdp){try{await writeFile(join(root,'body.txt'),redact(await cdp.body()));for(const frame of await cdp.panelContexts('.ai-settings'))await writeFile(join(root,'frame.txt'),redact(await cdp.body(frame)));}catch{}}
  if(chrome&&chrome.exitCode===null)chrome.kill('SIGTERM');await stop();server.closeAllConnections();await new Promise(r=>server.close(r));console.log('Evidence:',root);
}
