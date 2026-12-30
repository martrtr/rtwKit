import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'multiple-ai-')),home=join(root,'home');
console.log('EVIDENCE',root);
const checks=[],requests=[],held=new Map();
let host,chrome,cdp,rpc,admin,world,hostLog='',chromeLog='';
const pass=text=>{checks.push(text);console.log('PASS',text);};
const emit=(response,text,finish=true)=>{response.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:finish?'stop':null}]})}\n\n`);if(finish)response.end('data: [DONE]\n\n');};
const server=createServer((request,response)=>{let bytes='';request.on('data',b=>bytes+=b);request.on('end',()=>{try{const body=JSON.parse(bytes);requests.push(body);response.writeHead(200,{'content-type':'text/event-stream'});if(body.messages.at(-1).content==='hold'){emit(response,'PREFIX',false);held.set(body.model,response);}else emit(response,'MODEL:'+body.model);}catch(error){response.end();requests.push({error:String(error)});}});});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
function cli(...args){const result=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(result.status,0,`${args[0]}: ${result.stderr}`);return result.stdout;}
function install(slug,components){const id=/^instance = (.+)$/m.exec(cli('install',join(artifacts,slug+'.rtw')))[1];for(const[component,permissions]of Object.entries(components))for(const permission of permissions)cli('grant-runtime',id,component,permission);return id;}
async function connect(){
 await cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let root,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=()=>reject(Error('auth'));ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){root=v.channel;resolve();return;}const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}};});window.__rpc=(channel,method,args={})=>new Promise((resolve,reject)=>{const id=String(++n),timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timeout '+method));},method==='world-sessions.set-active'?120000:30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel:channel==='ROOT'?root:channel,method,args}));});window.__fixtureReplies=new Map();window.__close=()=>ws.close();})()`);
 let sequence=0;
 return async(channel,method,args={})=>{const id=++sequence;await cdp.evaluate(`void window.__rpc(${JSON.stringify(channel)},${JSON.stringify(method)},${JSON.stringify(args)}).then(value=>window.__fixtureReplies.set(${id},{ok:true,value}),error=>window.__fixtureReplies.set(${id},{ok:false,code:error.message}))`);const reply=await eventually(()=>cdp.evaluate(`window.__fixtureReplies.get(${id})??null`),method,method==='world-sessions.set-active'?125000:35000);await cdp.evaluate(`window.__fixtureReplies.delete(${id})`);if(!reply.ok)throw Error(reply.code);return reply.value;};
}

// Check each copy, including non-default providers. The selected role alone
// cannot tell whether another build actually implements its advertised major.
async function checkContracts(channel,builds){
 const selected=new Map();
 let offers=0;
 for(const {subject,instanceId,digest,components,contracts} of builds){
  if(!contracts)continue;
  for(const role of ['provides','requires'])for(const token of contracts[role]??[]){
   const [id,major]=token.split('@'),key={id,version:Number(major)};
   const label=`${subject} ${instanceId} ${digest} ${role} ${token}`;
   try{
    if(role==='requires'){
     if(!selected.has(token))selected.set(token,await rpc(channel,'runtime-context.selected-providers',key));
     assert.ok(selected.get(token).length,'no provider selected in this World');
     continue;
    }
    let owner;
    for(const componentId of components){
     owner=await rpc(channel,'runtime-context.resolve-provider',{...key,instanceId,componentId});
     if(owner){
      assert.equal(owner.instanceId,instanceId);
      assert.equal(owner.componentId,componentId);
      break;
     }
    }
    assert.ok(owner,'no live component provides this contract');
    offers++;
   }catch(error){throw Error(label+': '+error.message,{cause:error});}
  }
 }
 pass(`${offers} exact provider registrations, ${selected.size} required contracts selected in this World`);
}

