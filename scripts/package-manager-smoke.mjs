// Real Chromium/WASM acceptance for the local administrative package extension.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
import {readInventory} from '../packages/package-manager/src/inventory.ts';
import {createHash} from 'node:crypto';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rtwkit-packages-')),home=join(root,'home'),checks=[],timings=[];
let host,chrome,cdp,hostOutput='',chromeOutput='';
const cli=(...args)=>{const r=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(r.status,0,redact(r.stderr));return r.stdout;};
const install=(slug,permissions)=>{const output=cli('install',join(artifacts,slug+'.rtw'));const instance=/^instance = (.+)$/m.exec(output)[1];for(const [component,grants]of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',instance,component,grant);return instance;};
const worldData=world=>{const path=join(home,'worlds',world,'world.sqlite');const run=spawnSync('python3',['-c','import sqlite3,sys; db=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True); print("\\n".join(db.iterdump()))',path],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);return run.stdout;};
const panel=selector=>eventually(async()=>(await cdp.panelContexts(selector))[0],selector,30000);
async function upload(file,context){await cdp.call('DOM.enable',{},context.sessionId);const result=await cdp.call('Runtime.evaluate',{expression:'document.querySelector("input[type=file]")',contextId:context.id},context.sessionId);const {node}=await cdp.call('DOM.describeNode',{objectId:result.result.objectId},context.sessionId);await cdp.call('DOM.setFileInputFiles',{backendNodeId:node.backendNodeId,files:[file]},context.sessionId);await cdp.call('Runtime.releaseObject',{objectId:result.result.objectId},context.sessionId);}
const probePath=join(root,'panel-probe.rtw');const probeBuild=spawnSync('node',['scripts/build-panel-probe.mjs',probePath],{encoding:'utf8'});assert.equal(probeBuild.status,0,probeBuild.stderr);
try{
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 install('web-ui',{shell:['background-task','world-session-read','world-session-write','runtime-policy-write'],home:['background-task','world-session-read'],settings:['background-task']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 const managerPermissions={backend:['background-task','composition-read','composition-write','runtime-policy-read','world-session-read','world-session-write','asset-import'],ui:['background-task','asset-read'],hub:['background-task'],settings:['background-task'],storage:['background-task']};
 const manager=install('package-manager',{backend:['background-task'],ui:['background-task'],hub:['background-task'],settings:['background-task'],storage:['background-task']});
 // Keep all fixture builds during catalog and version-selection checks.
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(manager)+'\ncomponent-id = "backend"\nkey = "auto-cleanup"\nvalue = "false"\n');
 const world=/^world = (.+)$/m.exec(cli('world-create'))[1];
 let originalWorld;
 // Two valid local versions with the same extension identity, produced from an
 // ordinary package. The publishing catalog is deliberately not involved.
 const version=join(root,'panel-probe-v2.rtw');const py=spawnSync('python3',['-c',`import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as dst:
 for name in src.namelist():
  data=src.read(name)
  if name=='manifest.toml': data=data.replace(b'version = "0.1.0"',b'version = "0.2.0"')
  dst.writestr(name,data)
 dst.writestr('README.md', '# Probe README\\n\\n| A | B |\\n| --- | --- |\\n| 1 | 2 |\\n\\n![Probe image](logo.png)')
 dst.writestr('logo.png',open(sys.argv[3],'rb').read())
 dst.writestr('package-presentation.json','{"icon":{"path":"logo.png"},"readme":{"path":"README.md"}}')
`,probePath,version,join(process.cwd(),'web/ui/src/brand-logo.png')],{encoding:'utf8'});assert.equal(py.status,0,py.stderr);
 const sameVersion=join(root,'panel-probe-same-version.rtw');const repacked=spawnSync('python3',['-c',`import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as dst:
 for name in src.namelist(): dst.writestr(name,src.read(name))
 dst.writestr('local-note.txt',b'Distinct local bytes with the same declared version')
`,probePath,sameVersion],{encoding:'utf8'});assert.equal(repacked.status,0,repacked.stderr);
 // Populate more than one inventory page without touching a real home.
 const many=spawnSync('python3',['-c',`import sys,zipfile,pathlib
with zipfile.ZipFile(sys.argv[1]) as source:
 for i in range(40):
  with zipfile.ZipFile(pathlib.Path(sys.argv[2])/f'catalog-{i}.rtw','w',zipfile.ZIP_DEFLATED) as dest:
   for name in source.namelist():
    data=source.read(name)
    if name=='manifest.toml': data=data.replace(b'rintawa.test.panel-probe',b'rintawa.test.catalog-probe').replace(b'Panel Probe',b'Catalog Probe')
    dest.writestr(name,data)
   dest.writestr('build.txt',str(i))
`,probePath,root],{encoding:'utf8'});assert.equal(many.status,0,many.stderr);
 for(let i=0;i<40;i++)cli('package-install',join(root,`catalog-${i}.rtw`));
 const originalDigest='sha256:'+createHash('sha256').update(await readFile(probePath)).digest('hex');
 host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});for(const stream of[host.stdout,host.stderr])stream.on('data',b=>hostOutput+=b);
 const launch=await eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostOutput)?.[1];},'Host launch',30000);
 chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(root,'chromium')}`,'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeOutput+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'Chrome debugger');const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of['Runtime.enable','Page.enable','Network.enable','Log.enable'])await cdp.call(method);await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 await cdp.manageSection('Packages');let packages=await panel('.packages');
 await cdp.click('Allow access',packages);
 await cdp.waitText('Allow selected');
 const requestedAccess=await cdp.evaluate(`Object.fromEntries(
   [...document.querySelectorAll('dialog:modal .permission-summary')].map(list=>[
     list.previousElementSibling?.textContent,[...list.children].map(row=>row.textContent)
   ])
 )`);
 assert.ok(requestedAccess.ui?.includes('Read world assets'));
 assert.ok(requestedAccess.backend?.includes('composition-write'));
 // Exercise current-scope consent for two different components in one dialog.
 await cdp.evaluate("document.querySelector('dialog:modal .permission-choice input').click()");
 await cdp.click('Allow selected');
 await eventually(()=>cdp.evaluate('!!document.querySelector("input[type=file]:enabled")',packages),'manager ready after current-scope approval');
 checks.push('one current-scope decision admits backend and UI access from the package manager');
 assert.equal(await cdp.evaluate('!!document.querySelector(".packages")'),false);
 checks.push('Packages opens as an isolated Manage section');assert.equal(await cdp.evaluate('!!document.querySelector(".view-dialog-overlay")'),false);
 await cdp.setInput('input[aria-label="Search packages"]','Web UI',packages);
 const openFirst=context=>cdp.evaluate('document.querySelector(".library-rows [data-package-key]").click()',context,true);
 const closeDetails=context=>cdp.evaluate('document.querySelector("dialog:modal:has(.package-details) header button")?.click()',context,true);
 const openPackage=(subject,context)=>eventually(()=>cdp.evaluate(`(()=>{
   const row=document.querySelector(${JSON.stringify(`.library-rows [data-package-key="package:${subject}"]`)});
   if(!row)return false;
   if(row.getAttribute('aria-current')==='true'&&document.querySelector('dialog:modal .package-details'))return true;
   row.click();
   return false;
 })()`,context,true),`details for ${subject}`);
 const togglePackage=context=>eventually(()=>cdp.evaluate(`(()=>{
   const enabled=document.querySelector('dialog:modal .package-details .manage-switch:enabled');
   if(!enabled)return false;
   enabled.click();
   return true;
 })()`,context,true),'package enable switch');
 await openFirst(packages);
 await eventually(()=>cdp.evaluate('document.querySelector(".package-details .orbit-row small")?.textContent.includes("Important")',packages),'important host shell role');
 for(const [action,dialog] of [['Disable','Disable important extension'],['Delete','Delete important extension']]){
  if(action==='Disable')await cdp.evaluate('document.querySelector(".package-details .manage-switch").click()',packages,true);
  else await cdp.click('Remove from scope',packages);
 await cdp.waitText(dialog,packages);
  await cdp.click('Cancel',packages);await eventually(()=>cdp.evaluate('document.querySelectorAll("dialog:modal").length===1',packages),'warning dismissed');
 }
 checks.push('important Host shell warns on both destructive actions and cancellation is inert');

 await closeDetails(packages);
 assert.equal(await cdp.evaluate('!!document.querySelector(".package-details,[role=separator]")',packages),false);
 await cdp.evaluate('document.querySelector(".packages>.manage-scope").click()',packages,true);
 await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal .scope-panel")',packages),'scope chooser');
 await cdp.evaluate('document.querySelector(".scope-panel [data-scope=host]").click()',packages,true);
 checks.push('package list opens details and target chooser on demand');
 await cdp.setInput('input[aria-label="Search packages"]','Packages',packages);
 await openFirst(packages);
 await cdp.evaluate('document.querySelector(".package-details details").open=true',packages,true);
 await eventually(()=>cdp.evaluate('!!document.querySelector(".package-readme h1")',packages),'README from packaged metadata');
 await closeDetails(packages);
 await cdp.setInput('input[aria-label="Search packages"]','Catalog Probe',packages);
 await openFirst(packages);
 await eventually(()=>cdp.evaluate(`document.querySelectorAll('select[aria-label="Package version"] option').length===40`,packages),'all forty builds without manual pagination');
 assert.equal(await cdp.evaluate('[...document.querySelectorAll("button")].some(b=>["Refresh","Load more packages"].includes(b.textContent.trim()))',packages),false);
 await closeDetails(packages);
 checks.push('metadata README is rendered, all forty cached builds are offered without manual pagination or refresh');

 // Retain a second channel to test service caller/transfer ownership directly.
 await cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let root,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=reject;ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){root=v.channel;resolve();}else{const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}}};});const rpc=(channel,method,args={})=>new Promise((resolve,reject)=>{const id=String(++n),timer=setTimeout(()=>reject(Error('rpc timeout')),8000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel,method,args}));});const views=await rpc(root,'ui.list');const manager=views.find(v=>v.title==='Packages'&&v.worldId===null),other=views.find(v=>v.title==='Appearance'&&v.worldId===null);const bound=await rpc(root,'ui.mount',{id:manager.id}),foreign=await rpc(root,'ui.mount',{id:other.id});const query=async(channel,call,retries=3)=>{const handle=await rpc(channel,'transport.begin-query',{point:'rintawa/packages/v1',payload:btoa(JSON.stringify(call))});for(let i=0;i<300;i++){const rows=await rpc(channel,'transport.poll-query',{handle});if(rows!==null){if(!rows.length&&retries&&['inventory','selections','runtime-grants','settings','presentation'].includes(call.method))return query(channel,call,retries-1);if(rows.length!==1)throw Error('expected one '+call.method+' reply, got '+rows.length);return JSON.parse(atob(rows[0]));}await new Promise(r=>setTimeout(r,20));}throw Error('query timeout');};window.__packagesTest={rpc:(method,args)=>rpc(root,method,args),call:call=>query(bound.channel,call),foreign:call=>query(foreign.channel,call)};})()`);
 const call=async body=>{const start=performance.now();const result=await cdp.evaluate(`window.__packagesTest.call(${JSON.stringify(body)})`);timings.push({method:body.method,milliseconds:performance.now()-start});return result;};
 const rpc=(method,args={})=>cdp.evaluate(`window.__packagesTest.rpc(${JSON.stringify(method)},${JSON.stringify(args)})`);
 const inventoryPage=async()=>(await call({method:'inventory'})).value;
 const inventoryAll=()=>readInventory(async after=>{
  for(let attempt=0;;attempt++){
   try{return (await call({method:'inventory',...(after?{after}:{})})).value;}
   catch(error){
    if(attempt>=4 || !String(error).includes('unavailable'))throw error;
    await pause(100);
   }
  }
 });
 const foreign=await cdp.evaluate('window.__packagesTest.foreign({method:"runtime-grants",scopeId:"host"})');assert.equal(foreign.error.code,'access-denied');
 checks.push('an unrelated Settings component cannot invoke the manager administrative API');
 const imported=async file=>{await upload(file,packages);await eventually(async()=>(await cdp.body(packages)).includes('Imported '+basename(file)),`import ${basename(file)}`,90000);await eventually(()=>cdp.evaluate('!document.querySelector("input[type=file]").disabled',packages),'import terminal');};
 await imported(probePath);assert.equal((await call({method:'selections',scopeId:'host'})).value.some(r=>r.subject==='rintawa.test.panel-probe'),false);
 await imported(version);await imported(sameVersion);
 let inventory=await inventoryPage();const versions=inventory.items.filter(r=>r.subject==='rintawa.test.panel-probe');assert.equal(versions.length,3);assert.deepEqual(versions.map(r=>r.version).sort(),['0.1.0','0.1.0','0.2.0']);assert.notEqual(versions[0].digest,versions[1].digest);
 const v1=versions.find(v=>v.digest===originalDigest),same=versions.find(v=>v.version==='0.1.0'&&v.digest!==originalDigest),v2=versions.find(v=>v.version==='0.2.0');
 checks.push('bounded UI uploads keep two versions and distinct same-version bytes without selecting or executing any');
 await cdp.setInput('input[aria-label="Search packages"]','Panel Probe',packages);
 assert.equal(await cdp.evaluate('document.querySelectorAll(".library-rows [data-package-key]").length',packages),1);
 await cdp.evaluate("document.querySelector('.library-rows [data-package-key]').click()",packages,true);
 await eventually(()=>cdp.evaluate(`document.querySelectorAll('select[aria-label="Package version"] option').length===3`,packages),'all cached builds offered');
 await cdp.evaluate(`(()=>{const select=document.querySelector('select[aria-label="Package version"]');select.value=${JSON.stringify(v2.digest)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`,packages,true);
 await cdp.evaluate('document.querySelector(".package-details details").open=true',packages,true);
 await eventually(()=>cdp.evaluate('!!document.querySelector(".package-readme table")&&document.querySelector(".package-readme img")?.naturalWidth>0&&document.querySelector(".details-icon img")?.naturalWidth>0',packages),'shared Markdown and archive images');
 for(const selector of ['.package-readme img','.details-icon img']){
  await cdp.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`,packages,true);
  await eventually(()=>cdp.evaluate('!!document.querySelector(".image-viewer-popup:modal img")'),'shared viewer opens package image');
  await cdp.evaluate('document.querySelector(".image-viewer-popup").dispatchEvent(new Event("cancel",{cancelable:true}))',undefined,true);
  await eventually(()=>cdp.evaluate('!document.querySelector(".image-viewer-popup")'),'viewer closes');
 }
 const presentation=(await call({method:'presentation',digest:v2.digest})).value;
 const catalog=await rpc('world-sessions.list-worlds');const currentWorld=catalog.find(w=>w.worldId===world);
 await rpc('world-sessions.set-metadata',{worldId:world,title:currentWorld.title,description:currentWorld.description??null,cover:presentation.reference});
 await closeDetails(packages);await cdp.evaluate('document.querySelector(".packages>.manage-scope").click()',packages,true);
 await eventually(()=>cdp.evaluate(`document.querySelector('[data-scope="world:${world}"] img')?.naturalWidth>0`,packages),'World cover in scope list',30000);
 await cdp.evaluate('document.querySelector(".scope-panel [data-scope=host]").click()',packages,true);
 originalWorld=worldData(world);
 checks.push('README tables, archive images and package icon preview, live world cover');
 await writeFile(join(root,'launcher-library.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
 await cdp.setInput('input[aria-label="Search packages"]','',packages);
 await cdp.evaluate("(()=>{const row=document.querySelector('.library-rows [data-package-key]');row.focus();row.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));})()",packages,true);
 await eventually(()=>cdp.evaluate('document.querySelectorAll(".library-rows [data-package-key]")[1]===document.activeElement',packages),'keyboard selection');
 checks.push('search groups cached builds into one package; version picker keeps every digest; keyboard moves the selected row');
 const idle=(context=packages)=>eventually(()=>cdp.evaluate('!document.querySelector("input[type=file]").disabled',context),'manager idle');
 const scope=async id=>{await idle();await closeDetails(packages);await cdp.evaluate('document.querySelector(".packages>.manage-scope").click()',packages,true);await cdp.evaluate(`(()=>{const button=[...document.querySelectorAll('.scope-panel [data-scope]')].find(e=>e.dataset.scope===${JSON.stringify(id)});button.click();})()`,packages,true);await idle();};
 const choose=async (artifact,context=packages)=>{
  await idle(context);await closeDetails(context);
  await eventually(()=>cdp.evaluate(`(()=>{const row=[...document.querySelectorAll('.library-rows [data-package-key]')].find(r=>r.dataset.archiveDigests.split(' ').includes(${JSON.stringify(artifact.digest)}));if(!row)return false;row.click();return true;})()`,context,true),'build in library',30000);
  await eventually(()=>cdp.evaluate(`document.querySelector('.library-rows [aria-current="true"]')?.dataset.archiveDigests.split(' ').includes(${JSON.stringify(artifact.digest)})`,context),'package selected');
  await cdp.evaluate(`(()=>{const version=document.querySelector('select[aria-label="Package version"]');if(version){version.value=${JSON.stringify(artifact.digest)};version.dispatchEvent(new Event('change',{bubbles:true}));}})()`,context,true);
  await eventually(()=>cdp.evaluate(`document.querySelector('select[aria-label="Package version"]')?.value===${JSON.stringify(artifact.digest)}||!document.querySelector('select[aria-label="Package version"]')`,context),'version selected');
  const label=await cdp.evaluate(`document.querySelector('.package-details .primary')?.textContent`,context);
  await cdp.click(label,context);
  await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal .update-consent")'),'trusted review');
  assert.equal(await cdp.evaluate('document.querySelector(".update-consent .permission-artifact code:last-child").title'),artifact.digest);
  await cdp.evaluate('document.querySelector(".update-consent > label input")?.click()',undefined,true);
  await eventually(()=>cdp.evaluate('(()=>{const b=document.querySelector(".update-consent + footer .primary:not(:disabled)");if(!b)return false;b.click();return true;})()',undefined,true),'confirm selected build');
  await eventually(()=>cdp.evaluate('!document.querySelector(".update-consent")'),'review closed');
  await idle(context);
 };
 await scope('world:'+world);await choose(v1);let selected=(await call({method:'selections',scopeId:'world:'+world})).value;assert.equal(selected.length,1);const instance=selected[0].instanceId;assert.equal(selected[0].digest,v1.digest);
 await choose(same);selected=(await call({method:'selections',scopeId:'world:'+world})).value;assert.equal(selected[0].digest,same.digest);assert.equal(selected[0].instanceId,instance);
 await choose(v2);selected=(await call({method:'selections',scopeId:'world:'+world})).value;assert.equal(selected[0].digest,v2.digest);assert.equal(selected[0].instanceId,instance);
 assert.equal((await call({method:'selections',scopeId:'host'})).value.some(r=>r.subject==='rintawa.test.panel-probe'),false);
 await closeDetails(packages);
 await cdp.evaluate("document.querySelector('.library-rows [data-package-key]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",packages,true);
 await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal .package-details")',packages),'keyboard opens details');
 checks.push('a stopped World switches exact versions while preserving its instance identity and leaving Home unchanged');
 await writeFile(join(root,'launcher-installed.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
 await cdp.evaluate('document.querySelector(".package-details .manage-switch").click()',packages,true);await idle();await eventually(async()=>!(await call({method:'selections',scopeId:'world:'+world})).value[0].enabled,'disabled persisted');
 await cdp.evaluate('document.querySelector(".package-details .manage-switch").click()',packages,true);await idle();await eventually(async()=>(await call({method:'selections',scopeId:'world:'+world})).value[0].enabled,'enabled persisted');
 await cdp.click('Remove from scope',packages);await idle();await eventually(async()=>(await call({method:'selections',scopeId:'world:'+world})).value.length===0,'removed persisted');
 inventory=await inventoryPage();assert.equal(inventory.items.filter(r=>r.subject==='rintawa.test.panel-probe').length,3);assert.equal(worldData(world),originalWorld);
 checks.push('disable/enable/remove persist independently; scope uninstall preserves all archives and the World database');
 await scope('host');await choose(v1);
 const probeVisible=async()=>((await rpc('ui.list')).some(view=>view.title==='Panel Probe'&&view.worldId===null));
 const hostInstance=(await call({method:'selections',scopeId:'host'})).value.find(row=>row.subject==='rintawa.test.panel-probe').instanceId;
 assert.ok((await call({method:'runtime-grants',scopeId:'host'})).value.some(row=>row.instanceId===hostInstance&&row.granted.includes('background-task')));
 await eventually(probeVisible,'approved Host package starts without a restart');
 const beforeUpgrade=(await rpc('ui.list')).find(view=>view.title==='Panel Probe'&&view.worldId===null).activation;
 await choose(v2);await eventually(async()=>{
  const row=(await call({method:'selections',scopeId:'host'})).value.find(item=>item.subject==='rintawa.test.panel-probe');
  const live=(await rpc('ui.list')).find(view=>view.title==='Panel Probe'&&view.worldId===null);
  return row?.digest===v2.digest&&row.instanceId===hostInstance&&live?.restoreKey.instanceId===hostInstance&&live.activation!==beforeUpgrade;
 },'Host package switches exact builds live');
 await openPackage(v2.subject,packages);
 await togglePackage(packages);await idle();await eventually(async()=>!(await probeVisible()),'Host package stops without a restart');
 await togglePackage(packages);await idle();await eventually(probeVisible,'Host package restarts without a restart');
 await cdp.click('Remove from scope',packages);await idle();await eventually(async()=>!(await probeVisible()),'Host package unloads without a restart');
 checks.push('independent Host package installs, switches exact build with stable instance, stops, restarts and unloads live');
 if(process.env.RTWKIT_LIFECYCLE_ONLY!=='1'){
 assert.equal(await cdp.evaluate('!!document.querySelector("[data-scope=default-world]")',packages),false);
 assert.equal((await call({method:'selections',scopeId:'default-world'})).error.code,'invalid-scope');
 checks.push('template-driven Worlds have no default-world target in Package Manager');
 // Native lifecycle transitions are deliberate Root operations, not inherited by
 // the manager's isolated child channel.
 await rpc('world-sessions.set-active',{worldId:world,active:true});await eventually(async()=>(await rpc('world-sessions.list-worlds')).find(w=>w.worldId===world).active,'World started');
 const denied=await call({method:'runtime-grants',scopeId:'world:'+world});assert.ok(denied.error.code.includes('Stop the World'));
 await rpc('world-sessions.set-active',{worldId:world,active:false});await eventually(async()=>!(await rpc('world-sessions.list-worlds')).find(w=>w.worldId===world).active,'World stopped');
 checks.push('backend rejects changing a running World and never implicitly stops or starts it');
 await imported(join(artifacts,'TextRoleplay.rtw'));
 const templateDigest='sha256:'+createHash('sha256').update(await readFile(join(artifacts,'TextRoleplay.rtw'))).digest('hex');
 await cdp.setInput('input[aria-label="Search packages"]','Text Roleplay',packages);
 await eventually(()=>cdp.evaluate(`!!document.querySelector('.library-line [data-template="${templateDigest}"]')`,packages),'template in unified library');
 await cdp.click('Worlds');
 const homePanel=await panel('.home-content');
 assert.equal(await cdp.evaluate('!!document.querySelector("[data-template]")',homePanel),false);
 await cdp.manageSection('Packages');packages=await panel('.packages');
 await cdp.waitText('Packages',packages);
 await eventually(()=>cdp.evaluate('!!document.querySelector(".library-line [data-template]:enabled")',packages),'template in package library');
 await cdp.evaluate('document.querySelector(".library-line [data-template]:enabled").click()',packages,true);
 await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal .world-create")'),'Create World chooser',30000);await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal .template-approval input")'),'template permissions rendered',30000);
 assert.equal(await cdp.evaluate('document.querySelector(".world-create").dataset.template'),templateDigest);
 assert.equal(await cdp.evaluate('document.querySelector(".template-approval input").checked'),false);
 await cdp.click('Cancel');assert.equal((await rpc('world-sessions.list-worlds')).length,1);
 await cdp.manageSection('Packages');packages=await panel('.packages');
 await cdp.waitText('Packages',packages);
 checks.push('a template opens the Root chooser with its exact identity; no World or permissions are created without user submit');
 const templateButton=`document.querySelector('[data-template="${templateDigest}"]')`;
 await eventually(()=>cdp.evaluate(`!!${templateButton}?.closest('.library-line').querySelector('[data-package-key]')`,packages),'removable template');
 await cdp.evaluate(`${templateButton}.closest('.library-line').querySelector('[data-package-key]').click()`,packages,true);
 await cdp.click('Remove from library',packages);
 await cdp.evaluate('document.querySelector("dialog:modal footer .danger").click()',packages,true);
 await eventually(()=>cdp.evaluate(`!${templateButton}`,packages),'template removed');
 assert.equal((await inventoryAll()).some(item=>item.digest===templateDigest),false);
 checks.push('confirmed template removal updates the picker and archive store');
 // A damaged unselected file is a per-row catalog error and does not take away
 // the independent upload capability. Existing strict execution remains intact.
 await writeFile(join(home,'artifacts','sha256','unexpected-file'),'bad');
 await writeFile(join(home,'artifacts','sha256','f'.repeat(64)+'.rtw'),'broken archive');
 await eventually(()=>cdp.evaluate('document.querySelectorAll(".row-error").length===2',packages),'automatic catalog reconciliation',60000);
 const damaged=await inventoryAll();assert.equal(damaged.filter(row=>row.error).length,2);assert.ok(damaged.some(row=>row.subject==='rintawa.test.panel-probe'));
 checks.push('malformed filename and unreadable archive remain error rows; valid entries and import remain available');
 await writeFile(join(root,'invalid.rtw'),'not a package');await upload(join(root,'invalid.rtw'),packages);await cdp.waitText('Import was not confirmed.',packages);assert.equal((await inventoryAll()).filter(r=>r.subject==='rintawa.test.panel-probe').length,3);
 for(const width of [1280,400]){await cdp.call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});assert.equal(await cdp.evaluate('document.documentElement.scrollWidth<=innerWidth',packages),true);await writeFile(join(root,`packages-${width}.png`),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));}
 checks.push('invalid archive is rejected without selecting anything; desktop/mobile layout stays within its view');
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await cdp.click('Worlds');await eventually(async()=>(await cdp.panelContexts('.packages')).length===0,'Host app unmounted');await cdp.manageSection('Packages');const reopened=await panel('.packages');await cdp.waitText('Packages',reopened);
 checks.push('Home app navigation releases the isolated view and reopens it without changing package configuration');
 await cdp.click('Worlds');await cdp.openWorld(currentWorld.title);
 await cdp.click('Workspace controls');await cdp.click('Packages');
 const worldPackages=await panel('.packages');
 await eventually(()=>cdp.evaluate(`document.querySelector('[data-scope="world:${world}"]')?.getAttribute("aria-current")==="page"&&!document.querySelector("input[type=file]").disabled`,worldPackages),'host manager in World workspace');
 checks.push('World workspace menu opens the exact Host Packages tool with current World selected');
 // Install the same manager as a World-local copy, and start its own backend.
 const managerDigest='sha256:'+createHash('sha256').update(await readFile(join(artifacts,'package-manager.rtw'))).digest('hex');
 await choose({digest:managerDigest},worldPackages);
 assert.ok((await call({method:'selections',scopeId:'world:'+world})).value.some(row=>row.digest===managerDigest));
 await cdp.click('Close dialog');
 await rpc('world-sessions.set-active',{worldId:world,active:true});
 await eventually(async()=>(await rpc('ui.list')).some(view=>view.worldId===world&&view.title==='Packages'),'World-local manager active',30000);
 await cdp.openPanel('Packages');const localPackages=await panel('.packages');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".package-browser")&&!document.querySelector(".packages>.manage-scope:enabled,[role=separator]")&&document.querySelector(".library-rows")?.textContent.includes("Packages")',localPackages),'World-local list',30000);
 checks.push('World-local Package Manager shows only its installed packages list');
 await rpc('world-sessions.set-active',{worldId:world,active:false});
 await eventually(async()=>!(await rpc('ui.list')).some(view=>view.worldId===world),'World-local manager stopped',30000);
 await cdp.manageSection('System');
 const managerSettings=await panel('#auto-cleanup');
 await eventually(()=>cdp.evaluate('!document.querySelector("#auto-cleanup")?.checked&&!document.querySelector("#auto-cleanup")?.disabled',managerSettings),'saved cleanup preference');
 await cdp.evaluate('document.querySelector("#auto-cleanup").click()',managerSettings,true);
 await eventually(()=>cdp.evaluate('document.querySelector("#auto-cleanup").checked&&!document.querySelector("#auto-cleanup").disabled',managerSettings),'persisted cleanup preference');
 assert.equal((await call({method:'settings'})).value.autoCleanup,true);
 checks.push('General Settings contributes a persisted Package Manager cleanup preference');

 }
 assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);
 if(process.env.RTWKIT_LIFECYCLE_ONLY!=='1')await cdp.manageSection('Packages');
 const selfPackages=process.env.RTWKIT_LIFECYCLE_ONLY==='1'?packages:await panel('.packages');
 await eventually(()=>cdp.evaluate('!!document.querySelector("input[type=file]:enabled")',selfPackages),'manager ready for self-disable');
 await cdp.setInput('input[aria-label="Search packages"]','Packages',selfPackages);
 await openPackage(manager,selfPackages);
 await togglePackage(selfPackages);await cdp.waitText('Disable important extension',selfPackages);
 await cdp.click('Disable anyway',selfPackages);
 const managerVisible=async()=>((await rpc('ui.list')).some(view=>view.title==='Packages'&&view.worldId===null));
 await eventually(async()=>!(await managerVisible()),'Package Manager self-disable unloads its view',30000);
 await eventually(async()=>!(await cdp.panelContexts('.packages')).length,'disabled Packages panel unmounts');
 cli('enable','rintawa.rtwkit.package-manager');
 await eventually(managerVisible,'CLI restores Package Manager live',30000);
 checks.push('Package Manager self-disable removes its live view; CLI enable restores it without Host restart');

 await cdp.click('Worlds');
 await eventually(()=>cdp.evaluate(`document.querySelector('.home-apps [aria-current="page"]')?.textContent==='Worlds'`),'left Manage');
 await cdp.manageSection('Packages');
 const freshManager=async()=>{
  for(const context of await cdp.panelContexts('.packages')){
   if(context.id===selfPackages.id&&context.sessionId===selfPackages.sessionId)continue;
   try{if(await cdp.evaluate('!!document.querySelector("input[type=file]:enabled")',context))return context;}catch{}
  }
  return null;
 };
 const restored=await eventually(freshManager,'restored manager panel',20000);
 await eventually(()=>cdp.evaluate('document.querySelectorAll(".library-rows [data-package-key]").length>0',restored),'restored manager has loaded its library');
 await cdp.setInput('input[aria-label="Search packages"]','Packages',restored);
 await openPackage(manager,restored);
 await cdp.click('Remove from scope',restored);await cdp.waitText('Delete important extension',restored);
 await cdp.click('Delete anyway',restored);
 await eventually(async()=>!(await managerVisible()),'Package Manager deletion unloads its view',30000);
 assert.equal(cli('list').includes('rintawa.rtwkit.package-manager'),false);
 install('package-manager',managerPermissions);
 await eventually(managerVisible,'CLI reinstalls Package Manager live',30000);
 checks.push('deleting Package Manager unloads it; CLI install and grants restore it live');

 assert.ok((await rpc('ui.list')).some(view=>view.title==='Rintawa'&&view.worldId===null));
 assert.equal((await fetch(launch)).ok,true);
 await cdp.evaluate('window.__oldShell=true');
 cli('disable','rintawa.rtwkit.web-ui');
 await eventually(async()=>{
  const response=await fetch(launch,{redirect:'manual'}).catch(()=>null);
  return response?.status===403;
 },'disabled Web UI shell unavailable',30000);
 assert.equal(host.exitCode,null);
 checks.push('disabling Web UI removes its active Host shell');
 cli('enable','rintawa.rtwkit.web-ui');
 await eventually(()=>cdp.evaluate('!window.__oldShell').catch(()=>false),'new shell document',30000);
 await cdp.waitShell();
 checks.push('the open tab loads the replacement Web UI without a Host restart');
 console.log(JSON.stringify({root,checks},null,2));
}finally{
 if(cdp){try{await writeFile(join(root,'body.txt'),redact(await cdp.body()));const frames=await cdp.panelContexts('.packages');for(let i=0;i<frames.length;i++)await writeFile(join(root,'packages-body-'+i+'.txt'),redact(await cdp.body(frames[i])));await writeFile(join(root,'last-page.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));}catch{}}
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,timings,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));await writeFile(join(root,'host.log'),redact(hostOutput));await writeFile(join(root,'chromium.log'),redact(chromeOutput));
 if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),pause(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}
 if(host&&host.exitCode===null){host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(10000)]);if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);}
 console.log('Evidence:',root);
}
