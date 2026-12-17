// Live catalog check in an isolated Home. No relay access, identity or real installation.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {appendFile,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installDesktop,openBrowser} from './launcher-fixture.mjs';
import {eventually,pause,redact} from './browser-driver.mjs';

const root=await mkdtemp(join(tmpdir(),'rtw-hub-'));
const {core,home,cli,manager,runtime}=await installDesktop(root);
cli('grant-runtime',manager,'backend','http-request');
const profile=join(home,'profiles/baseline.toml');
for(const [instance,component,key,value] of [[runtime,'runtime','rintawa.web.port.v1','0'],[manager,'backend','hub-statistics','false']]){
  await appendFile(profile, '\n[[preferences]]\nscope-id = "host"\ninstance-id = "'+instance+'"\ncomponent-id = "'+component+'"\nkey = "'+key+'"\nvalue = "'+value+'"\n');
}
const host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
let chrome,cdp,pm,log='';
for(const stream of [host.stdout,host.stderr])stream.on('data',part=>log+=part);
async function capture(name){
  const target=process.env.HUB_SCREENSHOTS;
  if(target)await writeFile(join(target,name+'.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
}
try{
  const url=await eventually(()=>{
    if(host.exitCode!==null)throw Error('Host exited');
    return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1];
  },'Host launch',60000);
  ({chrome,cdp}=await openBrowser(root));
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1360,height:860,deviceScaleFactor:1,mobile:false});
  cdp.rootFrame=(await cdp.call('Page.navigate',{url})).frameId;
  await cdp.waitShell();
  await cdp.click('Packages');
  pm=await eventually(async()=>(await cdp.panelContexts('.packages'))[0],'Packages');
  await cdp.click('Hub',pm);
  const check=expr=>cdp.evaluate(expr,pm);
  const card='article[data-hub-id="martrtr/afterglow"]';
  const find=selector=>'document.querySelector('+JSON.stringify(card+' '+selector)+')';
  await eventually(()=>check('!!'+find('img')),'verified Hub preview',60000);
  await eventually(()=>check('document.querySelectorAll("article[data-hub-id] img").length>=2'),'second preview',45000);
  await capture('hub');
  await cdp.setInput('.package-hub input[type=search]','afterglow',pm);
  assert.equal(await check('document.querySelectorAll("[data-hub-id]").length'),1);
  await check(find('.hub-open')+'.click()');
  await cdp.waitText("What's New",pm);
  await pause(550);
  await capture('hub-detail');
  await cdp.click('Download Afterglow',pm);
  await eventually(()=>check('document.querySelector(".hub-detail footer")?.innerText.includes("Local library")'),'verified library download',45000);
  assert.ok((await readFile(profile,'utf8')).includes('martrtr/afterglow'));
  await cdp.click('Local library',pm);
  await cdp.waitText('rintawa.ui.theme@1',pm);
  console.log('Signed Hub catalog, image, filter, details, download, receipt and library OK');
}catch(error){
  if(pm){console.error(redact((await cdp.body(pm)).slice(-1100)));await capture('hub-error');}
  console.error(redact(log.slice(-950)));
  throw error;
}finally{
  chrome?.kill();
  host.kill('SIGINT');
}