async function peer(channel,target,point,body){
 const h=await rpc(channel,'transport.begin-query-peer',{point,expected:target,payload:Buffer.from(JSON.stringify(body)).toString('base64')});
 try{const rows=await eventually(()=>rpc(channel,'transport.poll-query-sourced',{handle:h}),body.method,30000);assert.equal(rows.length,1,JSON.stringify(rows));assert.deepEqual(rows[0].provider,target);const value=JSON.parse(Buffer.from(rows[0].payload,'base64').toString());if(!value.ok)throw Error(value.error.code);return value.value;}finally{await rpc(channel,'transport.close-query',{handle:h}).catch(()=>{});}
}
const settingsPoint='rintawa/ai-provider/v1',calls='rintawa/execution-call/v1';
const CONFIG='d855f299-69ac-44a6-85b3-60145af62bdd';
async function configure(target,schema,payload){const h=await admin('world-sessions.begin-command',{worldId:world,owner:target,schema,payload:JSON.stringify(payload)});try{let result;await eventually(async()=>{result=await admin('world-sessions.poll-command',{handle:h});return result.status!=='pending';},schema);return result;}finally{await admin('world-sessions.close-command',{handle:h}).catch(()=>{});}}
async function settingsMutation(channel,target,method,args){const operation=await peer(channel,target,settingsPoint,{method,...args});try{let result;await eventually(async()=>{result=await peer(channel,target,settingsPoint,{method:'status',operation:operation.operation});return result.status!=='pending';},method);assert.equal(result.status,'committed',JSON.stringify(result));return result;}finally{await peer(channel,target,settingsPoint,{method:'release',operation:operation.operation}).catch(()=>{});}}
async function invoke(channel,target,choice=null,message='normal'){return peer(channel,target,calls,{method:'invoke',runId:crypto.randomUUID(),callId:'generate',operation:'generate',inputSchema:'rintawa.inference.request@3',input:{messages:[{role:'user',content:message}],modelChoice:choice,maxOutputTokens:null,responseSchema:null}});}
async function finish(channel,target,first){if(first.status!=='pending')return first;try{let result;await eventually(async()=>{result=await peer(channel,target,calls,{method:'status',operation:first.operation,after:null});return result.status!=='pending';},'generation');return result;}finally{await peer(channel,target,calls,{method:'release',operation:first.operation}).catch(()=>{});}}
try{
 install('web-runtime',{runtime:['background-task','loopback-listen']});install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','world-session-write','runtime-policy-write'],home:['background-task','world-session-read']});install('settings-ui',{settings:['background-task'],appearance:['background-task']});install('ai-provider',{backend:['background-task','http-request','published-preference-read','published-preference-write','shared-credential-read'],settings:['background-task']});
 const digest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',join(artifacts,process.env.RTWKIT_TEMPLATE_FILE??'MultipleAi.rtw')))[1];world=/^world = (.+)$/m.exec(cli('world-create','--template',digest,'--approve-runtime-permissions'))[1];
 const inspect=spawnSync('python3',[fileURLToPath(new URL('./smoke_contracts.py',import.meta.url)),home,world],{encoding:'utf8'});
 assert.equal(inspect.status,0,inspect.stderr);
 const builds=JSON.parse(inspect.stdout);
 const aiRows=builds.filter(row=>row.subject==='rintawa.rtwkit.ai-provider');
 assert.equal(aiRows.length,2);
 const ids=aiRows.map(row=>row.instanceId);
 const secondary=aiRows.findIndex(row=>row.slot==='ai-secondary');
 assert.notEqual(secondary,-1);
 const A=ids[1-secondary],B=ids[secondary];
 for(const id of ids)cli('grant-http-origin',id,'backend',origin,'--scope','world:'+world);
 host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});host.stdout.on('data',b=>hostLog+=b);host.stderr.on('data',b=>hostLog+=b);
 const launch=await eventually(()=>{if(host.exitCode!==null)throw Error(hostLog);return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostLog)?.[1];},'Host launch',60000);
 const profile=await mkdtemp(join(tmpdir(),'rtw-multiple-ai-chrome-'));chrome=spawn(process.env.CHROMIUM_BINARY??'chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{env:{...process.env,TMPDIR:'/tmp'},stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeLog+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}},'Chromium');const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of ['Runtime.enable','Page.enable','Log.enable'])await cdp.call(method);cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();rpc=await connect();admin=(method,args={})=>rpc('ROOT',method,args);
 const views=()=>admin('ui.list');const mount=async(scope,instance,component)=>{const view=await eventually(async()=>(await views()).find(v=>v.worldId===scope&&(!instance||v.restoreKey.instanceId===instance)&&v.restoreKey.componentId===component),'view '+component,45000);return(await admin('ui.mount',{id:view.id})).channel;};
 const baselineView=await eventually(async()=>(await views()).find(v=>v.worldId===null&&v.title==='Ai Provider'),'baseline AI');const baseline=await mount(null,baselineView.restoreKey.instanceId,'settings');const baseOwner=await rpc(baseline,'runtime-context.resolve-provider',{id:'rintawa.inference.text',version:2,instanceId:baselineView.restoreKey.instanceId,componentId:'backend'});assert.ok(baseOwner);
 const connection=await peer(baseline,baseOwner,settingsPoint,{method:'add-connection',label:'Local',template:'ollama',config:{baseUrl:origin+'/v1',model:'saved-model',requiresApiKey:false,maxOutputTokens:128,temperature:0,thinking:false}});
 await admin('world-sessions.set-active',{worldId:world,active:true});
 await eventually(async()=>{const summary=(await admin('world-sessions.list-worlds')).find(row=>row.worldId===world);if(summary?.lastError&&!summary.pendingActive)throw Error('World activation: '+summary.lastError);return summary?.active;},'World activation',120000);
 const settingsA=await mount(world,A,'settings'),settingsB=await mount(world,B,'settings');const chatView=(await views()).find(v=>v.worldId===world&&v.restoreKey.componentId==='ui'&&v.title==='Chat');assert.ok(chatView);const chat=(await admin('ui.mount',{id:chatView.id})).channel;
 assert.ok(aiRows.every(row=>row.contracts?.provides?.includes('rintawa.inference.text@2')),'stock provider declarations');
 await checkContracts(chat,builds);
 const resolve=instanceId=>rpc(chat,'runtime-context.resolve-provider',{id:'rintawa.inference.text',version:2,instanceId,componentId:'backend'});const [a,b]=await Promise.all([resolve(A),resolve(B)]);assert.ok(a&&b);assert.notDeepEqual(a,b);const selected=await rpc(chat,'runtime-context.selected-providers',{id:'rintawa.inference.text',version:2});assert.deepEqual(selected,[a]);pass('two same-artifact AI instances start, one selected role, both exactly resolve');
 const current=await rpc(chat,'runtime-context.current');const subject={instanceId:current.principal.instanceId,componentId:current.principal.componentId};
 const denied=await invoke(chat,b);assert.equal(denied.error.code,'access-denied');assert.equal(requests.length,0);pass('B denies A-only admission before HTTP');
 const external=process.env.RTWKIT_EXTERNAL_INFERENCE==='1';
 let probeId,probe,probeResult;
 if(external){
  const row=builds.find(row=>row.subject==='example.external-inference-sdk');
  assert.ok(row?.contracts?.provides?.includes('rintawa.inference.text@2'),'external provider declaration');
  probeId=row.instanceId;
  probe=async body=>{const handle=await rpc(chat,'transport.begin-query',{point:'example/inference-sdk/v1',payload:Buffer.from(JSON.stringify(body)).toString('base64')});try{const rows=await eventually(()=>rpc(chat,'transport.poll-query-sourced',{handle}),'external probe');if(!rows.length)throw Error('probe-unavailable');assert.equal(rows.length,1);assert.equal(rows[0].provider.instanceId,probeId);return JSON.parse(Buffer.from(rows[0].payload,'base64')).value;}finally{await rpc(chat,'transport.close-query',{handle}).catch(()=>{});}};
  await eventually(()=>probe({method:'status'}).catch(()=>false),'external probe readiness');
  probeResult=async()=>{let result;await eventually(async()=>{result=await probe({method:'status'});return result.status!=='pending';},'external inference result',60000);return result;};
  assert.equal((await probe({method:'start',message:'denied'})).status,'pending');assert.equal((await probeResult()).code,'access-denied');assert.equal(requests.length,0);pass('independent SDK guest cannot infer without an explicit owner grant');
 }
 const admission={revision:'2',entries:[{target:{instanceId:A,componentId:'backend'},subject,operations:['generate']},{target:{instanceId:B,componentId:'backend'},subject,operations:['generate']}]};
 assert.equal((await configure(a,'rintawa.ai-provider.configure-admission@2',{itemId:CONFIG,expectedRevision:'1',config:admission})).status,'committed');
 const choice=model=>({connectionId:connection.id,model});
 await settingsMutation(settingsA,a,'begin-set-instance-default',{expectedRevision:null,modelChoice:choice('model-a')});await settingsMutation(settingsB,b,'begin-set-instance-default',{expectedRevision:'1',modelChoice:choice('model-b')});
 const firstA=await invoke(chat,a,null,'hold'),firstB=await invoke(chat,b,null,'hold');await eventually(()=>held.size===2,'two simultaneous HTTPs');assert.deepEqual(requests.map(r=>r.model).sort(),['model-a','model-b']);pass('independent defaults concurrently capture different models in one shared catalog');
 await assert.rejects(peer(chat,b,calls,{method:'status',operation:firstA.operation,after:null}),/invalid-operation/);
 const infoB=await peer(settingsB,b,settingsPoint,{method:'describe'});await settingsMutation(settingsB,b,'begin-set-instance-default',{expectedRevision:infoB.instanceDefault.revision,modelChoice:choice('model-b-new')});
 emit(held.get('model-a'),'');emit(held.get('model-b'),'');held.clear();assert.equal((await finish(chat,a,firstA)).status,'completed');assert.equal((await finish(chat,b,firstB)).status,'completed');assert.equal((await finish(chat,b,await invoke(chat,b))).value.text,'MODEL:model-b-new');pass('tokens cannot cross instances; editing defaults preserves admitted requests and changes the next request');
 assert.equal((await finish(chat,b,await invoke(chat,b,{connectionId:connection.id,model:null}))).value.text,'MODEL:saved-model');assert.equal((await finish(chat,b,await invoke(chat,b,{connectionId:null,model:'override'}))).value.text,'MODEL:override');const before=requests.length;assert.equal((await invoke(chat,b,{connectionId:crypto.randomUUID(),model:null})).error.code,'unknown-connection');assert.equal(requests.length,before);pass('request connection uses saved model; model-only overrides instance choice; unknown connection never falls back');
 const snapshot=(await admin('runtime-policy.live-component',{scopeId:'world:'+world,instanceId:B,componentId:'backend'})).target;await admin('runtime-policy.apply-live-change',{change:{target:snapshot,delta:{revokeRuntime:['http-request']}}});const rejected=await invoke(chat,b);assert.ok(rejected.error);assert.equal(requests.length,before);assert.equal((await finish(chat,a,await invoke(chat,a))).value.text,'MODEL:model-a');pass('revoking B network permission does not borrow A grants or stop A');
 await admin('runtime-policy.apply-live-change',{change:{target:snapshot,delta:{grantRuntime:['http-request'],allowHttpOrigins:[origin]}}});
 const streamed=await invoke(chat,a,null,'hold');let observed;await eventually(async()=>{observed=await peer(chat,a,calls,{method:'status',operation:streamed.operation,after:null});return observed.value.text==='PREFIX';},'observed prefix');emit(held.get('model-a'),'_UNSEEN',false);await eventually(async()=>(await peer(chat,a,calls,{method:'status',operation:streamed.operation,after:null})).value.text==='PREFIX_UNSEEN','provider received later bytes');await peer(chat,a,calls,{method:'cancel',operation:streamed.operation,after:observed.next});const stopped=await peer(chat,a,calls,{method:'status',operation:streamed.operation,after:null});assert.equal(stopped.status,'cancelled');assert.equal(stopped.value.text,'PREFIX');await peer(chat,a,calls,{method:'release',operation:streamed.operation});pass('Stop freezes exactly the observed stream cursor independently of later bytes');
 const ad=await peer(settingsA,a,settingsPoint,{method:'describe'}),bd=await peer(settingsB,b,settingsPoint,{method:'describe'});assert.equal(ad.instanceDefault.modelChoice.model,'model-a');assert.equal(bd.instanceDefault.modelChoice.model,'model-b-new');
 // Both halves must remain unchanged when one expected revision is stale.
 const group=await configure(b,'rintawa.ai-provider.configure-group@1',{itemId:CONFIG,expectedAdmissionRevision:'2',expectedDefaultsRevision:'1',admission:{...admission,revision:'3'},defaults:{revision:'4',entries:[]}});assert.equal(group.status,'failed');assert.deepEqual((await peer(settingsB,b,settingsPoint,{method:'describe'})).instanceDefault,bd.instanceDefault);const reconciled=await finish(chat,b,await invoke(chat,b));assert.equal(reconciled.status,'completed',JSON.stringify(reconciled));assert.equal(reconciled.value.text,'MODEL:model-b-new');pass('stale group defaults rejects the whole admission/defaults edit');
 if(external){
  const externalSubject={instanceId:probeId,componentId:'backend'};
  const grants=[...admission.entries,...[A,B].map(instanceId=>({target:{instanceId,componentId:'backend'},subject:externalSubject,operations:['generate']}))];
  assert.equal((await configure(a,'rintawa.ai-provider.configure-admission@2',{itemId:CONFIG,expectedRevision:'2',config:{revision:'3',entries:grants}})).status,'committed');
  let before=requests.length;
  assert.equal((await probe({method:'start',message:'default SDK'})).status,'pending');assert.deepEqual(await probeResult(),{status:'completed',text:'MODEL:model-a'});
  await pause(500);assert.equal(requests.length,before+1);pass('external Git SDK guest uses selected provider and terminal polling never replays');
  assert.equal((await probe({method:'start',message:'explicit SDK',owner:b})).status,'pending');assert.deepEqual(await probeResult(),{status:'completed',text:'MODEL:model-b-new'});pass('external SDK guest addresses another compatible instance explicitly');
  const alternate=await rpc(chat,'runtime-context.resolve-provider',{id:'rintawa.inference.text',version:2,instanceId:probeId,componentId:'alternate'});assert.ok(alternate);
  before=requests.length;assert.equal((await probe({method:'start',message:'alternative',owner:alternate})).status,'pending');assert.deepEqual(await probeResult(),{status:'completed',text:'ALTERNATE'});
  assert.equal((await probe({method:'start',message:'immediate',owner:alternate})).status,'pending');assert.deepEqual(await probeResult(),{status:'completed',text:'IMMEDIATE'});assert.equal(requests.length,before);pass('a different implementation supports opaque operation tokens and immediate completion without stock AI or HTTP');
  assert.equal((await probe({method:'start',message:'change-token',owner:alternate})).status,'pending');
  assert.deepEqual(await probeResult(),{status:'failed',code:'invalid-inference-response',outcome:'unknown'});
  assert.equal(requests.length,before);pass('SDK rejects an operation token change during streaming without invoking another provider');
  const stale={...b,activation:String(BigInt(b.activation)+1n)};assert.equal((await probe({method:'start',message:'stale',owner:stale})).code,'inference-unavailable');
  before=requests.length;assert.equal((await probe({method:'start',message:'hold'})).status,'pending');await eventually(()=>requests.length>before&&held.has('model-a'),'external held HTTP',30000);await probe({method:'cancel'});assert.equal((await probeResult()).code,'cancelled');await pause(500);assert.equal(requests.length,before+1);pass('external SDK cancellation reconciles and cannot replay an admitted inference');
 }
 await admin('world-sessions.set-active',{worldId:world,active:false});await eventually(async()=>!(await admin('world-sessions.list-worlds')).find(w=>w.worldId===world)?.active,'World stop');
 // Offline export reads the exact same stopped state and regenerates instance refs.
 const exported=join(root,'exported.rtw');cli('world-export',world,exported);const exportedDigest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',exported))[1];const refused=spawnSync(core,['--home',home,'world-create','--template',exportedDigest],{encoding:'utf8'});assert.notEqual(refused.status,0);assert.match(refused.stderr,/approval required/);const clone=/^world = (.+)$/m.exec(cli('world-create','--template',exportedDigest,'--approve-runtime-permissions'))[1];const copied=await readFile(join(home,'worlds',clone,'composition.toml'),'utf8');assert.ok(copied.includes('slot = "ai-secondary"'));for(const id of ids)assert.ok(!copied.includes(id));assert.ok(!copied.includes(origin),'local origin approval was copied');assert.ok(!copied.includes('[[secret-read]]'),'secret binding was copied');const database=spawnSync('sqlite3',['-readonly',join(home,'worlds',clone,'world.sqlite'),"SELECT data FROM properties WHERE name IN ('rintawa.ai-provider.admission','rintawa.ai-provider.defaults');"],{encoding:'utf8'});assert.equal(database.status,0,database.stderr);for(const id of ids)assert.ok(!database.stdout.includes(id),'old instance reference survived import');const newIds=copied.split('[[activations]]').filter(row=>row.includes('subject = "rintawa.rtwkit.ai-provider"')).map(row=>/instance-id = "([^"]+)"/.exec(row)[1]);assert.equal(newIds.length,2);for(const id of newIds)assert.ok(database.stdout.includes(id),'new target was not materialized');pass('export/import preserves named copies/data/new instanceRefs; requires new consent and copies no origin or secret approvals');
 console.log('CHECKS',JSON.stringify(checks));
}catch(error){await writeFile(join(root,'failure.log'),String(error.stack??error));throw error;}finally{
 if(cdp){try{await cdp.evaluate('window.__close?.()');}catch{}cdp.socket.close();}for(const child of [host,chrome])if(child&&child.exitCode===null)child.kill('SIGTERM');for(const response of held.values())response.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await writeFile(join(root,'host.log'),redact(hostLog));await writeFile(join(root,'chrome.log'),redact(chromeLog));await writeFile(join(root,'checks.json'),JSON.stringify({checks,requests},null,2));console.log('EVIDENCE',root);
}
