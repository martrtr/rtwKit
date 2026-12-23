// Isolated acceptance fixture: actual Host, stock Web Runtime and Chromium.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,appendFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';

const core=process.env.RINTAWA_BINARY, artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
assert.ok(core&&artifacts,'Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(tmpdir(),'rintawa-entry-')),home=join(root,'home');
const url='http://127.0.0.1:44719/';
let host,chrome,cdp;
function cli(...args){return execFileSync(core,['--home',home,...args],{encoding:'utf8'});}
function install(slug,permissions){
  const id=/^instance = (.+)$/m.exec(cli('install',resolve(artifacts,slug+'.rtw')))[1];
  for(const [component,grants] of Object.entries(permissions)){
    for(const grant of grants)cli('grant-runtime',id,component,grant);
  }
  return id;
}
async function stop(child){
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  child.kill('SIGINT');await Promise.race([new Promise(r=>child.once('exit',r)),pause(5000)]);
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise(r=>child.once('exit',r));}
}
async function start(privateMode=false){
  let logs='';
  host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
  for(const s of [host.stdout,host.stderr])s.on('data',b=>logs+=b);
  const launch=await eventually(()=>{
    if(host.exitCode!==null)throw Error('Host exited: '+redact(logs));
    return (privateMode?/Rintawa browser launch \(private; do not share\): (http:\/\/127\.0\.0\.1:\d+\/#\S+)/:/Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/).exec(logs)?.[1];
  },'Host entry ready',60000);
  assert.equal(new URL(launch).origin,new URL(url).origin);
  if(!privateMode){assert.equal(launch,url);assert.ok(!logs.includes('private; do not share'));}
  return launch;
}
async function navigate(target){cdp.rootFrame=(await cdp.call('Page.navigate',{url:target})).frameId;}
async function shell(){
  await cdp.waitShell();assert.equal(await cdp.evaluate('location.href'),url);
  assert.ok(await cdp.evaluate('!!sessionStorage.getItem("rintawa.session")'));
}
try{
  const instance=install('web-runtime',{runtime:['background-task','loopback-listen']});
  install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','composition-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});
  await start();
  chrome=spawn(process.env.CHROMIUM_BINARY??'/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+join(root,'chromium'),'about:blank'],{stdio:'ignore'});
  const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}},'Chromium ready');
  cdp=await CDP.connect((await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page').webSocketDebuggerUrl);
  await cdp.call('Runtime.enable');await cdp.call('Page.enable');await cdp.call('Network.enable');
  await navigate(url);await shell();
  assert.equal(await cdp.evaluate(`!!document.querySelector('button[aria-label="Log out"]')`),false);
  console.log('PASS fresh browser opens canonical address without private link');
  await cdp.call('Page.reload');await shell();
  await stop(host);await start();
  await navigate(url);await shell();
  console.log('PASS same bookmark works after reload and Host restart');
  await stop(host);
  await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(instance)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.access.v1"\nvalue = "private"\n');
  const privateUrl=await start(true);
  await navigate(url);await cdp.waitText('Private access is enabled.');
  assert.equal(await cdp.evaluate('!!document.querySelector("button[aria-label=Home]")'),false);
  await navigate(privateUrl);await shell();await cdp.click('Log out');await cdp.waitText('Private access is enabled.');
  console.log('PASS explicitly configured private mode denies fresh access and supports login/logout');
}catch(error){console.error(redact(String(error)));process.exitCode=1;}
finally {cdp?.socket.close();await stop(chrome);await stop(host);await rm(root,{recursive:true,force:true});}
