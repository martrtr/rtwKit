// Real browser/WASM acceptance: two distinct UI components of one RTW and stock Settings.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';

const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
assert.ok(core&&artifacts,'Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rtwk-component-icons-')),home=join(root,'home');
const checks=[];let host,chrome,cdp,hostLog='',chromeLog='';
const cli=(...args)=>{const result=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(result.status,0,redact(result.stderr));return result.stdout;};
const install=(slug,permissions)=>{const id=/^instance = (.+)$/m.exec(cli('install',resolve(artifacts,slug+'.rtw')))[1];for(const [component,grants]of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',id,component,grant);return id;};
async function start(){
 let output='';host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
 for(const stream of [host.stdout,host.stderr])stream.on('data',bytes=>{output+=bytes;hostLog+=bytes;});
 return eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];},'Host ready',60000);
}
async function stopHost(){if(host&&host.exitCode===null){host.kill('SIGINT');await Promise.race([new Promise(resolve=>host.once('exit',resolve)),pause(10000)]);if(host.exitCode===null)host.kill('SIGKILL');assert.equal(host.exitCode,0);}}
const probe=join(root,'probe.rtw'),template=join(root,'component-icons.rtw');
const built=spawnSync('node',['scripts/build-panel-probe.mjs',probe],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
// Use the existing fixture JS with two component descriptors, not two packages.
// The general stock template is copied only into this disposable fixture.
const fixture=spawnSync('python3',['-c',`import sys,io,zipfile,json,hashlib,pathlib
probe,stock,output,default,override=sys.argv[1:]
with zipfile.ZipFile(probe) as src:
 files={n:src.read(n) for n in src.namelist()}
files['manifest.toml']+=b'\\n[[components]]\\nid = "graph"\\nkind = "ui"\\ntarget = "rintawa.runtime.web-bundle@2"\\nentry = "graph-bundle.toml"\\n[components.permissions]\\nruntime = ["background-task"]\\n'
files['graph-bundle.toml']=b'entry = "web/index.html"\\ntitle = "Relationship Graph"\\nicon = {path = "icons/graph.png", rendering = "pixelated"}\\n'
files['package-presentation.json']=b'{"icon":{"path":"logo.png","rendering":"pixelated"}}'
files['logo.png']=pathlib.Path(default).read_bytes()
files['icons/graph.png']=pathlib.Path(override).read_bytes()
buffer=io.BytesIO()
with zipfile.ZipFile(buffer,'w',zipfile.ZIP_DEFLATED) as dst:
 for n,data in files.items():dst.writestr(n,data)
package=buffer.getvalue();digest='sha256:'+hashlib.sha256(package).hexdigest()
with zipfile.ZipFile(stock) as src:
 files={n:src.read(n) for n in src.namelist()}
doc=json.loads(files['template.json']);doc['name']='Component Icons Fixture'
path='extensions/component-icons.rtw';files[path]=package
doc['artifacts'].append({'digest':digest,'path':path})
doc['components'].append({'artifact':digest,'enabled':True,'packageId':'rintawa.test.panel-probe','slot':'icon-probe','version':'0.1.0'})
for component in ('probe','graph'):doc['composition']['requestedGrants'].append({'slot':'icon-probe','componentId':component,'permission':'background-task'})
files['template.json']=json.dumps(doc,separators=(',',':')).encode()
with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as dst:
 for n,data in files.items():dst.writestr(n,data)
`,probe,resolve(artifacts,'TextRoleplay.rtw'),template,resolve('packages/chat/logo.png'),resolve('packages/narrator/logo.png')],{encoding:'utf8'});
assert.equal(fixture.status,0,fixture.stderr);
const expected=Object.fromEntries(await Promise.all([['Panel Probe','chat'],['Relationship Graph','narrator']].map(async([title,slug])=>[title,'data:image/png;base64,'+(await readFile(resolve('packages',slug,'logo.png'))).toString('base64')])));
const workspace=async expression=>{
 const frame=(await cdp.panelContexts('.world-stage'))[0];
 return frame&&cdp.evaluate(expression,frame);
};
const icons=()=>workspace(`Object.entries(${JSON.stringify(expected)}).every(([title,src])=>{
 const button=[...document.querySelectorAll('.world-sections button')].find(node=>node.title===title);
 const image=button?.querySelector('img');
 return !button?.textContent.trim()&&image?.complete&&image.naturalWidth>0&&image.getAttribute('src')===src;
})`);
try{
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','composition-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 install('ai-provider',{backend:['background-task','published-preference-read','published-preference-write'],settings:['background-task']});
 cli('package-install',template);
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 const launch=await start();
 chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--remote-debugging-port=0','--user-data-dir='+join(root,'chromium'),'about:blank'],{stdio:['ignore','ignore','pipe']});
 chrome.stderr.on('data',bytes=>chromeLog+=bytes);
 const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'Chromium ready');
 cdp=await CDP.connect((await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});
 for(const method of ['Runtime.enable','Page.enable','Network.enable','Log.enable'])await cdp.call(method);
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:530,deviceScaleFactor:1,mobile:false});
 const overview=await cdp.manageSection('Overview');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".overview .orbit-presets button")',overview),'contributed palette presets');
 assert.equal(await cdp.evaluate('!!document.querySelector(".rtw-view-slot")'),false);
 const alignment=await cdp.evaluate(`(async()=>{
   const list=document.querySelector('.overview'), sidebar=document.querySelector('.settings-navigation');
   const row=list.querySelector('.orbit-row'), palette=list.querySelector('.orbit-presets');
   const top=element=>element.getBoundingClientRect().top;
   await document.fonts.ready;
   await Promise.all(document.querySelector('.settings-layout').getAnimations().map(animation=>animation.finished));
   const start=[top(row),top(palette),top(sidebar)],samples=[];
   for(const y of [18,46,80]){
     list.scrollTop=y;
     await new Promise(requestAnimationFrame);
     samples.push([list.scrollTop,top(row)+list.scrollTop-start[0],top(palette)+list.scrollTop-start[1],top(sidebar)-start[2]]);
   }
   return samples;
 })()`,overview);
 console.log('Overview scroll, row drift, palette drift, sidebar drift',alignment);
 assert.ok(alignment.every(([offset,...drift])=>offset>0&&drift.every(n=>Math.abs(n)<1)),'Overview rows and previews stay aligned throughout scrolling');
 checks.push('native Overview scrolls all contributions in one document with stationary navigation');
 await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await cdp.click('Home');
 await cdp.click('New World');await cdp.chooseTemplate();await cdp.setInput('#world-name','Icon fixture');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".template-approval input")'),'permission review');
 await cdp.evaluate('document.querySelector(".template-approval input").click()');await cdp.click('Create world');await cdp.waitText('Stop World');
 await eventually(icons,'two distinct icons from one package in world navigation',30000);
 assert.equal(await workspace('!!document.querySelector(".world-sections button[title=Settings],.world-sections button[title=Scenes],.dock-area")'),false);
 for(const title of Object.keys(expected)){
   await cdp.openPanel(title);
   await eventually(()=>workspace(`document.querySelector('.world-stage').dataset.viewTitle===${JSON.stringify(title)}`),'single active stage');
 }
 checks.push('package fallback and component override render as distinct icon-only World actions');
 await cdp.openPanel('Chat');
 await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat stage');
 await cdp.openPanel('Characters');
 await cdp.openPanel('Narrator');
 const narrator=await eventually(async()=>(await cdp.panelContexts('.narrator-app'))[0],'Narrator drawer');
 const drawerOwner=await cdp.call('DOM.getFrameOwner',{frameId:narrator.auxData.frameId});
 async function aligned(side){
   const x=await workspace(`document.querySelector('.stage-drawer[open].${side}[aria-label="Narrator"] .world-slot')?.getBoundingClientRect().x`);
   if(typeof x!=='number')return false;
   const box=await cdp.call('DOM.getBoxModel',{backendNodeId:drawerOwner.backendNodeId});
   return Math.abs(box.model.content[0]-x)<1;
 }
 await eventually(()=>aligned('left'),'second drawer starts on the left');
 await cdp.openPanel('Characters');
 await eventually(()=>aligned('right'),'same document moves to the right with its drawer');
 await cdp.openPanel('Narrator');
 checks.push('Closing the first drawer moves its neighbour and preserves the mounted document');
 await cdp.openSettings();
 const worlds=await eventually(async()=>(await cdp.panelContexts('.managed-world'))[0],'Manage opened on the selected world');
 assert.equal(await cdp.evaluate('document.querySelector(".managed-world b").textContent',worlds),'Icon fixture');
 assert.equal(await cdp.evaluate('!!document.querySelector(".world-host,dialog:modal")'),false);
 await cdp.click('World details',worlds);
 await cdp.click('Extension settings');
 const settings=await eventually(async()=>{
   for(const frame of await cdp.panelContexts('.settings-layout')){
     if(await cdp.evaluate('document.body.innerText.includes(\'Execution\')',frame))return frame;
   }
 },'world Settings renderer');
 checks.push('Manage targets this World, with a separate settings surface only on explicit request');
 const owner=await cdp.call('DOM.getFrameOwner',{frameId:settings.auxData.frameId});
 const model=(await cdp.call('DOM.getBoxModel',{backendNodeId:owner.backendNodeId})).model;
 const point=await cdp.evaluate(`(()=>{const r=[...document.querySelectorAll('.settings-navigation button')].find(e=>e.textContent.trim()==='Execution').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,settings);
 const x=model.content[0]+point.x,y=model.content[1]+point.y;
 await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
 await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
 await eventually(async()=>(await cdp.panelContexts('.execution-settings')).length===1,'Execution section mounted');
 await eventually(()=>cdp.evaluate(`[...document.querySelectorAll('.rtw-view-slot')].some(slot=>{const r=slot.getBoundingClientRect();return r.width>40&&r.height>40&&document.elementFromPoint(r.x+20,r.y+20)===slot.querySelector('iframe')})`),'nested Settings content is above its parent and clickable');
 await cdp.click('AI models',settings);
 const ai=await eventually(async()=>(await cdp.panelContexts('.ai-settings'))[0],'AI Provider settings');
 await cdp.waitText('AI models',ai);
 const dimensions=await cdp.evaluate(`(()=>{const main=document.querySelector('.ai-settings'),content=document.querySelector('.ai-settings-content');return {viewport:innerWidth,height:innerHeight,panel:main.getBoundingClientRect().toJSON(),content:content.getBoundingClientRect().width}})()`,ai);
 assert.ok(dimensions.viewport>650,'desktop Settings viewport');
 assert.equal(Math.round(dimensions.panel.right),dimensions.viewport,'scroll container reaches entire right edge');
 assert.equal(dimensions.panel.height,dimensions.height,'scroll container fills entire height');
 assert.ok(dimensions.content<=850,'form retains bounded width');
 // Force overflow in this disposable fixture without adding real connections.
 await cdp.evaluate("document.querySelector('.ai-settings-content').style.minHeight='200vh'",ai);
 const aiOwner=await cdp.call('DOM.getFrameOwner',{frameId:ai.auxData.frameId});
 const aiBox=(await cdp.call('DOM.getBoxModel',{backendNodeId:aiOwner.backendNodeId})).model.content;
 const pointer={x:aiBox[0]+dimensions.viewport-20,y:aiBox[1]+dimensions.height/2};
 await eventually(()=>cdp.evaluate(`document.elementFromPoint(${pointer.x},${pointer.y})?.matches('.rtw-view-slot iframe')`),'right edge belongs to the nested editor');
 await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',...pointer});
 await cdp.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))',ai);
 await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',...pointer,deltaX:0,deltaY:300});
 await eventually(()=>cdp.evaluate("document.querySelector('.ai-settings').scrollTop>0",ai),'native wheel at far right scrolls AI settings');
 await cdp.evaluate("document.querySelector('.ai-settings-content').style.minHeight=''",ai);
 checks.push('AI settings scroll container fills its viewport while form stays bounded; native wheel works at far right');
 await eventually(()=>cdp.evaluate("!!document.querySelector('.manage-scope[data-local=true]:enabled')",ai),'World model settings');
 await cdp.evaluate("document.querySelector('.manage-scope').click()",ai,true);
 await eventually(()=>cdp.evaluate('!document.querySelector(".view-dialog-overlay")'),'scope control returns to Manage');
 await cdp.click('Open world',worlds);
 await cdp.waitText('Stop World');
 await cdp.click('Stop World');await cdp.waitText('Start World');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".world-empty")&&!document.querySelector(".world-host iframe")'),'stopped world releases live views');
 // Close the old page before stopping the Host. A new ephemeral port is
 // assigned on restart, so a live reconnect would target a retired server.
 await cdp.call('Page.navigate',{url:'about:blank'});
 await eventually(()=>cdp.evaluate("location.href==='about:blank'"),'old page closed');
 await stopHost();const restarted=await start();cdp.rootFrame=(await cdp.call('Page.navigate',{url:restarted})).frameId;await cdp.waitShell();
 await cdp.waitText('Start World');
 assert.equal(await cdp.evaluate('document.querySelector(".world-host .world-empty h2").textContent'),'Icon fixture');
 await cdp.click('Start World');await cdp.waitText('Stop World');
 await eventually(icons,'reactivation resolves distinct icons',30000);
 checks.push('stop releases navigation and opening the world after a cold restart restores live contributions');
 assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);
 console.log(JSON.stringify({root,checks},null,2));
}finally{
 if(cdp){try{await writeFile(join(root,'last-page.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));await writeFile(join(root,'body.txt'),redact(await cdp.body()));}catch{}cdp.socket.close();}
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));await writeFile(join(root,'host.log'),redact(hostLog));await writeFile(join(root,'chromium.log'),redact(chromeLog));
 if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(resolve=>chrome.once('exit',resolve)),pause(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}
 await stopHost();console.log('Evidence:',root);
}
