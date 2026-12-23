// Real Chromium/WASM acceptance for the local administrative package extension.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
import {createHash} from 'node:crypto';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rtwkit-packages-')),home=join(root,'home'),checks=[],timings=[];
let host,chrome,cdp,hostOutput='',chromeOutput='';
const cli=(...args)=>{const r=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(r.status,0,redact(r.stderr));return r.stdout;};
const install=(slug,permissions)=>{const output=cli('install',join(artifacts,slug+'.rtw'));const instance=/^instance = (.+)$/m.exec(output)[1];for(const [component,grants]of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',instance,component,grant);return instance;};
const panel=selector=>eventually(async()=>(await cdp.panelContexts(selector))[0],selector,30000);
async function upload(file,context){await cdp.call('DOM.enable',{},context.sessionId);const result=await cdp.call('Runtime.evaluate',{expression:'document.querySelector("input[type=file]")',contextId:context.id},context.sessionId);const {node}=await cdp.call('DOM.describeNode',{objectId:result.result.objectId},context.sessionId);await cdp.call('DOM.setFileInputFiles',{backendNodeId:node.backendNodeId,files:[file]},context.sessionId);await cdp.call('Runtime.releaseObject',{objectId:result.result.objectId},context.sessionId);}
const probePath=join(root,'panel-probe.rtw');const probeBuild=spawnSync('node',['scripts/build-panel-probe.mjs',probePath],{encoding:'utf8'});assert.equal(probeBuild.status,0,probeBuild.stderr);
try{
 // Historical build of the same version, deliberately beyond the first page.
 const oldPath=join(root,'old-build.rtw'),latestPath=join(root,'latest-build.rtw');
 const historical=spawnSync('python3',['-c',`import sys,zipfile,json,pathlib
source,old,latest,icon,root=sys.argv[1:]
for output,name,with_icon in [(old,'Panel Probe Old',False),(latest,'Panel Probe Latest',True)]:
 with zipfile.ZipFile(source) as src,zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as dst:
  for item in src.namelist():
   data=src.read(item)
   if item=='manifest.toml':data=data.replace(b'name = "Panel Probe"',('name = "'+name+'"').encode()).replace(b'version = "0.1.0"',b'version = "0.5.0"')
   dst.writestr(item,data)
  if with_icon:
   dst.writestr('logo.png',pathlib.Path(icon).read_bytes())
   dst.writestr('package-presentation.json',json.dumps({'icon':{'path':'logo.png','rendering':'pixelated'}}))
for i in range(16):
 with zipfile.ZipFile(pathlib.Path(root)/('filler-%02d.rtw'%i),'w',zipfile.ZIP_DEFLATED) as dst:
  dst.writestr('rtw.toml','format = 1\\ncontent = "test.document@1"\\nentry = "content.txt"\\n')
  dst.writestr('content.txt',str(i))
`,probePath,oldPath,latestPath,join(process.cwd(),'packages','character','logo.png'),root],{encoding:'utf8'});
 assert.equal(historical.status,0,historical.stderr);
 const oldDigest='sha256:'+createHash('sha256').update(await readFile(oldPath)).digest('hex');
 const latestDigest='sha256:'+createHash('sha256').update(await readFile(latestPath)).digest('hex');
 cli('package-install',oldPath);
 for(let i=0;i<16;i++)cli('package-install',join(root,`filler-${String(i).padStart(2,'0')}.rtw`));
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','world-session-write','runtime-policy-write'],home:['background-task','world-session-read']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 const manager=install('package-manager',{backend:['background-task','composition-read','composition-write','runtime-policy-read','world-session-read','world-session-write','asset-import'],ui:['background-task','asset-read'],hub:['background-task'],settings:['background-task'],storage:['background-task']});
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});for(const stream of[host.stdout,host.stderr])stream.on('data',b=>hostOutput+=b);
 const launch=await eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostOutput)?.[1];},'Host launch',30000);
 chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${join(root,'chromium')}`,'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeOutput+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'Chrome debugger');const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of['Runtime.enable','Page.enable','Network.enable','Log.enable'])await cdp.call(method);await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 await cdp.manageSection('Packages');const packages=await panel('.packages');await cdp.waitText('Packages',packages);
 await eventually(()=>cdp.evaluate('!document.querySelector("input[type=file]").disabled',packages),'manager ready');
 assert.equal(await cdp.evaluate('!!document.querySelector(".packages")'),false);
 checks.push('Packages opens as an isolated Manage section');assert.equal(await cdp.evaluate('!!document.querySelector(".view-dialog-overlay")'),false);

 await cdp.evaluate(`(()=>{const row=[...document.querySelectorAll('.library-rows [data-package-key]')].find(r=>r.querySelector('b')?.textContent==='Web UI');if(!row)throw Error('shell row missing');row.click();})()`,packages,true);
 const inspectIcon = () => cdp.evaluate(`(()=>{const img=document.querySelector('.details-icon img');return img&&img.complete&&img.naturalWidth?{url:img.src,rendering:img.style.imageRendering,width:img.naturalWidth}:null})()`,packages);
 try { await eventually(inspectIcon,'local package icon'); } catch (failure) { console.log(JSON.stringify(cdp.errors)); throw failure; }
 checks.push('local RTW icon renders through backend Asset Store import and delegated UI read');
 // Import two exact versions of one package. Each carries its own local image.
 const variants=[];
 for(const [version,mode,file] of [['0.2.0','auto','chat'],['0.3.0','pixelated','web-ui'],['0.4.0','bad','chat']]){
  const output=join(root,`icon-${version}.rtw`);
  const generated=spawnSync('python3',['-c',`import sys,zipfile,json
