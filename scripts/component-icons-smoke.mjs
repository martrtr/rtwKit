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
const expected=Object.fromEntries(await Promise.all([['Panel Probe','chat'],['Relationship Graph','narrator'],['Settings','settings-ui']].map(async([title,slug])=>[title,'data:image/png;base64,'+(await readFile(resolve('packages',slug,'logo.png'))).toString('base64')])));
const icons=async(menu=false)=>{
 const found=await cdp.evaluate(`(()=>{const titles=${JSON.stringify(Object.keys(expected))},items=[...document.querySelectorAll(${JSON.stringify(menu?'.workspace-launcher-menu:popover-open .workspace-launcher-item':'.dock-area .workspace-tab')})];return Object.fromEntries(titles.map(title=>{const item=items.find(e=>e.title===${menu?' "Open "+title':'title'}),image=item?.querySelector('img');return [title,image?.complete&&image.naturalWidth>0?image.getAttribute('src'):null]}))})()`);
 return Object.keys(expected).every(title=>found[title]===expected[title]);
};
try{
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 install('web-ui',{shell:['background-task','world-session-read','composition-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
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
 await cdp.click('New World');await cdp.setInput('#world-name','Icon fixture');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".template-approval input")'),'permission review');
 await cdp.evaluate('document.querySelector(".template-approval input").click()');await cdp.click('Create world');await cdp.waitText('Stop World');
 await cdp.panelTabPoint('Narrator');await cdp.openLauncher();await eventually(()=>icons(true),'distinct default, override and Settings icons in launcher',30000);
 checks.push('same package provides two distinct titled launchable components with independent icons; Settings is launchable');
 for(const title of Object.keys(expected))await cdp.openPanel(title);
 await eventually(()=>icons(),'exact icons on tabs');
 await eventually(async()=>(await cdp.panelContexts('.settings-layout')).length===1,'Settings renderer as ordinary panel');
 const settings=(await cdp.panelContexts('.settings-layout'))[0];
 await cdp.waitText('Execution',settings);
 const owner=await cdp.call('DOM.getFrameOwner',{frameId:settings.auxData.frameId});
 const model=(await cdp.call('DOM.getBoxModel',{backendNodeId:owner.backendNodeId})).model;
 const point=await cdp.evaluate(`(()=>{const r=[...document.querySelectorAll('.settings-navigation button')].find(e=>e.textContent.trim()==='Execution').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,settings);
 const x=model.content[0]+point.x,y=model.content[1]+point.y;
 await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
 await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
 await eventually(async()=>(await cdp.panelContexts('.execution-settings')).length===1,'Execution section mounted');
 await eventually(()=>cdp.evaluate(`[...document.querySelectorAll('.rtw-view-slot')].some(slot=>{const r=slot.getBoundingClientRect();return r.width>40&&r.height>40&&document.elementFromPoint(r.x+20,r.y+20)===slot.querySelector('iframe')})`),'nested Settings content is above its parent and clickable');
 await cdp.click('Ai Provider',settings);
 const ai=await eventually(async()=>(await cdp.panelContexts('.ai-settings'))[0],'AI Provider settings');
 await cdp.waitText('Shared connections',ai);
 const dimensions=await cdp.evaluate(`(()=>{const main=document.querySelector('.ai-settings'),content=document.querySelector('.ai-settings-content');return {viewport:innerWidth,height:innerHeight,panel:main.getBoundingClientRect().toJSON(),content:content.getBoundingClientRect().width}})()`,ai);
 assert.ok(dimensions.viewport>850,'wide Settings viewport');
 assert.equal(dimensions.panel.right,dimensions.viewport,'scroll container reaches entire right edge');
 assert.equal(dimensions.panel.height,dimensions.height,'scroll container fills entire height');
 assert.ok(dimensions.content<=850,'form retains bounded width');
 // Force overflow in this disposable fixture without adding real connections.
 await cdp.evaluate("document.querySelector('.ai-settings-content').style.minHeight='200vh'",ai);
 const aiOwner=await cdp.call('DOM.getFrameOwner',{frameId:ai.auxData.frameId});
 const aiBox=(await cdp.call('DOM.getBoxModel',{backendNodeId:aiOwner.backendNodeId})).model.content;
 await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',x:aiBox[0]+dimensions.viewport-20,y:aiBox[1]+dimensions.height/2,deltaX:0,deltaY:300});
 await eventually(()=>cdp.evaluate("document.querySelector('.ai-settings').scrollTop>0",ai),'native wheel at far right scrolls AI settings');
 await cdp.evaluate("document.querySelector('.ai-settings-content').style.minHeight=''",ai);
 checks.push('AI settings scroll container fills its viewport while form stays bounded; native wheel works at far right');
 await cdp.openPanel('Panel Probe');await cdp.openLauncher();
 const count=await cdp.evaluate('document.querySelectorAll(".dock-area .workspace-tab").length');
 await eventually(()=>cdp.evaluate(`(()=>{const item=[...document.querySelectorAll('.workspace-launcher-menu:popover-open .workspace-launcher-item')].find(e=>e.title==='Focus Settings');if(!item)return false;item.click();return true})()`,undefined,true),'focus existing Settings via launcher');
 assert.equal(await cdp.evaluate('document.querySelectorAll(".dock-area .workspace-tab").length'),count);
 assert.equal(await cdp.evaluate('!!document.querySelector(".view-dialog-overlay")'),false);
 checks.push('Settings sections switch via native pointer, nested iframe receives input, already-open Settings stays discoverable');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".dock-area[data-layout-status=saved]")'),'layout saved');
 await cdp.openSettings();await eventually(()=>cdp.evaluate('!!document.querySelector(".view-dialog-overlay dialog:modal")'),'Settings still opens as modal');await cdp.click('Close dialog');
 await cdp.click('Stop World');await cdp.waitText('Start World');await cdp.waitText('World stopped');
 await eventually(()=>icons(),'stopped component icons preserved');
 await cdp.openPanel('Characters');
 await cdp.panelTabPoint('Characters');
 await eventually(()=>cdp.evaluate('document.querySelectorAll(".dock-area iframe").length===0'),'stopped panel has no mounted content');
 await eventually(()=>cdp.evaluate('!!document.querySelector(".dock-area[data-layout-status=saved]")'),'offline layout saved');
 await stopHost();const restarted=await start();cdp.rootFrame=(await cdp.call('Page.navigate',{url:restarted})).frameId;await cdp.waitShell();
 await cdp.waitText('World stopped');await eventually(()=>icons(),'cold restart resolves exact per-component stopped icons',30000);
 await cdp.panelTabPoint('Characters');
 await cdp.dragPanel('Scenes','right');await cdp.panelTabPoint('Scenes');
 assert.equal(await cdp.evaluate('document.querySelectorAll(".dock-area iframe").length'),0);
 await eventually(()=>cdp.evaluate('!!document.querySelector(".dock-area[data-layout-status=saved]")'),'cold stopped drag saved');
 await cdp.click('Start World');await cdp.waitText('Stop World');
 await eventually(async()=>(await cdp.panelContexts('.characters')).length===1,'offline Characters placeholder mounts when World starts',30000);
 checks.push('stopped layout and cold restart retain distinct icons; click and drag open inert tabs while stopped; start mounts content');
 assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);
 console.log(JSON.stringify({root,checks},null,2));
}finally{
 if(cdp){try{await writeFile(join(root,'last-page.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));await writeFile(join(root,'body.txt'),redact(await cdp.body()));}catch{}cdp.socket.close();}
 await writeFile(join(root,'checks.json'),JSON.stringify({checks,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));await writeFile(join(root,'host.log'),redact(hostLog));await writeFile(join(root,'chromium.log'),redact(chromeLog));
 if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(resolve=>chrome.once('exit',resolve)),pause(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}
 await stopHost();console.log('Evidence:',root);
}