source,output,version,mode,icon=sys.argv[1:]
with zipfile.ZipFile(source) as src,zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as dst:
 for name in src.namelist():
  if name in ('logo.png','package-presentation.json'):continue
  data=src.read(name)
  if name=='manifest.toml':data=data.replace(b'version = "0.1.0"',('version = "'+version+'"').encode())
  dst.writestr(name,data)
 dst.writestr('logo.png',open(icon,'rb').read() if mode!='bad' else b'not an image')
 dst.writestr('package-presentation.json',json.dumps({'icon':{'path':'logo.png','rendering':'auto' if mode=='bad' else mode}}))
`,probePath,output,version,mode,join(process.cwd(),'packages',file,'logo.png')],{encoding:'utf8'});
  assert.equal(generated.status,0,generated.stderr);await upload(output,packages);await eventually(()=>cdp.evaluate('!document.querySelector(".packages-status .working")',packages),'upload idle');variants.push(version);
 }
 await upload(latestPath,packages);await eventually(()=>cdp.evaluate('!document.querySelector(".packages-status .working")',packages),'latest import idle');
 await cdp.evaluate('document.querySelector("dialog:modal:has(.package-details) header button")?.click()',packages,true);await cdp.setInput('input[aria-label="Search packages"]','Panel Probe',packages);
 await eventually(()=>cdp.evaluate('document.querySelectorAll(".library-rows [data-package-key]").length===1',packages),'version group');
 await cdp.evaluate("document.querySelector('.library-rows [data-package-key]').click()",packages,true);
 const rowState=()=>cdp.evaluate(`(()=>{const row=document.querySelector('.library-rows [data-package-key]');return {name:row.querySelector('b').textContent,digests:row.dataset.archiveDigests.split(' '),selected:document.querySelector('select[aria-label="Package version"]').value}})()`,packages);
 let state=await rowState();
 assert.equal(state.name,'Panel Probe Latest');assert.equal(state.selected,latestDigest);assert.ok(state.digests.includes(oldDigest),'old build is loaded automatically');
 assert.equal((await eventually(inspectIcon,'latest same-version icon')).width,48);
 assert.equal(state.name,'Panel Probe Latest');assert.equal(state.selected,latestDigest);
 await cdp.evaluate(`(()=>{const s=document.querySelector('select[aria-label="Package version"]');s.value=${JSON.stringify(oldDigest)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`,packages,true);
 assert.equal(await cdp.evaluate('document.querySelector("dialog:has(.package-details) h2").textContent',packages),'Panel Probe Old');
 await pause(300);assert.equal(await inspectIcon(),null);
 checks.push('latest same-version name and logo are preserved while all historical builds load automatically');
 async function select(version){await cdp.evaluate(`(()=>{const s=document.querySelector('select[aria-label="Package version"]');s.value=[...s.options].find(o=>o.textContent.startsWith(${JSON.stringify(version)})).value;s.dispatchEvent(new Event('change',{bubbles:true}));})()`,packages,true);}
 await select('0.2.0');const first=await eventually(inspectIcon,'auto icon');assert.equal(first.rendering,'auto');
 await select('0.3.0');const second=await eventually(async()=>{const i=await inspectIcon();return i&&i.rendering==='pixelated'&&i.url!==first.url?i:null;},'selected exact version icon');
 assert.equal(second.rendering,'pixelated');
 await select('0.4.0');await pause(500);assert.equal(await inspectIcon(),null);
 assert.ok(await cdp.evaluate('!!document.querySelector(".package-details .primary")',packages));
 await cdp.evaluate("document.querySelector('.package-details .primary').click()",packages,true);
 await cdp.waitText('Install extension',packages);
 await cdp.evaluate("[...document.querySelectorAll('dialog:modal')].at(-1).querySelector('.primary').click()",packages,true);
 await eventually(()=>cdp.evaluate("[...document.querySelectorAll('.package-details button')].some(b=>b.textContent==='Remove from scope')",packages),'install despite broken icon');
 await cdp.click('Remove from scope',packages);
 await eventually(()=>cdp.evaluate('!document.querySelector(".packages-status .working")',packages),'remove despite broken icon');
 await cdp.evaluate('document.querySelector("dialog:modal:has(.package-details) header button")?.click()',packages,true);
 await cdp.setInput('input[aria-label="Search packages"]','Panel Probe',packages);
 await cdp.evaluate("document.querySelector('.library-rows [data-package-key]').click()",packages,true);
 checks.push('exact versions use separate image refs and auto/pixelated styles; invalid image falls back while installation stays available');
 await select('0.2.0');await eventually(inspectIcon,'icon before close');
 await cdp.evaluate('document.querySelector("dialog:modal:has(.package-details) header button").click()',packages,true);
 await cdp.click('Worlds');await eventually(async()=>(await cdp.panelContexts('.packages')).length===0,'panel disposed');
 host.kill('SIGINT');await new Promise(resolve=>host.once('exit',resolve));
 assert.equal(host.exitCode,0);let restarted='';
 host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
 for(const stream of [host.stdout,host.stderr])stream.on('data',b=>{restarted+=b;hostOutput+=b;});
 const newLaunch=await eventually(()=>/Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(restarted)?.[1],'Host restart',30000);
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:newLaunch})).frameId;await cdp.waitShell();
 await cdp.manageSection('Packages');const reopened=await panel('.packages');await eventually(()=>cdp.evaluate('!!document.querySelector(".package-icon img")',reopened),'icon after reopening');
 checks.push('Host restart and panel disposal recreate icons from local archives without registry access');
 assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);
 console.log(JSON.stringify({root,checks},null,2));
}finally{
 if(cdp){try{await writeFile(join(root,'body.txt'),redact(await cdp.body()));const frames=await cdp.panelContexts('.packages');for(let i=0;i<frames.length;i++)await writeFile(join(root,'packages-body-'+i+'.txt'),redact(await cdp.body(frames[i])));await writeFile(join(root,'last-page.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));}catch{}}
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,timings,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));await writeFile(join(root,'host.log'),redact(hostOutput));await writeFile(join(root,'chromium.log'),redact(chromeOutput));
 if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),pause(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}
 if(host&&host.exitCode===null){host.kill('SIGINT');await Promise.race([new Promise(r=>host.once('exit',r)),pause(10000)]);if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);}
 console.log('Evidence:',root);
}
