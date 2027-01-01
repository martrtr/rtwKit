import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {appendFile,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {crc32} from 'node:zlib';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'execution-roleplay-')),home=join(root,'home');
console.log('EVIDENCE',root);
const checks=[],requests=[],analysisRequests=[],timeline=[],counts=new Map(),held=new Map();
const image64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT1sAAAAASUVORK5CYII=';
// A valid multi-megabyte PNG exercises the chunked media transfer, not just cache lookup.
const logo=await readFile(new URL('../web/ui/src/brand-logo.png',import.meta.url));
const padding=Buffer.concat([Buffer.from('tEXtComment\0'),Buffer.alloc(4*1024*1024,65)]);
const chunkLength=Buffer.alloc(4),chunkCrc=Buffer.alloc(4);
chunkLength.writeUInt32BE(padding.length-4);chunkCrc.writeUInt32BE(crc32(padding));
const remoteImage=Buffer.concat([logo.subarray(0,-12),chunkLength,padding,chunkCrc,logo.subarray(-12)]);
const video64='GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMeEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggE0TbuMU6uEHFO7a1OsggMI7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjMuMTYuMTAwV0GNTGF2ZjYzLjE2LjEwMESJiECAQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYie1F4rLOOqqZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAJiWgDgkLCBQLqBQJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjMuMTYuMTAwc3PWY8CLY8WIntReKyzjqqlnyKFFo4dFTkNPREVSRIeUTGF2YzYzLjI0LjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjUyMDAwMDAwMAAfQ7Z1QU3ngQCjqIEAAIDwAgCdASpAAEAAAEcIhYWIhYSIAgIABnBJ2W9UFqQl4gD+aACjloEAKADRAQAFEKwAGAAYWC/0AAiOgACjloEAUADRAQAFEKwAGAAYWC/0AAiOgACjloEAeADRAQAFEKwAGAAYWC/0AAiOgACjloEAoADRAQAFEKwAGAAYWC/0AAiOgACjloEAyADRAQAFEKwAGAAYWC/0AAiOgACjloEA8ADRAQAFEKwAGAAYWC/0AAiOgACjloEBGADRAQAFEBAUYABhYL/QACI6AACjloEBQADRAQAFEKwAGAAYWC/0AAiOgACjloEBaADRAQAFEKwAGAAYWC/0AAiOgACjloEBkADRAQAFEKwAGAAYWC/0AAiOgACjloEBuADRAQAFEKwAGAAYWC/0AAiOgACjloEB4ADRAQAFEKwAGAAYWC/0AAiOgAAcU7trkbuPs4EAt4r3gQHxggG18IED';
let remoteImageRequests=0,remoteVideoRequests=0,remoteVideoResponse;
const recordCheck=checks.push.bind(checks);checks.push=(...items)=>{console.log('PASS',...items);return recordCheck(...items);};
let host,chrome,cdp,rpc,admin,world,hostLog='',chromeLog='';
const emit=(response,text,finish=true,finishReason='stop')=>{response.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:finish?finishReason:null}]})}\n\n`);if(finish)response.end('data: [DONE]\n\n');};
const server=createServer((request,response)=>{if(request.method==='GET'&&request.url==='/chat-fixture.webm'){remoteVideoRequests++;const bytes=Buffer.from(video64,'base64');response.writeHead(200,{'content-type':'video/webm','content-length':bytes.length});response.flushHeaders();remoteVideoResponse=()=>response.end(bytes);return;}if(request.method==='GET'&&request.url==='/chat-missing.png'){response.writeHead(404);response.end();return;}if(request.method==='GET'&&request.url==='/chat-fixture.png'){remoteImageRequests++;response.writeHead(200,{'content-type':'image/png'});response.end(remoteImage);return;}let bytes='';request.on('data',b=>bytes+=b);request.on('end',()=>{
 try{
 const body=JSON.parse(bytes);
 if(body.response_format?.type==='json_schema'){
  const schema=body.response_format.json_schema.schema;
  if(schema.properties.actors && schema.properties.place){
   response.writeHead(200,{'content-type':'text/event-stream'});
   emit(response,JSON.stringify({actors:[],place:''}));return;
  }
  if(process.env.RTWKIT_EXPRESSIONS_ONLY==='1' && schema.properties.expression){
   assert.equal(body.response_format.json_schema.strict,true);
   assert.ok(body.messages.some(m=>m.content.includes('ear_twitch')));
   requests.push({mode:'expressions',body});
   response.writeHead(200,{'content-type':'text/event-stream'});
   emit(response,'{"text":"Hello there.","expression":',false);
   const cue=Object.fromEntries(schema.properties.expression.anyOf[0].required.map(key=>[key,null]));
   cue.emotion='joy';cue.custom=['ear_twitch'];
   setTimeout(()=>emit(response,JSON.stringify(cue)+'}'),150);
   return;
  }
  if(process.env.RTWKIT_PRESET_WINDOW_ONLY==='1'||process.env.RTWKIT_EVENTS_ONLY==='1'){
   response.writeHead(503,{'content-type':'application/json'});response.end('{"error":{"message":"Background analysis is outside this fixture"}}');return;
  }
  analysisRequests.push({body});response.writeHead(200,{'content-type':'text/event-stream'});
  if(process.env.RTWKIT_ENROLLMENT_ONLY==='1'&&schema.properties.affect.type!=='null'){
   assert.ok(schema.properties.recollections.maxItems>0);
   emit(response,JSON.stringify({affect:{deltas:{valence:10,activation:0,dominance:5,stress:0}},cognition:{kind:'patch',value:{beliefs:null,activeGoal:null,goals:null,needs:null,motives:null,focus:'Inspect the ring',tension:null,relationships:[]}},recollections:[{body:'I heard an opening greeting.',sourceIndices:[0]}],...(schema.properties.perceptions?{perceptions:[]}: {})}));return;
  }
  assert.equal(schema.properties.affect.type,'null');assert.equal(schema.properties.recollections.maxItems,0);
  emit(response,JSON.stringify({affect:null,cognition:{kind:'no-change'},recollections:[]}));return;
 }
 const system=body.messages[0].content,text=body.messages.map(m=>m.content).join('\n'),mode=[...text.matchAll(/CASE:([a-z-]+)/g)].at(-1)?.[1]??'single';
 const directing=system.startsWith('Choose the next public response'),index=counts.get(mode)??{direction:0,output:0};counts.set(mode,index);
 requests.push({mode,directing,body});assert.equal(body.max_tokens ?? body.max_completion_tokens,mode==='preset-window'?8192:256,'effective response limit');console.log('AI_REQUEST',mode,directing?'direction':'output');
 if(mode==='preset-window'){
  assert.equal(body.top_p,.95);assert.equal(body.temperature,1);
  const content='Window checked. '+ 'response '.repeat(4000);
  const usage={prompt_tokens:277777,completion_tokens:7000};
  if(body.stream===false){
   assert.equal(request.headers.accept,'application/json');assert.ok(!('stream_options' in body));
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({model:body.model,choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}],usage}));return;
  }
  response.writeHead(200,{'content-type':'text/event-stream'});
  response.write('data: '+JSON.stringify({usage,choices:[]})+'\n\n');
  emit(response,content);return;
 }
 if((mode==='routing-rate-limit'&&directing&&index.direction===1)||(mode==='output-rate-limit'&&!directing&&index.output===1)){if(directing)index.direction++;else index.output++;response.writeHead(mode==='routing-rate-limit'?429:503,{'content-type':'application/json','retry-after':'1'});response.end('{"error":{"message":"fixture provider refusal"}}');return;}
 response.writeHead(200,{'content-type':'text/event-stream'});
 if(directing){const data=JSON.parse(body.messages.findLast(row=>row.role==='user').content),eligible=data.publicContext.candidates.map(row=>row.candidate),n=index.direction++;
  if((mode==='stop-routing'&&n===1)||(mode==='short-deadline'&&n===0)){emit(response,'{\"kind\":',false);held.set(mode,response);return;}
  if(mode==='routing-token-limit'&&n===1){emit(response,'',true,'length');return;}
  if(mode==='invalid-direction'&&n===1){emit(response,'I cannot choose a valid subject.');return;}
  const labels=data.publicContext.candidates;
  const actors=labels.filter(row=>['Interrupter','Responder'].includes(row.label)).map(row=>row.candidate);
  const choices=actors.length===2?actors:eligible;
  const paired=['group','routing-rate-limit','output-rate-limit','routing-token-limit','stream-pair','stop-routing','request-timeout','slow-routing'].includes(mode);
  const choose=subject=>{const candidate=eligible.indexOf(subject)+1;assert.ok(candidate>0,'fixture choice is eligible');return {kind:'subject',candidate,continueAfterReply:true};};
  const choice=mode==='group-limit'?choose(choices[n%choices.length]):paired?(n<2?choose(choices[n]):{kind:'end'}):n===0&&choices.length?choose(choices[0]):{kind:'end'};
  if(mode==='slow-routing'&&n===0){response.flushHeaders();held.set('slow-routing',{response,choice});return;}
  emit(response,mode==='group'?'```json\n'+JSON.stringify(choice)+'\n```':JSON.stringify(choice));return;
 }
 index.output++;
 if(mode==='classic'){emit(response,'**Guide:** The lights fade.\n\n**Ada:** Hello.\n\n**Guide:** The door opens.');return;}
 if(mode==='direct'){emit(response,'Just us.');return;}
 if(mode==='markdown-stream'){emit(response,'![cached stream]('+origin+'/chat-fixture.png)\n\n**Live bold',false);held.set(mode,response);return;}
 if(mode==='request-timeout'&&index.output===2){emit(response,'TIMEOUT_VISIBLE_PREFIX',false);held.set(mode,response);return;}
 if(mode==='stream-pair'){emit(response,index.output===1?'[Interrupter] FIRST_LIVE_PREFIX':'[Responder]: SECOND_LIVE_PREFIX',false);held.set(mode+'-'+index.output,response);return;}
 if(mode==='stop-output' && text.includes('unfinishedText')){emit(response,'continued.');return;}
 if(mode==='stop-output'){emit(response,'CANCEL_VISIBLE_PREFIX',false);held.set(mode,response);return;}
 if(mode==='stop'){emit(response,'VISIBLE_PREFIX',false);held.set(mode,response);return;}
 if(mode==='parallel-a'||mode==='parallel-b'||mode==='stale-scene'){held.set(mode,response);return;}
 const data=body.messages.find(m=>m.role==='user'&&m.content.startsWith('Narrative data: '));if(!data)throw Error('missing descriptive narrative message');const selection=JSON.parse(body.messages.findLast(m=>m.role==='user'&&m.content.includes('\"currentResponse\"')).content).currentResponse;
 emit(response,`${mode.toUpperCase()}_${selection.subject??'NARRATOR'}`);
 }catch(error){response.end();requests.push({error:String(error)});}
 });});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
function cli(...args){const command=[core,'--home',home,...args];const r=spawnSync(command[0],command.slice(1),{encoding:'utf8'});assert.equal(r.status,0,`${args[0]}: ${r.stderr}`);return r.stdout;}
function install(slug,components){const id=/^instance = (.+)$/m.exec(cli('install',join(artifacts,slug+'.rtw')))[1];for(const[component,permissions]of Object.entries(components))for(const permission of permissions)cli('grant-runtime',id,component,permission);return id;}
async function selectRenderer(frame,label) {
 await eventually(()=>cdp.evaluate(`(()=>{
   const control=document.querySelector('.rtw-renderer-picker select');
   const option=Array.from(control?.options??[]).find(o=>o.text.startsWith(${JSON.stringify(label)}));
   if(!option)return false;
   control.value=option.value;
   control.dispatchEvent(new Event("change",{bubbles:true}));
   return true;
 })()`,frame),'select renderer '+label);
}
async function connect(){
 await cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let root,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=()=>reject(Error('auth'));ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){root=v.channel;resolve();return;}const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Object.assign(Error(v.error.code),{outcome:v.error.outcome}));}};});window.__rpc=(channel,method,args={})=>new Promise((resolve,reject)=>{const id=String(++n),timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timeout '+method));},30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel:channel==='ROOT'?root:channel,method,args}));});window.__fixtureReplies=new Map();window.__close=()=>ws.close();})()`);
 let sequence=0;
 return async(channel,method,args={})=>{const id=++sequence;await cdp.evaluate(`void window.__rpc(${JSON.stringify(channel)},${JSON.stringify(method)},${JSON.stringify(args)}).then(value=>window.__fixtureReplies.set(${id},{ok:true,value}),error=>window.__fixtureReplies.set(${id},{ok:false,code:error.message,outcome:error.outcome??"unknown"}))`);const reply=await eventually(()=>cdp.evaluate(`window.__fixtureReplies.get(${id})??null`),method,35000);await cdp.evaluate(`window.__fixtureReplies.delete(${id})`);if(!reply.ok)throw Object.assign(Error(reply.code),{outcome:reply.outcome});return reply.value;};
}
async function callOnce(channel,point,method,args={}){
 const input={point,payload:Buffer.from(JSON.stringify({method,...args})).toString('base64')};
 let handle;
 for(let attempt=1;;attempt++){
  try{handle=await rpc(channel,'transport.begin-query',input);break;}
  catch(error){
   if(attempt>=3||error.outcome!=='not-started'||!['unavailable','limit-exceeded'].includes(error.message))throw error;
   console.log('ADMISSION_RETRY',method,String(error));await pause(50);
  }
 }
 try{let result;await eventually(async()=>{const rows=await rpc(channel,'transport.poll-query',{handle});if(rows===null)return false;handle=undefined;if(!rows.length)throw Error('unavailable');assert.equal(rows.length,1,`${method}: exactly one owner reply`);result=JSON.parse(Buffer.from(rows[0],'base64').toString());return true;},method,30000);if(!result.ok)throw Error(result.error.code);return result.value;}
 finally{if(handle!==undefined)await rpc(channel,'transport.close-query',{handle}).catch(()=>{});}
}
// A transient read/allocation failure may be observed again. Never repeat begin,
// configuration or another mutation after its admission became uncertain.
const readMethods=new Set(['describe','allocate','status','get','get-setup','get-roles','get-narrator','get-execution','get-scene','get-context-members','get-message','recent','list','list-subscriptions','get-enrollment-policy','get-subscription','get-cognition','get-affect','get-record','list-records','get-enrollment-policy','list-cognition','automatic-status']);
async function call(channel,point,method,args={}){
 const deadline=Date.now()+30000;
 for(;;){try{return await callOnce(channel,point,method,args);}catch(error){
  if(!readMethods.has(method)||Date.now()>=deadline||!/unavailable|limit-exceeded|queue-full/.test(String(error)))throw error;
  console.log('OBSERVE_RETRY',method,String(error));await pause(80);
 }}
}
const channels=new Map();
async function channel(title,scope=world){const key=String(scope)+title;if(channels.has(key))return channels.get(key);const view=await eventually(async()=>(await admin('ui.list')).find(v=>v.worldId===scope&&v.title===title),'view '+title,45000);const mounted=await admin('ui.mount',{id:view.id});channels.set(key,mounted.channel);return mounted.channel;}
async function mutate(channel,point,method,args){const operation=await call(channel,point,method,args);try{let result;await eventually(async()=>{result=await call(channel,point,'status',{operation:operation.operation});return result.status!=='pending';},method+' completion',120000);assert.equal(result.status,'committed',JSON.stringify(result));return result;}finally{await call(channel,point,'release',{operation:operation.operation}).catch(()=>{});}}
const cp='rintawa/chat/v1',np='rintawa/roleplay/v2',ap='rintawa/character/v2',sp='rintawa/scenes/v2',ep='rintawa/execution/v3';
let chat,narrator,character,scenes;
const cc=(method,args={})=>call(chat,cp,method,args);
const nc=(method,args={})=>call(narrator,np,method,args);
const sc=(method,args={})=>call(scenes,sp,method,args);
const ac=(method,args={})=>call(character,ap,method,args);
async function upload(channel,text,name='draft.json',mediaType='application/json'){
 const bytes=Buffer.from(text);const handle=await rpc(channel,'user-resources.begin-upload',{mediaType,name,expectedSize:String(bytes.length)});
 for(let offset=0;offset<bytes.length;offset+=32768)await rpc(channel,'user-resources.append-upload',{handle,bytes:bytes.subarray(offset,offset+32768).toString('base64')});return rpc(channel,'user-resources.finish-upload',{handle});
}
async function document(text,mediaType='text/plain'){
 const resource=await upload(narrator,text,mediaType==='text/plain'?'story.txt':'draft.json',mediaType);
 const result=await mutate(narrator,np,'begin-store-document',{resource});return result.asset;
}
async function readAsset(channel,reference){
 const handle=await rpc(channel,'asset-store.open-asset',{reference}),chunks=[];
 try{for(;;){const bytes=Buffer.from(await rpc(channel,'asset-store.read-asset',{handle,maximumBytes:32768}),'base64');if(!bytes.length)break;chunks.push(bytes);}}finally{await rpc(channel,'asset-store.close-asset',{handle});}
 return Buffer.concat(chunks).toString('utf8');
}
async function sources(channel){
 const handle=await rpc(channel,'transport.begin-query',{point:'rintawa/world-setup/sources/v1',payload:Buffer.from('{"method":"describe"}').toString('base64')});
 try{return await eventually(()=>rpc(channel,'transport.poll-query-sourced',{handle}),'World sources',30000);}finally{await rpc(channel,'transport.close-query',{handle}).catch(()=>{});}
}
async function freshWorld(){
 const templateFile=join(artifacts,process.env.RTWKIT_TEMPLATE_FILE??'TextRoleplay.rtw');
 const digest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',templateFile))[1];
 return /^world = (.+)$/m.exec(cli('world-create','--template',digest,'--approve-runtime-permissions'))[1];
}
try{
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 install('ai-provider',{backend:['background-task','http-request','published-preference-read','published-preference-write','shared-credential-read'],settings:['background-task']});
 if(process.env.RTWKIT_TEMPLATE_FILE==='MessageViewAcceptance.rtw')install('message-view-fixture',{inspector:['background-task']});
 world=await freshWorld();
 const singleWorld=!!process.env.RTWKIT_IMPORT_UI||['RTWKIT_BRANCH_SELECTION_ONLY','RTWKIT_CLASSIC_ONLY','RTWKIT_EXPRESSIONS_ONLY','RTWKIT_EVENTS_ONLY','RTWKIT_ATTACHMENTS_ONLY','RTWKIT_GREETINGS_ONLY','RTWKIT_PRESET_WINDOW_ONLY'].some(key=>process.env[key]==='1');
 const initialWorld=world,tavernWorld=singleWorld?null:await freshWorld(),wizardWorld=singleWorld?null:await freshWorld();
 const composition=await readFile(join(home,'worlds',world,'composition.toml'),'utf8');
 const ai=/instance-id = "([^"]+)"/.exec(composition.split('[[activations]]').find(row=>row.includes('subject = "rintawa.rtwkit.ai-provider"')))[1];
 cli('grant-http-origin',ai,'backend',origin,'--scope','world:'+world);
 if(process.env.RTWKIT_ATTACHMENTS_ONLY==='1'){const chatInstance=/instance-id = "([^"]+)"/.exec(composition.split('[[activations]]').find(row=>row.includes('subject = "rintawa.rtwkit.chat"')))[1];cli('grant-http-origin',chatInstance,'backend',origin,'--scope','world:'+world);}
 host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});host.stdout.on('data',b=>hostLog+=b);host.stderr.on('data',b=>hostLog+=b);
 const launch=await eventually(()=>{if(host.exitCode!==null)throw Error(hostLog);return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostLog)?.[1];},'Host launch',60000);
 const profile=await mkdtemp(join(tmpdir(),'rtw-native-roleplay-chrome-'));
 chrome=spawn(process.env.CHROMIUM_BINARY??'chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{env:{...process.env,TMPDIR:'/tmp'},stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeLog+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}},'Chromium');
 const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of ['Runtime.enable','Page.enable','Log.enable'])await cdp.call(method);
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();rpc=await connect();admin=(method,args={})=>rpc('ROOT',method,args);
 if(process.env.RTWKIT_TEMPLATE_FILE==='MessageViewAcceptance.rtw'){
  const homePanel=await eventually(async()=>(await cdp.panelContexts('.home-content'))[0],'Home');
  await selectRenderer(homePanel,'Test canvas');
  await eventually(async()=>(await cdp.panelContexts('[data-renderer=canvas]')).length,'isolated canvas');
  await selectRenderer(homePanel,'Standard');
  await eventually(()=>cdp.evaluate('!!document.querySelector("#space")',homePanel),'Orbit restored');
  checks.push('Replace and restore Worlds canvas');
 }
 const settings=await channel('Ai Provider',null);
 await call(settings,'rintawa/ai-provider/v1','add-connection',{label:'Local fixture',template:'ollama',config:{baseUrl:origin+'/v1',model:'fixture',requiresApiKey:false,maxOutputTokens:256,temperature:0,thinking:false}});
 await admin('world-sessions.set-active',{worldId:world,active:true});
 narrator=await channel('Narrator');chat=await channel('Chat');character=await channel('Characters');scenes=await channel('Scenes');
 if(process.env.RTWKIT_IMPORT_UI){
  await admin('world-sessions.set-metadata',{worldId:world,title:'Import UI',description:null,cover:null});
  await cdp.openWorld('Import UI');const frame=await eventually(async()=>(await cdp.panelContexts('.narrator-app'))[0],'wizard frame',30000);
  await cdp.waitText('Tavern Character Card',frame);
  assert.ok(await cdp.evaluate(`(()=>{
    const action=document.querySelector('.source-choice .rtw-ai-action');
    action.scrollIntoView({block:'center',behavior:'instant'});
    const {left,top,width,height}=action.getBoundingClientRect();
    const hit=x=>document.elementFromPoint(x,top+height/2);
    return action.contains(hit(left+width/2)) && !!action.querySelector('.rtw-flare');
  })()`,frame),'the story generator shows the same sparkles as analysis and receives pointer events');
  if(process.env.RTWKIT_DROP_COVER)await cdp.evaluate(`(()=>{const send=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(message,...args){if(message?.method==='ui.world-cover.set')return;return send.call(this,message,...args);};})()`,frame);
  assert.equal(await cdp.evaluate(`document.querySelectorAll('input[type=file]').length`,frame),1,'Source exposes only the card picker');
  await cdp.waitText('Choose file (.json, .png)',frame);
  const {backendNodeId}=await cdp.call('DOM.getFrameOwner',{frameId:frame.auxData.frameId});
  const dragCard=async (files,action='drop')=>{
    const {model}=await cdp.call('DOM.getBoxModel',{backendNodeId});
    const point=await cdp.evaluate(`(()=>{
      const zone=document.querySelector('[data-file-drop]');
      zone.scrollIntoView({block:'center',behavior:'instant'});
      const {left,top,width,height}=zone.getBoundingClientRect();
      return {x:left+width/2,y:top+height/2,state:zone.dataset.fileDrop};
    })()`,frame);
    assert.equal(point.state,'idle');
    const dispatch=type=>cdp.call('Input.dispatchDragEvent',{type,x:model.content[0]+point.x,y:model.content[1]+point.y,
      data:{items:[],files,dragOperationsMask:1}});
    await dispatch('dragEnter');
    await dispatch('dragOver');
    await eventually(()=>cdp.evaluate(`(()=>{
      const target=document.querySelector('[data-file-drop="active"]');
      return target && parseFloat(getComputedStyle(target).outlineWidth)>0;
    })()`,frame),'visible card drop highlight');
    await dispatch(action);
  };
  await dragCard([process.env.RTWKIT_IMPORT_UI],'dragCancel');
  await eventually(()=>cdp.evaluate(`!!document.querySelector('[data-file-drop="idle"]')`,frame),'cancelled drag clears highlight');
  await dragCard([process.env.RTWKIT_IMPORT_UI]);
  await cdp.waitText('Analyze card', frame);
  await cdp.click('Narrator', frame);
  try{await eventually(()=>cdp.evaluate(`document.querySelector('#narrator-name')?.value==='Your Wives'`,frame),'UI card selected and editor populated',120000);}catch(e){console.error('WIZARD_BODY',await cdp.body(frame));throw e;}
  const saved=await nc('get-setup');assert.ok(saved.setup.draftRef,'imported UI draft persists');
  if(process.env.RTWKIT_DROP_COVER)await cdp.waitText('The cover update could not be confirmed. Your imported story is saved.',frame);
  else await eventually(async()=>!!(await admin('world-sessions.list-worlds')).find(w=>w.worldId===world).cover,'import cover',30000);
  await cdp.click('Source',frame);await cdp.waitText('Selected story: Your Wives',frame);
  const unsupported=join(root,'invalid.txt');
  await writeFile(unsupported,'not a card');
  for(const files of [[unsupported],[process.env.RTWKIT_IMPORT_UI,process.env.RTWKIT_IMPORT_UI]]){
    await dragCard(files);
    await cdp.waitText('Choose one file in a supported format');
    assert.ok(await cdp.evaluate(`!!document.querySelector('[data-file-drop="idle"]')`,frame));
    await cdp.click('Dismiss notification');
  }
  const previousDocument=await cdp.evaluate('performance.timeOrigin');
  await cdp.call('Page.reload');
  await eventually(async()=>await cdp.evaluate('performance.timeOrigin').catch(()=>previousDocument)!==previousDocument,'new document');
  await cdp.waitShell();rpc=await connect();
  if(!await cdp.evaluate('!!document.querySelector(".world-host")'))await cdp.openWorld('Import UI');
  const reopened=await eventually(async()=>(await cdp.panelContexts('.narrator-app'))[0],'reopened imported story',30000);
  await eventually(()=>cdp.evaluate(`document.querySelector('#narrator-name')?.value==='Your Wives'`,reopened),'saved import restores its editor after reload',30000);
  checks.push('Dropped PNG persists through invalid drops and browser reload');
 } else if(process.env.RTWKIT_IMPORT_CARD){
  const providers=await sources(narrator);const provider=providers.find(row=>JSON.parse(Buffer.from(row.payload,'base64').toString()).value.id==='tavern-v2-v3').provider;
  const bytes=await readFile(process.env.RTWKIT_IMPORT_CARD);const resource=await upload(narrator,bytes,'card.png','image/png');
  const imported=await mutate(narrator,np,'begin-import',{resource,provider});
  assert.ok(imported.draft);
  async function assetBytes(reference){const handle=await rpc(narrator,'asset-store.open-asset',{reference});const parts=[];try{for(;;){const b=Buffer.from(await rpc(narrator,'asset-store.read-asset',{handle,maximumBytes:32768}),'base64');if(!b.length)break;parts.push(b);}}finally{await rpc(narrator,'asset-store.close-asset',{handle});}return Buffer.concat(parts);}
  const story=JSON.parse((await assetBytes(imported.draft)).toString());
  assert.equal(story.openings.length,89);assert.ok(story.openings.some(o=>Number(o.text?.size)>16384));
  const portrait=story.narrator.portrait;assert.ok(portrait);assert.ok((await assetBytes(portrait)).subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
  await admin('world-sessions.set-metadata',{worldId:world,title:'Imported artwork',description:null,cover:portrait});
  assert.deepEqual((await admin('world-sessions.list-worlds')).find(w=>w.worldId===world).cover,portrait);
  await eventually(()=>cdp.evaluate(`Array.from(document.querySelectorAll('.world-cover')).some(img=>img.complete&&img.naturalWidth>0)`),'world rail artwork paints',30000);
  const imageBytes=await assetBytes(portrait);
  const imageUpload=await rpc(narrator,'asset-store.begin-upload',{mediaType:'image/png',name:null,expectedSize:String(imageBytes.length)});
  for(let offset=0;offset<imageBytes.length;offset+=32768)await rpc(narrator,'asset-store.append-upload',{handle:imageUpload,bytes:imageBytes.subarray(offset,offset+32768).toString('base64')});
  const uploaded=await rpc(narrator,'asset-store.finish-upload',{handle:imageUpload});assert.deepEqual(uploaded,portrait);
  const setup=await nc('get-setup');
  const draft={title:'Artwork story',story,player:{revision:'0',name:'Player',description:null,personality:null,portrait:null},openingId:'primary',sceneDescription:'',acceptedLimitations:true};
  const docResource=await upload(narrator,JSON.stringify(draft),'draft.json');const stored=await mutate(narrator,np,'begin-store-document',{resource:docResource});
  await mutate(narrator,np,'begin-save-draft',{expectedRevision:setup.setup.revision,draft:stored.asset});
  const saved=await nc('get-setup');await mutate(narrator,np,'begin-finalize',{expectedRevision:saved.setup.revision,loreCount:story.lore.length});
  await mutate(narrator,np,'begin-finalize',{});
  const roles=await nc('get-roles');assert.deepEqual((await ac('get',{itemId:roles.narratorId})).profile.portrait,portrait);
  await cdp.evaluate(`document.querySelector('[aria-label="Open world Imported artwork"]').click()`);
  await cdp.openPanel('Characters');
  await eventually(async()=>{for(const frame of await cdp.panelContexts('.characters'))if(await cdp.evaluate(`Array.from(document.querySelectorAll('.character-portrait')).some(img=>img.complete&&img.naturalWidth>0)`,frame))return true;return false;},'Character portrait paints',30000);
  checks.push('Real PNG imports all 89 openings, finalizes with portrait; asset upload roundtrip and World/Character images paint');
 } else {
 const initial=await nc('get-setup');assert.equal(initial.setup.phase,'draft');
 const opening=await document('Hello {{player.name}}, I am {{narrator.name}}.');
 const instructions=await document('You are a thoughtful narrator.');
 let draft={...(process.env.RTWKIT_CLASSIC_ONLY==='1'?{}:{narration:'group'}),title:'Native story',story:{narrator:{name:'Guide',description:null,personality:null,portrait:null,promptName:'Guide',instructions,postHistoryInstructions:null,dialogueExamples:null},scenario:null,openings:[{id:'primary',text:opening,groupOnly:false}],lore:[],source:null,report:{unsupported:[]}},player:{revision:'0',name:'Morgan',description:null,personality:null,portrait:null},openingId:'primary',sceneDescription:'A quiet room',acceptedLimitations:false};
 if(process.env.RTWKIT_ENROLLMENT_ONLY==='1'){
  const bytes=Buffer.from(image64,'base64');
  const handle=await rpc(narrator,'asset-store.begin-upload',{mediaType:'image/png',name:null,expectedSize:String(bytes.length)});
  await rpc(narrator,'asset-store.append-upload',{handle,bytes:bytes.toString('base64')});
  draft.player.portrait=await rpc(narrator,'asset-store.finish-upload',{handle});
 }
 if(process.env.RTWKIT_GREETINGS_ONLY==='1'){
  const provider=(await sources(narrator)).find(row=>JSON.parse(Buffer.from(row.payload,'base64').toString()).value.id==='tavern-v2-v3').provider;
  const card={spec:'chara_card_v2',spec_version:'2.0',data:{name:'Guide',description:'A guide.',personality:'Kind',scenario:'A quiet room.',first_mes:'Hello {{user}}, I am {{char}}.',alternate_greetings:['*Guide smiles.* «Welcome, {{user}}!»','“A third greeting.”'],mes_example:''}};
  const resource=await upload(narrator,JSON.stringify(card),'greetings.json','application/json');
  const imported=await mutate(narrator,np,'begin-import',{resource,provider});
  const story=JSON.parse(await readAsset(narrator,imported.draft));
  assert.equal(story.openings.length,3);
  draft={...draft,story,acceptedLimitations:true,openingId:'primary'};
 }
 if(process.env.RTWKIT_EVENTS_ONLY==='1'){
  draft.story.lore.push({revision:'1',name:'Village custom',content:await document('The bell rings at sunset.'),keys:[],secondaryKeys:[],enabled:true,constant:true,selective:false,caseSensitive:false,priority:10,order:1,position:'after-character',scanDepth:8,tokenBudget:256});
 }
 const draftRef=await document(JSON.stringify(draft),'application/json');
 await mutate(narrator,np,'begin-save-draft',{expectedRevision:initial.setup.revision,draft:draftRef});
 const saved=await nc('get-setup');assert.equal(saved.setup.phase,'draft');
 await mutate(narrator,np,'begin-finalize',{expectedRevision:saved.setup.revision,loreCount:draft.story.lore.length});
 assert.equal((await nc('get-setup')).setup.phase,'finalizing');
 const ready=await mutate(narrator,np,'begin-finalize',{});
 assert.equal((await nc('get-setup')).setup.phase,'ready');
 const roles=await nc('get-roles'),conversationId=ready.conversationId;
 assert.equal(roles.narratorId!==roles.playerId,true);
 const characters=await ac('list');assert.deepEqual(new Set(characters.items.map(row=>row.id)),new Set([roles.narratorId,roles.playerId]));
 assert.deepEqual(new Set((await sc('get-context-members',{itemId:conversationId})).items),new Set([roles.narratorId,roles.playerId]));
 const scene=await sc('get-scene',{sceneId:conversationId});assert.equal(scene.scene.title,'Native story');
 const recent=await cc('recent',{conversationId});assert.equal(recent.items.length,1);assert.equal(recent.items[0].message.text,'Hello Morgan, I am Guide.');
 assert.equal(recent.items[0].attribution.actorId,roles.narratorId);
 assert.equal(recent.conversation.participants,undefined);
 checks.push('Custom setup creates exactly Narrator and player Character, one editable Scene and attributed opening');
 if(process.env.RTWKIT_BRANCH_SELECTION_ONLY==='1'){
  const [messageId, entryId] = await cc('allocate', {count:2});
  await mutate(chat,cp,'begin-attributed-append',{
    conversationId,messageId,entryId,expectedConversationRevision:recent.conversation.revision,
    expectedLastEntryId:recent.conversation.lastEntryId,text:'Original message.',attachments:[],
    attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null},
  });
  const parent = await cc('recent', {conversationId});
  const target = parent.items.at(-1);
  const [branchId, alternativeMessageId] = await cc('allocate', {count:2});
  await mutate(chat,np,'begin-fork',{
    sourceConversationId:conversationId, conversationId:branchId, title:parent.conversation.title,
    expectedConversationRevision:parent.conversation.revision, expectedLastEntryId:parent.conversation.lastEntryId,
    targetEntryId:target.entryId, targetMessageId:target.messageId, expectedMessageRevision:target.message.revision,
    action:'edit', replacement:{messageId:alternativeMessageId,text:'Restored alternative text.',attachments:[]},
  });
  const shows = (id, frame) => cdp.evaluate(`document.querySelector('.chat')?.dataset.conversationId === ${JSON.stringify(id)}`, frame);
  await cdp.openWorld('Text Roleplay');
  const initialChat = await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'initial Chat',30000);
  const workspace = await eventually(async()=>(await cdp.panelContexts('.world-stage'))[0],'World layout');
  await cdp.waitText('Original message.',initialChat);
  await cdp.click('Next version',initialChat);
  await eventually(()=>shows(branchId,initialChat),'selected alternate branch');
  await cdp.waitText('Restored alternative text.',initialChat);
  // Layout storage is intentionally cleared while the selected conversation is durable.
  await rpc(chat,'ui.state.set',{state:{}});
  await cdp.click('Worlds',workspace);
  await cdp.waitShell();
  await cdp.openWorld('Text Roleplay');
  const remounted = await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat after opening the world again',30000);
  await eventually(()=>shows(branchId,remounted),'alternate branch restored after reopening');
  await cdp.waitText('Restored alternative text.',remounted);
  await cdp.call('Page.reload');
  await cdp.waitShell();
  const reloaded = await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat after Web UI reload',30000);
  await eventually(()=>shows(branchId,reloaded),'alternate branch restored after reload');
  await cdp.waitText('Restored alternative text.',reloaded);
  checks.push('Selected message branch survives clearing layout, reopening the world and reloading the Web UI');
 }else if(process.env.RTWKIT_CLASSIC_ONLY==='1'){
  assert.equal(roles.narration,'classic');
  const [actor]=await ac('allocate',{count:1});
  await mutate(character,ap,'begin-ensure-profile',{itemId:actor,profile:{revision:'0',name:'Ada',description:null,personality:await document('Guards the garden.'),portrait:null}});
  await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:scene.scene.revision,itemId:actor});
  const memory=await channel('Psychology'),mp='rintawa/memory/v1';
  const cognition=await eventually(async()=> (await call(memory,mp,'get-cognition',{characterId:actor})).state,'NPC enrollment',45000);
  await mutate(memory,mp,'begin-configure-cognition',{characterId:actor,expectedStateRevision:cognition.revision,enabled:true,value:{...cognition.value,goals:['Protect the silver key']}});
  const config=await cc('get-execution');
  async function turn(id,mode){
    const before=await cc('recent',{conversationId:id});
    const [messageId,entryId]=await cc('allocate',{count:2});
    await mutate(chat,cp,'begin-attributed-append',{conversationId:id,messageId,entryId,expectedConversationRevision:before.conversation.revision,expectedLastEntryId:before.conversation.lastEntryId,text:'CASE:'+mode,attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
    const {operation}=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:config.profileId,inputSchema:config.inputSchema,input:{config:config.config,request:{conversationId:id,trigger:{kind:'message',messageId}}}});
    let after=null;
    try{
      const terminal=await eventually(async()=>{
        const result=await call(chat,ep,'status',{operation,after});
        timeline.push(...result.progress);
        after=result.next??after;
        return result.status!=='pending'&&!result.progress.length&&result;
      },'Classic turn',120000);
      assert.equal(terminal.status,'completed',JSON.stringify(terminal));
    }finally{await call(chat,ep,'release',{operation});}
    return (await cc('recent',{conversationId:id})).items.slice(before.items.length+1);
  }
  const replies=await turn(conversationId,'classic');
  assert.deepEqual(replies.map(r=>[r.attribution.actorId,r.message.text]),[[roles.narratorId,'The lights fade.'],[actor,'Hello.'],[roles.narratorId,'The door opens.']]);
  assert.equal(new Set(replies.map(r=>r.messageId)).size,3);
  assert.deepEqual(requests.map(r=>r.directing),[false]);
  assert.ok(JSON.stringify(requests[0].body.messages).includes('Guards the garden.'));
  assert.ok(JSON.stringify(requests[0].body.messages).includes('Protect the silver key'),'NPC cognition reaches the combined request');
  checks.push('One classic generation publishes three separate messages with scene actor identities');
  const [direct]=await cc('allocate',{count:1});
  await mutate(chat,np,'begin-create',{conversationId:direct,title:'Ada',includeNarrator:false,members:[actor]});
  assert.equal((await cc('recent',{conversationId:direct})).items.length,0);
  assert.deepEqual(new Set((await sc('get-context-members',{itemId:direct})).items),new Set([actor,roles.playerId]));
  const solo=await turn(direct,'direct');
  assert.deepEqual(solo.map(r=>[r.attribution.actorId,r.message.text]),[[actor,'Just us.']]);
  assert.equal(requests.length,2);
  assert.ok(!JSON.stringify(requests[1].body.messages).includes('thoughtful narrator'));
  checks.push('A direct conversation starts without a greeting or narrator instructions');
  const [forkId]=await cc('allocate',{count:1});
  const source=solo[0],current=(await cc('recent',{conversationId:direct})).conversation;
  await mutate(chat,np,'begin-fork',{sourceConversationId:direct,conversationId:forkId,title:'Direct branch',expectedConversationRevision:current.revision,expectedLastEntryId:current.lastEntryId,targetEntryId:source.entryId,targetMessageId:source.messageId,expectedMessageRevision:source.message.revision,action:'fork',replacement:null});
  assert.deepEqual(new Set((await sc('get-context-members',{itemId:forkId})).items),new Set([actor,roles.playerId]));
  checks.push('A fork preserves the disabled narrator');
  const native=await nc('get-narrator');
  await mutate(narrator,np,'begin-configure',{expectedRevision:native.profile.revision,expectedWorldRevision:native.world.revision,narration:'group',profile:native.profile,scenario:native.world.scenario});
  assert.equal((await nc('get-roles')).narration,'group');
  assert.deepEqual((await turn(direct,'direct')).map(r=>r.attribution.actorId),[actor]);
  checks.push('Group mode works without an active narrator');
  await cdp.openWorld('Text Roleplay');
  await cdp.openPanel('Chat');
  const liveFrame=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'live Chat frame',30000);
  const workspace=await eventually(async()=>(await cdp.panelContexts('.world-stage'))[0],'World-owned renderer');
  assert.notEqual(workspace.auxData.frameId,liveFrame.auxData.frameId);
  assert.equal(await cdp.evaluate('!!document.querySelector(".world-topbar,.world-sections")'),false);
  const color="document.documentElement.style.getPropertyValue('--rtw-background')";
  assert.ok(await cdp.evaluate(color));
  for(const frame of [workspace,liveFrame])assert.equal(await cdp.evaluate(color,frame),await cdp.evaluate(color));
  checks.push('World UI owns navigation and shares the opted-in palette with its isolated stage');
  await cdp.selectConversation('Native story',liveFrame);
  await eventually(()=>cdp.evaluate('!!document.querySelector(".scene-tool:enabled")',liveFrame),'Scene tool');
  await cdp.openPanel('Scenes');
  const scenePanel=await eventually(async()=>(await cdp.panelContexts('.scenes .scene-cast .orbit-row input:enabled'))[0],'Scene participants',30000);
  assert.ok(await cdp.evaluate(`(()=>{
    const row=[...document.querySelectorAll('.scene-cast .orbit-row')].find(el=>el.innerText.includes('Narrator'));
    const toggle=row?.querySelector('input:checked:enabled');
    if(!toggle)return false;
    toggle.click();return true;
  })()`,scenePanel,true));
  await cdp.click('Save participants',scenePanel);
  await eventually(async()=>!(await sc('get-context-members',{itemId:conversationId})).items.includes(roles.narratorId),'Narrator removed');
  await cdp.openPanel('Scenes');
  await cdp.openPanel('Narrator');
  const panel=await eventually(async()=>(await cdp.panelContexts('[data-narration=classic]:enabled'))[0],'Mode selector',30000);
  assert.equal(await cdp.evaluate("document.querySelector('[data-narration=group]').getAttribute('aria-pressed')",panel),'true');
  await cdp.evaluate("document.querySelector('[data-narration=classic]').click()",panel,true);
  await cdp.click('Save changes',panel);
  await eventually(async()=>(await nc('get-roles')).narration==='classic','Mode saved',30000);
  // Exercise the browser ExecutionClient here, including directed admission and polling.
  await cdp.openPanel('Chat');
  const chatFrame=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat after mode change',30000);
  await cdp.selectConversation('Native story',chatFrame);
  const beforeTurn=(await cc('recent',{conversationId})).items.length;
  await cdp.setInput('textarea[aria-label="Message"]','CASE:direct',chatFrame);
  await cdp.click('Send',chatFrame);
  await cdp.waitText('Just us.',chatFrame);
  const added=(await cc('recent',{conversationId})).items.slice(beforeTurn);
  assert.deepEqual(added.map(r=>[r.attribution.actorId,r.message.text]),[[roles.playerId,'CASE:direct'],[actor,'Just us.']]);
  checks.push('Scene and Narrator UI persist the new cast and mode for the next turn');
  await cdp.click('Worlds',workspace);
  await eventually(()=>cdp.evaluate('!!document.querySelector(".home-topbar")&&!document.querySelector(".world-host")'),'renderer returned Home');
  checks.push('Return to Home unmounts the entire World surface');

 }else if(process.env.RTWKIT_EXPRESSIONS_ONLY==='1'){
  const config=await cc('get-execution');
  assert.equal(config.config.characterExpressions,true);
  const trigger={kind:'continue',expectedRevision:recent.conversation.revision,expectedHead:recent.conversation.lastEntryId};
  const token=randomBytes(32).toString('base64url');
  await call(chat,ep,'begin',{operation:token,profileId:config.profileId,inputSchema:config.inputSchema,
    input:{config:{...config.config,maxOutputs:1},request:{conversationId,trigger}}});
  let after=null;
  try{
   const terminal=await eventually(async()=>{
    const result=await call(chat,ep,'status',{operation:token,after});
    timeline.push(...result.progress);
    after=result.next??after;
    return result.status!=='pending'&&!result.progress.length?result:false;
   },'structured publication',60000);
   assert.equal(terminal.status,'completed',JSON.stringify(terminal));
  }finally{await call(chat,ep,'release',{operation:token});}
  assert.equal(requests.filter(r=>r.mode==='expressions').length,1);
  assert.equal(timeline.some(r=>r.kind==='text'||r.kind==='text-delta'),false);
  const page=await cc('recent',{conversationId});
  assert.equal(page.items.length,2);
  const row=page.items[1];
  assert.equal(row.message.text,'Hello there.');
  assert.equal(row.message.expression,undefined);
  const ref={conversationId,entryId:row.entryId,messageId:row.messageId,expectedRevision:row.message.revision};
  const message=await call(character,cp,'get-message',ref);
  assert.equal(message.text,row.message.text);
  assert.equal(message.attribution.actorId,roles.narratorId);
  assert.deepEqual(message.expression,{emotion:'joy',custom:['ear_twitch']});
  await assert.rejects(call(character,cp,'get-message',{...ref,entryId:recent.items[0].entryId}),/not-found/);
  await assert.rejects(call(character,cp,'get-message',{...ref,expectedRevision:'0'}),/stale-context/);
  checks.push('Structured reply commits once without JSON previews and is readable by an independent view with exact membership');
 }else if(process.env.RTWKIT_EVENTS_ONLY==='1'){
  const source=/instance-id = "([^"]+)"/.exec(composition.split('[[activations]]').find(row=>row.includes('subject = "rintawa.rtwkit.chat"')))[1];
  const recipient=(await ac('allocate',{count:1}))[0];
  await mutate(character,ap,'begin-ensure-profile',{itemId:recipient,profile:{revision:'0',name:'Juniper',description:null,personality:null,portrait:null}});
  await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:scene.scene.revision,itemId:recipient});
  const memory=await channel('Psychology'),mp='rintawa/memory/v1';
  const cognition=await eventually(async()=> (await call(memory,mp,'get-cognition',{characterId:recipient})).state,'NPC enrollment',45000);
  await mutate(memory,mp,'begin-configure-cognition',{characterId:recipient,expectedStateRevision:cognition.revision,enabled:true,value:{...cognition.value,goals:['Repair the orchard gate']}});
  checks.push('Companion joins the scene with a private goal owned by Psychology');
  const events=(op,args)=>call(chat,'rintawa/events/v1',undefined,{op,...args});
  const initiative=(method,args={conversationId})=>call(chat,'rintawa/initiative/v1',method,args);
  const plan={conversationId,recipient,cooldownMs:5000,maxRuns:1};
  const filter={source,types:['minecraft.return'],minImportance:0.7};
  const event={source,recipient,type:'minecraft.return',actor:'Morgan',importance:0.9,payload:{place:'Quartz Village'}};
  const waitFor=phase=>eventually(async()=>{
   const value=await initiative('status');
   assert.equal(value.error,null,JSON.stringify(value));
   return value.phase===phase?value:false;
  },'initiative '+phase,45000);
  await assert.rejects(call(narrator,'rintawa/initiative/v1','arm',{plan:{...plan,event:filter}}),/access-denied/);
  await assert.rejects(events('publish',{event:{...event,source:'fake'}}),/access-denied/);
  await events('subscribe',{...filter,recipient,context:false});
  await initiative('arm',{plan:{...plan,event:filter}});
  await waitFor('waiting');
  assert.equal((await events('publish',{event:{...event,importance:0.2}})).status,'filtered');
  assert.equal((await events('publish',{event})).status,'accepted');
  assert.equal((await events('publish',{event})).status,'merged');
  const page=await events('read',{source,recipient});
  assert.equal(page.items[0].occurrences,2);
  assert.deepEqual((await events('read',{source,recipient,after:page.cursor})).items,[]);
  assert.equal((await waitFor('stopped')).completed,1);
  const entries=(await cc('recent',{conversationId})).items;
  assert.equal(entries.length,2);
  assert.equal(entries.at(-1).attribution.actorId,recipient);
  assert.equal(requests.length,1);
  const prompt=JSON.stringify(requests[0].body.messages);
  for(const fact of ['Juniper','Quartz Village','Repair the orchard gate','The bell rings at sunset','Take the initiative'])assert.ok(prompt.includes(fact),fact);
  checks.push('Minecraft event reaches the intended speaker once, with independent cursor and ACL checks');
  const timer={minMs:5000,maxMs:6000};
  await initiative('arm',{plan:{...plan,timer}});
  const start=Date.now();
  assert.equal((await waitFor('stopped')).completed,1);
  assert.ok(Date.now()-start>=4800);
  assert.equal(requests.length,2);
  assert.doesNotMatch(JSON.stringify(requests[1].body.messages),/Quartz Village/);
  assert.equal((await cc('recent',{conversationId})).items.length,3);
  await initiative('arm',{plan:{...plan,timer}});
  await initiative('disarm');
  await waitFor('stopped');
  await pause(6200);
  assert.equal(requests.length,2);
  checks.push('Desktop companion starts a timed conversation and disarming prevents a second start');
 }else if(process.env.RTWKIT_PRESET_WINDOW_ONLY==='1'){
  const point='rintawa/ai-provider/v1';
  const preset=await call(settings,point,'add-preset',{preset:{name:'Window test',contextTokens:1000000,responseTokens:8192,stream:process.env.RTWKIT_PRESET_JSON!=='1',samplers:{temperature:1,top_p:.95},stops:[],prompts:[{identifier:'tone',role:'system',content:'Speak with patience.'}],order:[{characterId:100001,entries:[{identifier:'tone',enabled:true}]}]}});
  await call(settings,point,'set-active-preset',{expected:preset,expectedActivePresetId:null});
  let conversation=recent.conversation;
  const historyCount=process.env.RTWKIT_PRESET_NEAR_MILLION==='1'?248:72;
  for(let i=0;i<historyCount;i++){
   const [messageId,entryId]=await cc('allocate',{count:2});
   const text='history-'+i+' '+ 'story '.repeat(2500)+(i===historyCount-1?' CASE:preset-window':'');
   await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId,entryId,expectedConversationRevision:conversation.revision,expectedLastEntryId:conversation.lastEntryId,text,attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
   conversation={revision:String(BigInt(conversation.revision)+1n),lastEntryId:entryId};
  }
  const configuration=await cc('get-execution');
  const operation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:{...configuration.config,maxOutputs:1},request:{conversationId,trigger:{kind:'continue',expectedRevision:conversation.revision,expectedHead:conversation.lastEntryId}}}});
  let after=null,terminal;
  try{
   terminal=await eventually(async()=>{
    const value=await call(chat,ep,'status',{operation:operation.operation,after});
    timeline.push(...value.progress);after=value.next??after;
    return value.status!=='pending'&&!value.progress.length?value:false;
   },'large context generation',150000);
  }finally{await call(chat,ep,'release',{operation:operation.operation}).catch(()=>{});}
  assert.equal(terminal.status,'completed',JSON.stringify(terminal));
  const output=requests.find(r=>r.mode==='preset-window'&&!r.directing)?.body;
  assert.ok(output?.messages.some(m=>m.content==='Speak with patience.'));
  assert.ok(output.messages.some(m=>m.content.includes('history-0 ')));
  assert.ok(output.messages.some(m=>m.content.includes('history-'+(historyCount-1)+' ')));
  assert.ok(Buffer.byteLength(JSON.stringify(output))>historyCount*14999);
  const estimation=timeline.find(row=>row.value?.receipt?.context)?.value.receipt.context;
  assert.ok(estimation?.inputEstimate>historyCount*3740);
  console.log('SUBMITTED_CONTEXT',estimation.inputEstimate,'tokens estimated;',Buffer.byteLength(JSON.stringify(output)),'HTTP bytes');
  assert.ok((await cc('recent',{conversationId})).items.at(-1)?.message.text.length>32000);
  assert.ok(timeline.some(row=>row.value?.receipt?.usage?.input_tokens===277777));
  const meter=await call(chat,'rintawa/inference/context/v1','context-meter');
  assert.deepEqual([meter.contextTokens,meter.responseTokens],[1000000,8192]);
  checks.push('1M preset sent more than 1 MiB of paged history, ordered prompt and 8192 output reserve; Chat received the provider receipt and published the long reply');
 }else if(process.env.RTWKIT_GREETINGS_ONLY==='1'){
  await admin('world-sessions.set-metadata',{worldId:world,title:'Greeting selection',description:null,cover:null});
  await cdp.openWorld('Greeting selection');await cdp.openPanel('Chat');
  let frame;
  await eventually(async()=>{try{frame=(await cdp.panelContexts('.chat'))[0];if(!frame)return false;if(!await cdp.evaluate('!!document.querySelector(".conversation.selected")',frame))await cdp.selectConversation('Native story',frame);return (await cdp.body(frame)).includes('Greeting 1 / 3');}catch{return false}},'first imported greeting selector',60000);
  await cdp.click('Next greeting',frame);
  await eventually(()=>cdp.evaluate('document.querySelector(".opening-controls")?.textContent.includes("Greeting 2 / 3")&&document.querySelector(".message-markdown .rtw-dialogue")?.textContent.includes("Welcome, Morgan")&&!!document.querySelector(".message-markdown em")',frame),'switch to alternate with roleplay colors',30000);
  const switched=await cc('recent',{conversationId});assert.equal(switched.items.length,1);assert.notEqual(switched.items[0].messageId,recent.items[0].messageId);
  await cdp.click('Previous greeting',frame);await cdp.waitText('Greeting 1 / 3',frame);
  checks.push('Imported alternate greetings switch in the same unstarted chat with colored speech and italics');
  await cdp.openConversationDialog(frame);await cdp.setInput('#new-title','Another greeting chat',frame);
  await cdp.evaluate(`document.querySelector('dialog:modal button.primary').click()`,frame,true);
  const newChat=await eventually(async()=>{const rows=await cc('list');return rows.items.find(row=>row.conversation.title==='Another greeting chat')},'new chat created',30000);
  await eventually(()=>cdp.evaluate('document.querySelector(".chat-heading h2")?.textContent==="Another greeting chat"&&document.querySelector(".opening-controls")?.textContent.includes("Greeting 1 / 3")',frame),'new chat starts with default greeting',30000);
  await cdp.click('Next greeting',frame);await cdp.waitText('Greeting 2 / 3',frame);
  const before=await cc('recent',{conversationId:newChat.id}),head=before.items[0];
  const ids=await cc('allocate',{count:2});
  await mutate(chat,cp,'begin-attributed-append',{conversationId:newChat.id,messageId:ids[0],entryId:ids[1],expectedConversationRevision:before.conversation.revision,expectedLastEntryId:before.conversation.lastEntryId,text:'Started now.',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
  await eventually(()=>cdp.evaluate('document.body.innerText.includes("Started now.")&&!document.querySelector(".opening-controls")',frame),'greeting selector hides after first user turn',30000);
  const after=await cc('recent',{conversationId:newChat.id});assert.equal(after.items.length,2);assert.equal(after.items[0].messageId,head.messageId);
  assert.equal((await cc('get-opening',{conversationId:newChat.id})).opening,null);
  const rejected=await call(chat,np,'begin-select-opening',{conversationId:newChat.id,expectedConversationRevision:after.conversation.revision,expectedLastEntryId:after.conversation.lastEntryId,openingId:'primary'});
  try{const result=await eventually(async()=>{const r=await call(chat,np,'status',{operation:rejected.operation});return r.status==='pending'?false:r},'started chat rejects opening selection');assert.equal(result.status,'failed');}finally{await call(chat,np,'release',{operation:rejected.operation}).catch(()=>{});}
  checks.push('New chat receives greeting automatically; started chat hides controls and rejects selection');
 }else if(process.env.RTWKIT_ATTACHMENTS_ONLY==='1'){
  await admin('world-sessions.set-metadata',{worldId:world,title:'Markdown attachments',description:null,cover:null});
  await cdp.openWorld('Markdown attachments');await cdp.openPanel('Chat');
  let frame;
  await eventually(async()=>{
    try {
      frame=(await cdp.panelContexts('.chat'))[0];
      if(!frame)return false;
      if(!await cdp.evaluate('!!document.querySelector(".conversation.selected")',frame))await cdp.selectConversation('Native story',frame);
      return (await cdp.body(frame)).includes('Hello Morgan, I am Guide.');
    }catch{return false;}
  },'stable visible Chat conversation',60000);
  console.log('ATTACHMENTS_UI_READY');
  if(process.env.RTWKIT_TEMPLATE_FILE==='MessageViewAcceptance.rtw'){
    await cdp.click('Chat settings',frame);
    await selectRenderer(frame,'Test timeline');
    await cdp.click('Chat settings',frame);
    const reader=await eventually(async()=>(await cdp.panelContexts('[data-renderer=timeline]'))[0],'isolated timeline');
    assert.equal(await cdp.evaluate('JSON.parse(document.querySelector("main").textContent).conversationId',reader),conversationId);
    assert.ok(await cdp.evaluate('!!document.querySelector(".composer textarea")&&!document.querySelector(".transcript")',frame));
    await cdp.click('Chat settings',frame);
    await selectRenderer(frame,'Standard');
    await cdp.click('Chat settings',frame);
    await cdp.waitText('Hello Morgan, I am Guide.',frame);
    checks.push('Replace and restore transcript while keeping the composer and conversation');
    await cdp.click('Actions for message 1',frame);
    await cdp.waitText('Message inspector',frame);
    assert.equal((await cdp.panelContexts('.message-view-fixture')).length,0);
    await cdp.click('Message inspector',frame);
    const inspector=await eventually(async()=>(await cdp.panelContexts('.message-view-fixture'))[0],'message inspector opens');
    const result=await eventually(()=>cdp.evaluate('window.__messageFixture?.message && {text:window.__messageFixture.message.text,state:window.__messageFixture.context}',inspector),'inspector reads the clicked message');
    assert.equal(result.text,'Hello Morgan, I am Guide.');
    assert.equal(result.state.action,'inspector');
    assert.equal(result.state.conversationId,conversationId);
    await cdp.click('Close Message inspector',frame);
    await eventually(async()=>!(await cdp.panelContexts('.message-view-fixture')).length,'message inspector closes');
    checks.push('Message view mounts only on demand and reads the correct entry through the selected Chat');
  }
  await cdp.evaluate(`(()=>{const input=document.querySelector('.composer input[type=file]'),transfer=new DataTransfer();transfer.items.add(new File(['attachment content'],'notes.txt',{type:'text/plain'}));transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(image64)}),c=>c.charCodeAt(0))],'art.png',{type:'image/png'}));transfer.items.add(new File(['invalid PNG'],'broken.png',{type:'image/png'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`,frame,true);
  await eventually(()=>cdp.evaluate('document.querySelectorAll(".composer-area .attachment").length===3 && !document.querySelector(".composer-area progress")',frame),'three uploaded files',30000);
  await cdp.click('Send',frame);
  const saved=await eventually(async()=>{const value=await cc('recent',{conversationId});return value.items.length===2&&value;},'attachment-only message committed',30000);
  const original=saved.items.at(-1),files=original.message.attachments;
  assert.equal(original.message.text,'');assert.equal(files.length,3);
  assert.equal(await readAsset(chat,files[0].reference),'attachment content');
  assert.equal(requests.length,0,'attachment-only send does not invoke inference');
  await eventually(()=>cdp.evaluate(`Array.from(document.querySelectorAll('.transcript .attachment-info')).some(e=>e.textContent.includes('broken.png')&&e.textContent.includes('Image unavailable')&&e.querySelector('button')?.textContent==='Download')`,frame),'failed image remains downloadable',30000);
  checks.push('An unpreviewable attached image keeps a download action without adding controls to normal images');

  const ids=await cc('allocate',{count:2});
  const text='# Markdown heading\n\n**bold** and *italic* «spoken text»\n\n| Name | Value |\n| --- | --- |\n| A | B |\n\n![art](attachment:'+files[1].id+')\n\n![remote]('+origin+'/chat-fixture.png)\n\n![remote video]('+origin+'/chat-fixture.webm)\n\n![missing]('+origin+'/chat-missing.png)\n\n*The Claymore Manor library remains undisturbed,';
  await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:saved.conversation.revision,expectedLastEntryId:saved.conversation.lastEntryId,text,attachments:[files[1]],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
  await eventually(()=>cdp.evaluate('!!document.querySelector(".message-markdown h1") && !!document.querySelector(".message-markdown table") && !!document.querySelector(".message-markdown strong")',frame),'semantic Markdown in real Chat',30000);
  await eventually(()=>cdp.evaluate(`[...document.querySelectorAll('.message-markdown em')].some(node=>node.textContent==='The Claymore Manor library remains undisturbed,')`,frame),'saved incomplete emphasis renders',30000);
  await eventually(()=>cdp.evaluate(`Array.from(document.querySelectorAll('.message-markdown > p img')).some(img=>img.alt==='art'&&img.complete&&img.naturalWidth>0)`,frame),'inline image paints',30000);
  await eventually(()=>cdp.evaluate(`Array.from(document.querySelectorAll('.message-markdown > p img')).some(img=>img.alt==='remote'&&img.complete&&img.naturalWidth>0)`,frame),'authorized remote image paints',30000);
  assert.equal(remoteImageRequests,1);
  await eventually(()=>cdp.evaluate(`Array.from(document.querySelectorAll('.attachment-status')).some(e=>e.textContent.includes('remote video')&&e.textContent.includes('Loading media'))`,frame),'styled remote video loading state',30000);
  await eventually(()=>remoteVideoResponse,'remote video request received',30000);remoteVideoResponse();
  await eventually(()=>cdp.evaluate(`document.querySelector('video[aria-label="remote video"]')?.readyState>=1`,frame),'remote WebM metadata loaded',30000);
  await cdp.evaluate(`document.querySelector('video[aria-label="remote video"]').play()`,frame,true);
  await eventually(()=>cdp.evaluate(`document.querySelector('video[aria-label="remote video"]')?.currentTime>0`,frame),'remote WebM playback',10000);
  await eventually(()=>cdp.evaluate(`Array.from(document.querySelectorAll('.attachment-status')).some(e=>e.textContent.includes('missing')&&e.textContent.includes('Media unavailable')&&getComputedStyle(e).fontStyle==='italic')`,frame),'styled missing-media note',30000);
  // Opening cached media transfers its immutable blob over the bound panel port.
  await cdp.evaluate("document.querySelector('img[alt=remote]').click()",frame,true);
  await eventually(()=>cdp.evaluate("document.querySelector('.image-viewer-popup:modal img')?.getBoundingClientRect().width>0"),'root image viewer opens remote media',10000);
  const center=await cdp.evaluate("(()=>{const r=document.querySelector('.image-viewer-stage img').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  const translation=()=>cdp.evaluate("(()=>{const m=new DOMMatrix(getComputedStyle(document.querySelector('.image-viewer-stage img')).transform);return [m.e,m.f]})()");
  await pause(100);
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...center,button:'left',buttons:1,clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:center.x+30,y:center.y+25,button:'left',buttons:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:center.x+30,y:center.y+25,button:'left',buttons:0,clickCount:1});
  assert.deepEqual(await translation(),[0,0],'fitted image cannot pan');
  await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:2});
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...center,button:'left',buttons:1,clickCount:1,modifiers:2});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:center.x+80,y:center.y-60,button:'left',buttons:1,modifiers:2});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:center.x+80,y:center.y-60,button:'left',buttons:0,clickCount:1,modifiers:2});
  await eventually(async()=>{const [x,y]=await translation();return Math.abs(x-80)<1&&Math.abs(y+60)<1;},'Ctrl+LMB freely pans even a fitted image');
  await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:0});
  await eventually(async()=>{const [x,y]=await translation();return x===0&&y===0;},'fitted Ctrl drag springs back on release');

  const zoomScale=()=>cdp.evaluate("new DOMMatrix(getComputedStyle(document.querySelector('.image-viewer-stage img')).transform).a");
  await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:2});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',x:center.x+100,y:center.y-100,deltaX:0,deltaY:-400,modifiers:2});
  await eventually(async()=>{const [x,y]=await translation();return x<-50&&y>50;},'held Ctrl allows corner zoom outside normal bounds');
  const inspectionScale=await zoomScale(),inspectionOffset=await translation();
  const inspectionBounds=await cdp.evaluate(`(()=>{const stage=document.querySelector('.image-viewer-stage'),image=stage.querySelector('img'),scale=new DOMMatrix(getComputedStyle(image).transform).a;return [Math.max(0,(parseFloat(image.style.width)*scale-stage.clientWidth)/2),Math.max(0,(parseFloat(image.style.height)*scale-stage.clientHeight)/2)]})()`);
  const expectedOffset=inspectionOffset.map((offset,i)=>Math.max(-inspectionBounds[i],Math.min(inspectionBounds[i],offset)));
  assert.notDeepEqual(inspectionOffset,expectedOffset,'Ctrl inspection must exceed at least one bound');
  await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Control',code:'ControlLeft',windowsVirtualKeyCode:17,modifiers:0});
  await pause(250);
  console.log('CTRL_INSPECTION',JSON.stringify({inspectionOffset,inspectionBounds,expectedOffset,after:await translation()}));
  await eventually(async()=>{const after=await translation();return after.every((offset,i)=>Math.abs(offset-expectedOffset[i])<.1);},'release Ctrl springs back within bounds');
  assert.equal(await zoomScale(),inspectionScale,'spring back keeps zoom level');
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',...center,deltaX:0,deltaY:400});
  await eventually(async()=>Math.abs(await zoomScale()-1)<.00001,'return to initial scale');

  await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',...center,deltaX:0,deltaY:-1800});
  await eventually(()=>cdp.evaluate("document.querySelector('.image-viewer-stage img').style.transform.includes('scale(1)')===false"),'wheel zoom');
  const beforePan=await translation();
  await pause(150);
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...center,button:'middle',buttons:4,clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:center.x+50,y:center.y+30,button:'middle',buttons:4});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:center.x+50,y:center.y+30,button:'middle',buttons:0,clickCount:1});
  await eventually(async()=>{const after=await translation();return Math.abs(after[0]-beforePan[0]-50)<1&&Math.abs(after[1]-beforePan[1]-30)<1;},'middle button pan');
  const panned=await translation(),actualCenter=await cdp.evaluate("(()=>{const r=document.querySelector('.image-viewer-stage img').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...actualCenter,button:'left',buttons:1,clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:actualCenter.x+20,y:actualCenter.y+20,button:'left',buttons:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:actualCenter.x+20,y:actualCenter.y+20,button:'left',buttons:0,clickCount:1});
  await eventually(async()=>{const after=await translation();return Math.abs(after[0]-panned[0]-20)<1&&Math.abs(after[1]-panned[1]-20)<1;},'left button pan');
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',...center,deltaX:0,deltaY:1800});
  await eventually(async()=>{const after=await translation();return after[0]===0&&after[1]===0;},'wheel zoom out recenters image');

  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x:center.x+50,y:center.y+30,button:'right',clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:center.x+50,y:center.y+30,button:'right',clickCount:1});
  await eventually(()=>cdp.evaluate("document.querySelector('.image-viewer-menu')?.innerText.includes('Copy Image Link')"),'remote image context menu');
  assert.equal(await cdp.evaluate("document.querySelector('.image-viewer-menu').innerText.includes('Reset zoom')"),false);
  await cdp.call('Browser.grantPermissions',{origin:new URL(launch).origin,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
  await cdp.click('Copy Image Link');
  assert.equal(await cdp.evaluate('navigator.clipboard.readText()',undefined,true),origin+'/chat-fixture.png');
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x:center.x+50,y:center.y+30,button:'right',clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:center.x+50,y:center.y+30,button:'right',clickCount:1});
  await cdp.click('Copy Image');
  await eventually(()=>cdp.evaluate("navigator.clipboard.read().then(items=>items.some(item=>item.types.includes('image/png')))",undefined,true),'image copied to clipboard');
  await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await eventually(()=>cdp.evaluate("!document.querySelector('.image-viewer-popup')"),'Escape closes viewer');
  await cdp.evaluate("document.querySelector('img[alt=art]').click()",frame,true);
  await eventually(()=>cdp.evaluate("document.querySelector('.image-viewer-popup:modal img')?.naturalWidth>0"),'local attachment preview');
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x:10,y:10,button:'right',clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:10,y:10,button:'right',clickCount:1});
  await eventually(()=>cdp.evaluate("!!document.querySelector('.image-viewer-menu')"),'local image context menu');
  assert.equal(await cdp.evaluate("document.querySelector('.image-viewer-menu').innerText.includes('Copy Image Link')"),false);
  const viewerDownloads=join(root,'viewer-downloads');
  await cdp.call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:viewerDownloads});
  await cdp.click('Download image');
  await eventually(async()=>{try{return(await readFile(join(viewerDownloads,'art.png'))).equals(Buffer.from(image64,'base64'));}catch{return false;}},'original image downloaded');
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x:10,y:10,button:'left',clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:10,y:10,button:'left',clickCount:1});
  await eventually(()=>cdp.evaluate("!document.querySelector('.image-viewer-popup')"),'outside click closes viewer');
  assert.equal(remoteImageRequests,1);
  checks.push('Root image viewer uses cached bytes, wheel zoom, Ctrl corner zoom/free drag and spring back, bounded left/middle drag, clipboard image/link, original download, Escape and outside click');
  if(process.env.RTWKIT_TEMPLATE_FILE==='MessageViewAcceptance.rtw'){
    await cdp.evaluate("document.querySelector('img[alt=art]').click()",frame,true);
    await eventually(()=>cdp.evaluate("document.querySelector('.image-viewer-popup:modal img')?.getBoundingClientRect().width>0"),'contributed action viewer');
    await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x:10,y:10,button:'right',clickCount:1});
    await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:10,y:10,button:'right',clickCount:1});
    await eventually(()=>cdp.evaluate("document.querySelector('.image-viewer-menu')?.innerText.includes('Set as background (fixture)')"),'independent contribution discovered');
    await cdp.click('Set as background (fixture)');
    const inspector=await eventually(async()=>(await cdp.panelContexts('.message-view-fixture'))[0],'contribution view opens');
    const context=await eventually(()=>cdp.evaluate('window.__imageFixture',inspector),'contribution receives image context');
    assert.deepEqual(context,{...files[1].reference,action:'set-background'});
    assert.equal(await cdp.evaluate("!document.querySelector('.image-viewer-popup')"),true);
    await cdp.openPanel('Chat');
    frame=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'return to Chat');
    checks.push('Independent declarative image action opens its exact view with contextual AssetRef and no added permission');
  }
  const firstVideoUrl=await cdp.evaluate(`document.querySelector('video[aria-label="remote video"]').src`,frame);
  checks.push('Native remote video plays from a Blob URL, loading and failure use styled status notes');
  checks.push('Real picker uploads multiple immutable assets; attachment-only messages and semantic Markdown render without inference');
  const beforeEdit=await cc('recent',{conversationId}),target=beforeEdit.items.at(-1),newIds=await cc('allocate',{count:2});
  await mutate(chat,np,'begin-fork',{sourceConversationId:conversationId,conversationId:newIds[0],title:'Edited attachments',expectedConversationRevision:beforeEdit.conversation.revision,expectedLastEntryId:beforeEdit.conversation.lastEntryId,targetEntryId:target.entryId,targetMessageId:target.messageId,expectedMessageRevision:target.message.revision,action:'edit',replacement:{messageId:newIds[1],text:'',attachments:[files[0]]}});
  assert.deepEqual((await cc('recent',{conversationId:newIds[0]})).items.at(-1).message.attachments,[files[0]]);
  assert.deepEqual((await cc('recent',{conversationId})).items.at(-1).message.attachments,[files[1]]);
  checks.push('Fork edit replaces attachment snapshot without mutating original');
  // Edits can only be selected on the message, not as another chat.
  await cdp.click('Next version',frame);
  await eventually(()=>cdp.evaluate(`document.querySelector('.version-controls span')?.textContent==='2 / 2'&&!document.querySelector('.message-markdown video')`,frame),'edited message without the original video');
  await cdp.click('Previous version',frame);
  await eventually(()=>cdp.evaluate(`document.querySelector('video[aria-label="remote video"]')?.src===${JSON.stringify(firstVideoUrl)}`,frame),'same cached video object URL across chat switching',30000);
  assert.equal(remoteVideoRequests,1);
  checks.push('Reopening a conversation reuses the decoded video Blob, not only the disk reference');
  const downloadDir=join(root,'downloads');
  await cdp.call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloadDir});
  // The headless test uses the browser's normal download path rather than a native file picker.
  await cdp.evaluate('window.showSaveFilePicker=undefined;window.confirm=()=>true');
  await eventually(()=>cdp.evaluate('(()=>{const button=Array.from(document.querySelectorAll(".message-markdown .attachment")).find(a=>a.textContent.includes("notes.txt"))?.querySelector("button");if(!button)return false;button.click();return true;})()',frame,true),'download attachment');
  await eventually(async()=>{try{return (await readFile(join(downloadDir,'notes.txt'),'utf8'))==='attachment content'}catch{return false}},'root-mediated file download',30000);
  checks.push('User download saves exact file bytes through authorized root bridge');
  await cdp.setInput('textarea[aria-label="Message"]','CASE:markdown-stream Send formatted reply.',frame);
  await cdp.click('Send',frame);
  await eventually(()=>cdp.evaluate('document.querySelector(".reply-preview .message-markdown strong")?.textContent==="Live bold"',frame),'live semantic Markdown',60000);
  await eventually(()=>cdp.evaluate(`document.querySelector('.reply-preview img[alt="cached stream"]')?.naturalWidth>0`,frame),'cached remote image renders before reply completion',30000);
  assert.equal(remoteImageRequests,1,'streaming cached media does not access HTTP');
  emit(held.get('markdown-stream'),'**\n\nThe *guide* said «Welcome».\n\n- streamed item',true);held.delete('markdown-stream');
  await eventually(()=>cdp.evaluate('!document.querySelector(".reply-preview")&&Array.from(document.querySelectorAll(".message-markdown li")).some(e=>e.textContent==="streamed item")',frame),'canonical formatted reply replaces streaming preview',60000);
  assert.equal(remoteImageRequests,1,'unrelated stream updates do not re-fetch cached images');
  checks.push('Streaming Markdown and cached images render before completion and transition to the same saved response');
  const roleplayColors=[];
  for(const mode of ['light','dark']){
   await cdp.click('Worlds');
   await cdp.manageSection('Appearance');
   const appearance=await eventually(async()=>(await cdp.panelContexts('.appearance #settings-theme'))[0],'appearance panel',30000);
   await cdp.evaluate(`(()=>{const e=document.querySelector('#settings-theme');e.value=${JSON.stringify(mode)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`,appearance);
   await eventually(()=>cdp.evaluate(`document.documentElement.style.colorScheme===${JSON.stringify(mode)}`),'shell theme',30000);
   await cdp.click('Worlds');
   await cdp.openWorld('Markdown attachments');
   await cdp.openPanel('Chat');
   frame=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'visible themed Chat',30000);
   await eventually(()=>cdp.evaluate(`document.documentElement.style.colorScheme===${JSON.stringify(mode)}&&!!document.querySelector('.message-markdown li')`,frame),'formatted Chat at selected theme',30000);
   const colors=await cdp.evaluate(`(()=>{const em=document.querySelector('.message:not([data-role=user]) .message-markdown em'),prose=em.closest('p'),speech=prose.querySelector('.rtw-dialogue');const token=name=>{const probe=document.createElement('span');probe.style.color='var('+name+')';prose.append(probe);const color=getComputedStyle(probe).color;probe.remove();return color;};return {plain:getComputedStyle(prose).color,italic:getComputedStyle(em).color,speech:getComputedStyle(speech).color,expectedItalic:token('--rtw-roleplay-emphasis'),expectedSpeech:token('--rtw-roleplay-dialogue')};})()`,frame);
   // Authored user bubbles use on-primary on a solid primary background.
   assert.ok(await cdp.evaluate(`(()=>{
     const bubble=document.querySelector('.message[data-role=user] .message-markdown em').closest('.message-body');
     const probe=document.createElement('span');probe.style.color='var(--rtw-on-accent)';bubble.append(probe);
     const ink=getComputedStyle(probe).color;probe.remove();
     return ['em','.rtw-dialogue'].every(selector=>getComputedStyle(bubble.querySelector(selector)).color===ink);
   })()`,frame));
   assert.equal(colors.italic,colors.expectedItalic);assert.equal(colors.speech,colors.expectedSpeech);assert.equal(new Set([colors.plain,colors.italic,colors.speech]).size,3);
   roleplayColors.push({mode,...colors});
   const shot=await cdp.call('Page.captureScreenshot',{format:'png'});await writeFile(join(root,mode+'-markdown.png'),Buffer.from(shot.data,'base64'));
  }
  assert.notEqual(roleplayColors[0].italic,roleplayColors[1].italic);assert.notEqual(roleplayColors[0].speech,roleplayColors[1].speech);await writeFile(join(root,'roleplay-colors.json'),JSON.stringify(roleplayColors,null,2));
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:430,height:720,deviceScaleFactor:1,mobile:false});
  await eventually(()=>cdp.evaluate('innerWidth<=430',frame),'narrow Chat viewport',10000);
  if(await cdp.evaluate('!!document.querySelector(".chat-drawer.right[open]")',frame))await cdp.click('Close',frame);
  await eventually(()=>cdp.evaluate('(()=>{const t=document.querySelector(".transcript");return t&&t.clientWidth>0&&t.scrollWidth<=t.clientWidth+1})()',frame),'no horizontal transcript overflow at narrow width',10000);
  const narrow=await cdp.call('Page.captureScreenshot',{format:'png'});await writeFile(join(root,'narrow-markdown.png'),Buffer.from(narrow.data,'base64'));
  await cdp.call('Emulation.clearDeviceMetricsOverride');
  checks.push('Markdown renders in both themes without horizontal overflow in a narrow window');
  if(process.env.RTWKIT_TEMPLATE_FILE==='MessageViewAcceptance.rtw'){
    await cdp.openSettings();
    await cdp.manageSection('AI models');
    const provider=await eventually(async()=>(await cdp.panelContexts('.ai-settings'))[0],'AI provider settings');
    await cdp.click('Add provider',provider);
    await eventually(()=>cdp.evaluate("document.querySelector('.ai-provider-row img[data-image-preview]')?.complete",provider),'provider icon loaded');
    await cdp.evaluate("document.querySelector('.ai-provider-row img[data-image-preview]').click()",provider,true);
    await eventually(()=>cdp.evaluate("(()=>{const i=document.querySelector('.image-viewer-popup:modal img');return i&&Math.max(i.naturalWidth,i.naturalHeight)===512})()"),'provider logo raster preview');
    await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await eventually(()=>cdp.evaluate("!document.querySelector('.image-viewer-popup')"),'provider preview closes');
    assert.equal(await cdp.evaluate("!!document.querySelector('dialog:modal .ai-provider-row')",provider),true,'clicking icon did not select provider');
    await cdp.click('Close dialog',provider);
    await cdp.click('Worlds');
    checks.push('AI provider icon opens root preview from sandboxed picker without selecting provider');
    await cdp.click('New World');await cdp.chooseTemplate('blank');
    await eventually(()=>cdp.evaluate("!!document.querySelector('dialog:modal input[accept*=\"image/png\"]')"),'world creation cover input');
    await cdp.evaluate(`(()=>{const input=document.querySelector('dialog:modal input[accept*="image/png"]'),transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(image64)}),c=>c.charCodeAt(0))],'cover.png',{type:'image/png'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`,undefined,true);
    await eventually(()=>cdp.evaluate("document.querySelector('.world-cover-preview img')?.naturalWidth>0"),'world cover preview');
    await cdp.evaluate("document.querySelector('.world-cover-preview').click()",undefined,true);
    await eventually(()=>cdp.evaluate("document.querySelector('.image-viewer-popup:modal img')?.naturalWidth>0"),'world creation cover viewer');
    await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await eventually(()=>cdp.evaluate("!document.querySelector('.image-viewer-popup')&&!!document.querySelector('dialog:modal #world-name')"),'return to world creation form');
    await cdp.click('Cancel');
    checks.push('Unsaved world cover opens the same viewer over the creation form without uploading');

  }
  await admin('world-sessions.set-active',{worldId:world,active:false});
  await eventually(async()=>!(await admin('ui.list')).some(row=>row.worldId===world),'World stopped',30000);
  await admin('world-sessions.set-active',{worldId:world,active:true});
  channels.delete(String(world)+'Chat');
  await channel('Chat',world);
  const cachedBytes=await cdp.evaluate(`(async()=>{
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('rintawa-ui-cache');
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    try{
      const read=db.transaction('bodies').objectStore('bodies').getAll();
      const blobs=await new Promise((resolve,reject)=>{read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error)});
      return Promise.all(blobs.map(async b=>[b.type,b.size,Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await b.arrayBuffer()))).join('.')]));
    }finally{db.close()}
  })()`,undefined,true);
  const hash=Array.from(await crypto.subtle.digest('SHA-256',remoteImage).then(b=>new Uint8Array(b))).join('.');
  assert.ok(cachedBytes.some(([type,size,h])=>type==='image/png'&&size===remoteImage.length&&h===hash));
  assert.ok(cachedBytes.some(([type])=>type==='video/webm'));
  assert.equal(remoteImageRequests,1);assert.equal(remoteVideoRequests,1);
  checks.push('Remote media stays in the browser cache across World restart, separate from exportable attachments');
  await admin('world-sessions.set-active',{worldId:world,active:false});
  await eventually(async()=>!(await admin('ui.list')).some(row=>row.worldId===world),'World stopped after cache check',30000);
  const exported=join(root,'AttachmentExport.rtw');cli('world-export',world,exported);
  const digest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',exported))[1];
  const restored=/^world = (.+)$/m.exec(cli('world-create','--template',digest,'--approve-runtime-permissions'))[1];
  await admin('world-sessions.set-active',{worldId:restored,active:true});
  const restoredChat=await channel('Chat',restored),restoredNarrator=await channel('Narrator',restored);
  const restoredNative=await call(restoredNarrator,np,'get-narrator');
  const restoredRows=await call(restoredChat,cp,'recent',{conversationId:restoredNative.world.initialContextId});
  assert.deepEqual(restoredRows.items[1].message.attachments,files);
  assert.equal(await readAsset(restoredChat,files[0].reference),'attachment content');
  checks.push('Export and reopen preserve attachment identity and content through portable AssetRefs');
 }else if(process.env.RTWKIT_ENROLLMENT_ONLY==='1'){
  // Use committed Character/Scenes owner operations through real browser RPC.
  // No Psychology panel is opened or setup action requested; its mounted owner
  // channel below is read-only inspection until the explicit preservation test.
  const actor=(await ac('allocate',{count:1}))[0];
  await mutate(character,ap,'begin-ensure-profile',{itemId:actor,profile:{revision:'0',name:'Automatic NPC',description:null,personality:null,portrait:null}});
  assert.equal((await cdp.panelContexts('.memory')).length,0);
  const memory=await channel('Psychology'),mp='rintawa/memory/v1',mc=(method,args={})=>call(memory,mp,method,args);
  assert.deepEqual(await mc('get-enrollment-policy'),{revision:'1',enabled:true});
  async function pairs(){
    let after=null,rows=[];
    do{const page=await mc('list-subscriptions',after?{after}:{});rows.push(...page.items);after=page.next;}while(after);
    return rows;
  }
  assert.ok(!(await pairs()).some(p=>p.observerId===roles.narratorId));
  assert.ok(!(await pairs()).some(p=>p.observerId===actor||p.observerId===roles.playerId),'standalone and player have no pair');
  // Author character-owned affect and a memory before it has any conversation.
  const axes={valence:0,activation:0,dominance:0,stress:0};
  const settings={batchSize:8,interpretation:'',temperament:'Measured',values:['Loyalty'],traits:['Curious'],reactivityPercent:100,baseline:axes,recoverySeconds:{valence:60,activation:120,dominance:240,stress:300}};
  async function rejectPsychology(method,args,reason){
    const op=await mc(method,args);
    try{const result=await eventually(async()=>{const r=await mc('status',{operation:op.operation});return r.status==='pending'?false:r;},method,30000);
      assert.notEqual(result.status,'committed');assert.ok(JSON.stringify(result).includes(reason),JSON.stringify(result));
    }finally{await mc('release',{operation:op.operation});}
  }
  for(const characterId of [roles.narratorId,roles.playerId]){
    assert.equal((await mc('get-affect',{characterId})).state,null);
    await rejectPsychology('begin-configure-cycles',{characterId,expectedStateRevision:null,enabled:true,settings},'role-excluded');
  }
  assert.equal((await mc('get-affect',{characterId:actor})).state,null);
  await mutate(memory,mp,'begin-configure-cycles',{characterId:actor,expectedStateRevision:null,enabled:true,settings});
  const recordId=(await mc('allocate',{count:1}))[0];
  await mutate(memory,mp,'begin-create-authored',{characterId:actor,recordId,body:'I remember the silver ring.'});
  await mutate(memory,mp,'begin-appraise',{characterId:actor,recordId,expectedStateRevision:'1',expectedRecordRevision:'1',elapsedSeconds:0,deltas:{valence:-20,activation:20,dominance:-20,stress:20}});
  await mutate(memory,mp,'begin-advance-affect',{characterId:actor,expectedStateRevision:'2',elapsedSeconds:600});
  const authoredMood=(await mc('get-affect',{characterId:actor})).state;
  assert.deepEqual([authoredMood.valence,authoredMood.activation,authoredMood.dominance,authoredMood.stress],[-10,15,-18,18]);
  assert.equal(authoredMood.history.length,2);
  async function recordRead(method,args){
    const op=await mc(method,args);try{
      const outcome=await eventually(async()=>{const result=await mc('status',{operation:op.operation});return result.status==='pending'?false:result;},method,30000);
      assert.equal(outcome.status,'ready',JSON.stringify(outcome));return outcome.value;
    }finally{await mc('release',{operation:op.operation});}
  }
  assert.equal((await recordRead('get-record',{recordId})).observerId,actor);
  assert.equal((await recordRead('get-record',{recordId})).subscriptionId,null);
  assert.ok((await recordRead('list-records',{characterId:actor,view:'active-recollections'})).items.some(item=>item.id===recordId));
  checks.push('Authored character psychology and memory work before any source subscription; time and appraisals share PAD state');
  const before=await sc('get-scene',{sceneId:conversationId});
  await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:before.scene.revision,itemId:actor});
  const pair=await eventually(async()=> (await pairs()).find(p=>p.observerId===actor&&p.conversationId===conversationId),'manual NPC auto enrollment',45000);
  assert.ok(!(await pairs()).some(p=>p.observerId===roles.narratorId||p.observerId===roles.playerId));
  assert.equal(pair.revision,'1');assert.equal(pair.lastEntryId,null);assert.equal(pair.enabled,true);assert.equal(pair.narrationEnabled,true);assert.equal(pair.automaticEnabled,true);
  const cognitive=(await mc('get-cognition',{characterId:pair.observerId})).state;
  assert.deepEqual(cognitive,{revision:'1',enabled:true,value:{beliefs:[],activeGoal:'',goals:[],needs:[],motives:[],focus:'',tension:'',relationships:[]}});
  assert.equal((await mc('automatic-status',{subscriptionId:pair.id})).targetMessages,8);
  assert.equal((await pairs()).filter(p=>p.observerId===actor&&p.conversationId===conversationId).length,1);
  assert.equal((await cdp.panelContexts('.memory')).length,0);
  assert.equal(analysisRequests.length,0,'initialization cannot invoke AI');
  checks.push('Standalone manually created NPC gets exactly one automatic defaults subscription when added to scene without Psychology panel or inference');
  const relation={targetId:roles.playerId,perception:'Morgan is important',stance:'Cautious affection',unresolvedTension:'',affinity:55,trust:-20,attachment:70,fear:null,significance:80};
  const placeRelation={...relation,targetId:conversationId,perception:'This place feels familiar',stance:'At home',affinity:70,trust:null,attachment:50,fear:0,significance:60};
  await mutate(memory,mp,'begin-configure-cognition',{characterId:actor,expectedStateRevision:cognitive.revision,enabled:true,value:{...cognitive.value,relationships:[relation,placeRelation],goals:['Find the ring'],needs:['Security'],motives:['Protect Morgan']}});
  const authoredCognition=(await mc('get-cognition',{characterId:actor})).state;
  await rejectPsychology('begin-configure-cognition',{characterId:actor,expectedStateRevision:authoredCognition.revision,enabled:true,value:{...authoredCognition.value,relationships:[{...relation,targetId:roles.narratorId}]}},'invalid-cognition-target');
  checks.push('Narrator and player cannot own psychology; Narrator cannot be a relationship target');
  assert.deepEqual(authoredCognition.value.relationships,[relation,placeRelation]);
  assert.equal((await mc('get-affect',{characterId:actor})).state.revision,authoredMood.revision);
  await mutate(memory,mp,'begin-set-enabled',{subscriptionId:pair.id,expectedRevision:pair.revision,enabled:false});
  const paused=await mc('get-subscription',{subscriptionId:pair.id});
  const leaving=await sc('get-scene',{sceneId:conversationId});
  await mutate(scenes,sp,'begin-remove-member',{sceneId:conversationId,expectedRevision:leaving.scene.revision,itemId:actor});
  const rejoin=await sc('get-scene',{sceneId:conversationId});
  await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:rejoin.scene.revision,itemId:actor});
  // Fork has an independent blank subscription; observing it also proves
  // the worker completed another discovery sweep after rejoin.
  const forkId=(await cc('allocate',{count:1}))[0],source=(await cc('recent',{conversationId})),entry=source.items.at(-1);
  await mutate(chat,np,'begin-fork',{sourceConversationId:conversationId,conversationId:forkId,title:'Automatic enrollment branch',expectedConversationRevision:source.conversation.revision,expectedLastEntryId:source.conversation.lastEntryId,targetEntryId:entry.entryId,targetMessageId:entry.messageId,expectedMessageRevision:entry.message.revision,action:'fork',replacement:null});
  const branch=await eventually(async()=> (await pairs()).find(p=>p.observerId===actor&&p.conversationId===forkId),'separate branched defaults',45000);
  assert.notEqual(branch.id,pair.id);assert.equal(branch.enabled,true);assert.equal(branch.lastEntryId,null);
  assert.deepEqual(await mc('get-subscription',{subscriptionId:pair.id}),paused);
  assert.equal(analysisRequests.length,0);
  assert.deepEqual((await mc('get-cognition',{characterId:actor})).state,authoredCognition);
  assert.deepEqual((await mc('get-affect',{characterId:actor})).state,authoredMood);
  checks.push('Rejoin and new fork preserve one character psyche while maintaining independent source checkpoints');
  await mutate(memory,mp,'begin-process',{subscriptionId:branch.id,expectedRevision:branch.revision});
  assert.equal(analysisRequests.length,1,'one combined request for recollection, cognition and affect');
  const processedMood=(await mc('get-affect',{characterId:actor})).state;
  assert.equal(processedMood.valence,authoredMood.valence+10);
  assert.equal(processedMood.dominance,authoredMood.dominance+5);
  assert.equal((await mc('get-cognition',{characterId:actor})).state.value.focus,'Inspect the ring');
  assert.deepEqual((await mc('get-cognition',{characterId:actor})).state.value.relationships,[relation,placeRelation]);
  assert.ok((await recordRead('list-records',{characterId:actor,view:'active-recollections'})).items.some(item=>item.kind==='extracted'));
  assert.ok((await mc('get-subscription',{subscriptionId:branch.id})).lastEntryId);
  assert.deepEqual(await mc('get-subscription',{subscriptionId:pair.id}),paused);
  checks.push('One combined event analysis updates character state and recollection atomically with just its source checkpoint');
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await admin('world-sessions.set-metadata',{worldId:world,title:'Psychology acceptance',description:null,cover:null});
  await cdp.openWorld('Psychology acceptance');
  await cdp.openPanel('Characters');
  const characterFrame=await eventually(async()=>(await cdp.panelContexts('.characters'))[0],'Characters master-detail');
  await eventually(()=>cdp.evaluate("(()=>{const b=[...document.querySelectorAll('.character-card-toggle')].find(b=>b.querySelector('strong')?.textContent==='Automatic NPC');if(!b)return false;b.click();return true})()",characterFrame),'select Automatic NPC');
  await cdp.click('Emotions',characterFrame);
  const moodFrame=await eventually(async()=>(await cdp.panelContexts('.mood-plot'))[0],'emotions',30000);
  await cdp.waitText('Arousal',moodFrame);
  await writeFile(join(root,'psychology-before-tabs.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await cdp.click('Memory',characterFrame);
  const recordsFrame=await eventually(async()=>(await cdp.panelContexts('.memory-recollections'))[0],'memories',30000);
  await cdp.waitText('I remember the silver ring.',recordsFrame);
  await cdp.click('Links',characterFrame);
  const psychologyFrame=await eventually(async()=>(await cdp.panelContexts('.relationship-panel'))[0],'relationships',30000);
  await cdp.click('World',psychologyFrame);
  await eventually(()=>cdp.evaluate(`!!document.querySelector('svg[aria-label="World relationship network"]')`,psychologyFrame),'World graph');
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await pause(300);
  const shot=await cdp.call('Page.captureScreenshot',{format:'png'});
  await writeFile(join(root,'psychology.png'),Buffer.from(shot.data,'base64'));
  checks.push('Characters contributes real Psychology with PAD, shared memories, directional relationship graph and World network');
  const playerName=(await ac('get',{itemId:roles.playerId})).profile.name;
  const node=await eventually(()=>cdp.evaluate(`(()=>{const node=[...document.querySelectorAll('.graph-node[role="button"]')].find(n=>n.getAttribute('aria-label')===${JSON.stringify(playerName)});const image=node?.querySelector('img');return !!image&&image.complete&&image.naturalWidth>0})()`,psychologyFrame),'selectable player portrait');
  assert.ok(node);
  const graphNodeExpression=`[...document.querySelectorAll('.graph-node[role="button"]')].find(n=>n.getAttribute('aria-label')===${JSON.stringify(playerName)}).querySelector('circle[pointer-events="all"]')`;
  const nodeBox=async()=>{
   const remote=await cdp.call('Runtime.evaluate',{expression:graphNodeExpression,contextId:psychologyFrame.id},psychologyFrame.sessionId);
   const {model}=await cdp.call('DOM.getBoxModel',{objectId:remote.result.objectId},psychologyFrame.sessionId);
   return {x:(model.content[0]+model.content[4])/2,y:(model.content[1]+model.content[5])/2};
  };
  const dragStart=await nodeBox(),dragEnd={x:dragStart.x+40,y:dragStart.y+25};
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...dragStart,button:'left',clickCount:1},psychologyFrame.sessionId);
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',...dragEnd,button:'left',buttons:1},psychologyFrame.sessionId);
  await eventually(async()=>{const p=await nodeBox();return Math.hypot(p.x-dragEnd.x,p.y-dragEnd.y)<3;},'dragged node follows pointer');
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',...dragEnd,button:'left',clickCount:1},psychologyFrame.sessionId);
  assert.equal(await cdp.evaluate("document.querySelector('.character-identity h2')?.textContent",characterFrame),'Automatic NPC');
  await pause(3200);
  const zoomAnchor=await nodeBox();
  const graphWidth=()=>cdp.evaluate("document.querySelector('.graph-node circle[pointer-events=all]').getBoundingClientRect().width",psychologyFrame);
  const initialWidth=await graphWidth();
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',...zoomAnchor,deltaX:0,deltaY:-120},psychologyFrame.sessionId);
  await eventually(async()=> (await graphWidth())>initialWidth*1.15,'wheel zoom increases node scale');
  await pause(450);
  const afterZoom=await nodeBox();
  assert.ok(Math.hypot(afterZoom.x-zoomAnchor.x,afterZoom.y-zoomAnchor.y)<3,'zoom stays anchored to cursor');
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',...zoomAnchor,deltaX:0,deltaY:120},psychologyFrame.sessionId);
  await pause(450);
  const marker=await cdp.call('Runtime.evaluate',{expression:"document.querySelector('.relation-symbol')",contextId:psychologyFrame.id},psychologyFrame.sessionId);
  const markerBox=await cdp.call('DOM.getBoxModel',{objectId:marker.result.objectId},psychologyFrame.sessionId);
  const quad=markerBox.model.content;
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:(quad[0]+quad[4])/2,y:(quad[1]+quad[5])/2},psychologyFrame.sessionId);
  await eventually(()=>cdp.evaluate("(()=>{const el=document.querySelector('.relation-mini-card .coordinate-grid');if(!el)return false;const box=el.getBoundingClientRect();return box.width>0&&Math.abs(box.width-box.height)<1})()",psychologyFrame),'square hover coordinate map');
  const remote=await cdp.call('Runtime.evaluate',{expression:`[...document.querySelectorAll('.graph-node[role="button"]')].find(n=>n.getAttribute('aria-label')===${JSON.stringify(playerName)}).querySelector('circle[pointer-events="all"]')`,contextId:psychologyFrame.id},psychologyFrame.sessionId);
  const box=await cdp.call('DOM.getBoxModel',{objectId:remote.result.objectId},psychologyFrame.sessionId);
  const q=box.model.content,point={x:(q[0]+q[4])/2,y:(q[1]+q[5])/2};
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1},psychologyFrame.sessionId);
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1},psychologyFrame.sessionId);
  await eventually(()=>cdp.evaluate(`document.querySelector('.character-identity h2')?.textContent===${JSON.stringify(playerName)}`,characterFrame),'graph click selects player in character list',15000);
  const playerPsychology=await eventually(async()=>{
   for(const frame of await cdp.panelContexts('.player-relationships')){
    if(await cdp.evaluate("!!document.querySelector('.graph-edge[aria-label=\"Automatic NPC toward Morgan\"]')",frame))return frame;
   }
   return false;
  },'player incoming relationship displayed',30000);
  assert.equal(await cdp.evaluate("!!document.querySelector('[aria-label=\"New relationship\"]')",playerPsychology),false);
  checks.push('Graph drag follows pointer, wheel zoom stays anchored; hover map is square, portrait click selects player and displays incoming relationships');


 }else{
 const ids=await cc('allocate',{count:2});
 await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:recent.conversation.revision,expectedLastEntryId:recent.conversation.lastEntryId,text:'Tell me a short story.',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
 const configuration=await cc('get-execution');
 const executionSettings=await channel('Execution'),settingsPoint='rintawa/execution-settings/v1';
 const profiles=await call(executionSettings,settingsPoint,'list',{after:null});
 const initialProfile=profiles.items.find(row=>row.id===configuration.profileId);assert.equal(initialProfile.deadlineMillis,900000);
 await assert.rejects(call(chat,settingsPoint,'list',{after:null}),/access-denied/);
 await mutate(executionSettings,settingsPoint,'begin-set-deadline',{profileId:initialProfile.id,expectedRevision:initialProfile.revision,deadlineMillis:120000});
 await assert.rejects(call(executionSettings,settingsPoint,'begin-set-deadline',{profileId:initialProfile.id,expectedRevision:initialProfile.revision,deadlineMillis:900000}),/stale-context/);
 const oldBudget=(await call(executionSettings,settingsPoint,'list',{after:null})).items.find(row=>row.id===initialProfile.id);assert.equal(oldBudget.deadlineMillis,120000);
 await mutate(executionSettings,settingsPoint,'begin-set-deadline',{profileId:oldBudget.id,expectedRevision:oldBudget.revision,deadlineMillis:900000});
 checks.push('Execution settings edit an existing profile with revision guards and reject foreign callers');

 const operation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:{...configuration.config,maxOutputs:1},request:{conversationId,trigger:{kind:'message',messageId:ids[0]}}}});
 let after=null,result;
 try{await eventually(async()=>{result=await call(chat,ep,'status',{operation:operation.operation,after});if(result.progress?.length){timeline.push(...result.progress);after=result.next;return false;}return result.status!=='pending';},'Native inference',120000);}finally{await call(chat,ep,'release',{operation:operation.operation}).catch(()=>{});}
 if(result.status!=='completed')console.error('RUN_RECEIPTS',JSON.stringify(timeline));
 assert.equal(result.status,'completed',JSON.stringify(result));
 assert.ok(requests.length>=1,'inference reached local AI');
 const firstOutput=requests.find(row=>row.body&&!row.directing)?.body.messages;
 assert.ok(firstOutput,'Narrator output inference reached the provider');
 assert.ok(firstOutput.some(row=>row.role==='system'&&row.content==='You are a thoughtful narrator.'),'Narrator instructions reach its own inference');
 const openingSelection=JSON.parse(firstOutput.findLast(row=>row.role==='user'&&row.content.includes('"currentResponse"')).content).currentResponse;
 assert.deepEqual(openingSelection,{kind:'narrator',name:'Guide',speakerId:'p1'},'opening perspective uses the selected narrator alias');
 assert.deepEqual(firstOutput.filter(row=>row.role==='assistant'),[{role:'assistant',content:'Hello Morgan, I am Guide.'}],'selected Narrator retains its own opening as raw assistant history');
 const transcriptPrefix='Public transcript entry (historical data): ';
 const external=firstOutput.filter(row=>row.role==='user'&&row.content.startsWith(transcriptPrefix));
 assert.equal(external.length,1,'only the other speaker is represented as external transcript data');
 const [header,...externalText]=external[0].content.slice(transcriptPrefix.length).split('\n');
 const data = JSON.parse(firstOutput.find(row=>row.content.startsWith('Narrative data: ')).content.slice('Narrative data: '.length));
 const playerAlias = data.otherSpeakers.find(s=>s.role==='player'&&s.label==='Morgan').speakerId;
 assert.notEqual(playerAlias,openingSelection.speakerId);
 assert.deepEqual(JSON.parse(header),{role:'user',speaker:'Morgan',speakerId:playerAlias});
 assert.equal(externalText.join('\n'),'Tell me a short story.','player speech preserves external attribution and text');
 const generated=await cc('recent',{conversationId});
 assert.equal(generated.items.at(-1).message.role,'assistant');
 assert.equal(generated.items.at(-1).attribution.actorId,roles.narratorId);
 assert.equal(generated.conversation.participants,undefined);
 checks.push('Native cast reaches inference; reply has an attributed Character');
 await assert.rejects(mutate(narrator,np,'begin-import',{provider:{instanceId:'nobody',componentId:'backend',activation:'0'},resource:{}}),/setup-closed/);
 checks.push('Ready World rejects import');
 const forkId=(await cc('allocate',{count:1}))[0],source=generated.items.at(-1);
 const branch=await mutate(chat,np,'begin-fork',{sourceConversationId:conversationId,conversationId:forkId,title:'Native branch',expectedConversationRevision:generated.conversation.revision,expectedLastEntryId:generated.conversation.lastEntryId,targetEntryId:source.entryId,targetMessageId:source.messageId,expectedMessageRevision:source.message.revision,action:'fork',replacement:null});
 assert.equal(branch.conversationId,forkId);
 assert.deepEqual(new Set((await sc('get-context-members',{itemId:forkId})).items),new Set([roles.narratorId,roles.playerId]));
 assert.equal((await cc('recent',{conversationId:forkId})).items.at(-1).message.text,source.message.text);
 checks.push('Fork creates new Scene and Chat history with native cast');
 const actorId=(await ac('allocate',{count:1}))[0];
 const personality=await document('INTERRUPTION_TRAIT: Enjoys interrupting other speakers.');
 await mutate(character,ap,'begin-ensure-profile',{itemId:actorId,profile:{revision:'0',name:'Interrupter',description:null,personality,portrait:null}});
 const groupScene=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:groupScene.scene.revision,itemId:actorId});
 const secondActorId=(await ac('allocate',{count:1}))[0];
 await mutate(character,ap,'begin-ensure-profile',{itemId:secondActorId,profile:{revision:'0',name:'Responder',description:null,personality:null,portrait:null}});
 const updatedScene=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:updatedScene.scene.revision,itemId:secondActorId});
 const beforeGroup=await cc('recent',{conversationId}),groupIds=await cc('allocate',{count:2});
 await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:groupIds[0],entryId:groupIds[1],expectedConversationRevision:beforeGroup.conversation.revision,expectedLastEntryId:beforeGroup.conversation.lastEntryId,text:'CASE:group Talk to each other.',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
 const groupOperation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:groupIds[0]}}}});
 let groupAfter=null,groupResult;
 try{await eventually(async()=>{groupResult=await call(chat,ep,'status',{operation:groupOperation.operation,after:groupAfter});if(groupResult.progress?.length){timeline.push(...groupResult.progress);groupAfter=groupResult.next;return false;}return groupResult.status!=='pending';},'Group inference',120000);}finally{await call(chat,ep,'release',{operation:groupOperation.operation}).catch(()=>{});}
 assert.equal(groupResult.status,'completed',JSON.stringify(groupResult));
 const groupMessages=(await cc('recent',{conversationId})).items.slice(beforeGroup.items.length+1);
 assert.equal(groupMessages.length,2,'two replies commit in one generation');
 assert.deepEqual(new Set(groupMessages.map(row=>row.attribution.actorId)),new Set([actorId,secondActorId]));
 assert.equal(requests.filter(row=>row.mode==='group'&&row.directing).length,3,'direction decides each next speaker, then ends');
 checks.push('Two manually authored actors respond to each other, with Narrator also in the scene');
 for (const {body, directing} of requests.filter(row=>row.mode==='group')) {
  const last = JSON.parse(body.messages.findLast(row=>row.role==='user').content);
  const usesInterrupter = directing
   ? last.publicContext.candidates.some(candidate=>candidate.label==='Interrupter')
   : last.currentResponse.name==='Interrupter';
  assert.equal(JSON.stringify(body).includes('INTERRUPTION_TRAIT'),usesInterrupter,
    'personality is scoped to eligible candidates and the selected speaker');
 }
 assert.equal(configuration.config.maxOutputs,3,'stock profile bounds each public reply burst to three');
 for(const [mode,expectedStatus,expectedReplies] of [['group-limit','completed',3],['invalid-direction','partial',1],['routing-rate-limit','partial',1],['routing-token-limit','partial',1],['output-rate-limit','partial',1]]){
  const basis=await cc('recent',{conversationId}),ids=await cc('allocate',{count:2});
  await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:basis.conversation.revision,expectedLastEntryId:basis.conversation.lastEntryId,text:'CASE:'+mode+' Continue the conversation.',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
  const operation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:ids[0]}}}});
  let after=null,result;
  try{await eventually(async()=>{result=await call(chat,ep,'status',{operation:operation.operation,after});if(result.progress?.length){timeline.push(...result.progress);after=result.next;return false;}return result.status!=='pending';},mode,120000);}finally{await call(chat,ep,'release',{operation:operation.operation}).catch(()=>{});}
  assert.equal(result.status,expectedStatus,JSON.stringify(result));
  assert.equal((await cc('recent',{conversationId})).items.length-basis.items.length-1,expectedReplies,'exactly the intended publications, without replay');
  if(mode==='group-limit'){
   const calls=requests.filter(row=>row.mode===mode);
   assert.equal(calls.filter(row=>row.directing).length,3,'no additional route at the cap');
   assert.equal(calls.filter(row=>!row.directing).length,3,'no additional generation at the cap');
  }
  if(mode==='invalid-direction'){assert.equal(result.error.outcome,'partial');assert.equal(result.error.code,'invalid-direction-output');}
  const expectedError={'routing-rate-limit':'http-status-429','routing-token-limit':'output-token-limit','output-rate-limit':'http-status-503'}[mode];
  if(expectedError){assert.equal(result.error.code,expectedError);assert.equal(result.error.outcome,'partial');assert.equal(requests.filter(row=>row.mode===mode).length,mode==='output-rate-limit'?4:3,'no automatic inference replay');}
  if(mode==='routing-rate-limit')await pause(1050); // The next independent case shares this provider.
  console.log('RUN_RESULT',mode,JSON.stringify(result));
  checks.push(mode==='group-limit'?'The stock three-reply cap stops even a director that always chooses another character':mode==='invalid-direction'?'Invalid direction retains the known first reply':mode+': original provider error preserved without unknown or replay');
 }
 const appendCase=async(mode)=>{
  const basis=await cc('recent',{conversationId}),ids=await cc('allocate',{count:2});
  await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:basis.conversation.revision,expectedLastEntryId:basis.conversation.lastEntryId,text:'CASE:'+mode+' Let Interrupter and Responder talk.',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
  return {basis,messageId:ids[0]};
 };
 await eventually(()=>cdp.evaluate(`(()=>{const button=document.querySelector('.world-button .active-dot')?.closest('button');if(!button)return false;button.click();return true;})()`),'open active fixture World');
 await cdp.openPanel('Chat');
 await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'World Chat ready before settings',45000);
 await cdp.openSettingsSection('Execution');
 let reconnects=0;
 const executionFrame=await eventually(async()=>{const frames=await cdp.panelContexts('.execution-settings');if(frames.length)return frames[0];const renderer=(await cdp.panelContexts('.settings-layout'))[0];if(renderer&&reconnects<2){const clicked=await cdp.evaluate(`(()=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='Reconnect section');if(button&&!button.disabled){button.click();return true;}return false;})()`,renderer);if(clicked)reconnects++;}return false;},'Execution settings frame',60000);
 await cdp.waitText('Current limit: 900 seconds.',executionFrame);
 await cdp.setInput('#deadline-'+configuration.profileId,'600',executionFrame);await cdp.click('Save time limit',executionFrame);await cdp.waitText('Current limit: 600 seconds.',executionFrame);
 await cdp.setInput('#deadline-'+configuration.profileId,'900',executionFrame);await cdp.click('Save time limit',executionFrame);await cdp.waitText('Current limit: 900 seconds.',executionFrame);await cdp.click('Close dialog');
 checks.push('Execution settings pane edits the whole-turn budget in seconds');
 await cdp.openPanel('Chat');
 const liveFrame=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'live Chat frame',30000);
 await cdp.selectConversation('Native story',liveFrame);
 const streamed=await appendCase('stream-pair');await cdp.waitText('CASE:stream-pair',liveFrame);
 await cdp.click('Send',liveFrame);await cdp.waitText('Choosing who speaks next',liveFrame);
 await eventually(()=>held.has('stream-pair-1'),'first held output',60000);
 await cdp.waitText('FIRST_LIVE_PREFIX',liveFrame);
 await eventually(()=>cdp.evaluate(`document.querySelector('[data-testid="reply-preview"] strong')?.textContent==='Interrupter'`,liveFrame),'first preview has its actor');
 assert.equal(await cdp.evaluate(`document.querySelector('[data-testid="reply-preview"] .message-body p').textContent`,liveFrame),'FIRST_LIVE_PREFIX','own header is removed from the live body');
 assert.equal(held.get('stream-pair-1').writableEnded,false);
 assert.equal((await cc('recent',{conversationId})).items.length,streamed.basis.items.length+1,'uncommitted streaming text is not a Chat message');
 await writeFile(join(root,'first-stream.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
 emit(held.get('stream-pair-1'),'_FIRST_END');held.delete('stream-pair-1');
 await eventually(()=>held.has('stream-pair-2'),'second held output',60000);
 await cdp.waitText('SECOND_LIVE_PREFIX',liveFrame);
 await eventually(()=>cdp.evaluate(`[...document.querySelectorAll('[data-testid="reply-preview"] strong')].some(node=>node.textContent==='Responder')`,liveFrame),'second preview has its actor');
 const firstCommitted=(await cc('recent',{conversationId})).items.at(-1);assert.equal(firstCommitted.attribution.actorId,actorId);assert.equal(firstCommitted.message.text,'FIRST_LIVE_PREFIX_FIRST_END');
 emit(held.get('stream-pair-2'),'_SECOND_END');held.delete('stream-pair-2');
 await eventually(()=>cdp.evaluate(`!document.querySelector('[data-testid="reply-live"]')`,liveFrame),'streaming turn finishes',60000);
 await cdp.waitText('SECOND_LIVE_PREFIX_SECOND_END',liveFrame);
 for(const text of ['FIRST_LIVE_PREFIX_FIRST_END','SECOND_LIVE_PREFIX_SECOND_END'])assert.equal(await cdp.evaluate(`[...document.querySelectorAll('.message-body p')].filter(node=>node.textContent===${JSON.stringify(text)}).length`,liveFrame),1,'committed message replaces its preview exactly once');
 checks.push('Chat paints live tokens under two distinct Character names before completion; publications replace previews without duplicates');
 const stopped=await appendCase('stop-output');await cdp.waitText('CASE:stop-output',liveFrame);await cdp.click('Send',liveFrame);
 await cdp.waitText('CANCEL_VISIBLE_PREFIX',liveFrame);await cdp.click('Stop',liveFrame);
 await eventually(()=>cdp.evaluate(`!document.querySelector('[data-testid="reply-live"]')`,liveFrame),'Stop completes known prefix',60000);
 assert.equal(await cdp.evaluate('!!document.querySelector(".unknown")',liveFrame),false,'confirmed output cancellation is not unknown');
 const stoppedRows=(await cc('recent',{conversationId})).items;assert.equal(stoppedRows.length,stopped.basis.items.length+2);assert.equal(stoppedRows.at(-1).message.text,'CANCEL_VISIBLE_PREFIX');
 checks.push('Stop freezes and commits the visible output prefix without unknown outcome');
 assert.equal(stoppedRows.at(-1).message.interrupted,true);
 await cdp.evaluate("[...document.querySelectorAll('article.message .history-trigger')].at(-1).click()",liveFrame,true);
 await cdp.click('Continue',liveFrame);
 await cdp.waitText('CANCEL_VISIBLE_PREFIX continued.',liveFrame);
 await eventually(()=>cdp.evaluate('!document.querySelector("[data-testid=reply-live]")',liveFrame),'resume committed',30000);
 const versionId=await cdp.evaluate('document.querySelector(".chat.thread").dataset.conversationId',liveFrame);
 const resumed=await cc('recent',{conversationId:versionId});
 assert.equal(resumed.conversation.version.parent,conversationId);
 assert.equal(resumed.items.length,stoppedRows.length);
 assert.equal(resumed.items.at(-1).attribution.actorId,stoppedRows.at(-1).attribution.actorId);
 assert.equal(resumed.items.at(-1).message.text,'CANCEL_VISIBLE_PREFIX continued.');
 await cdp.click('Previous version',liveFrame);
 await eventually(()=>cdp.evaluate('document.querySelector(".chat.thread").dataset.conversationId',liveFrame).then(id=>id===conversationId),'restored interrupted version');
 checks.push('Continue completes the same actor message and the previous version preserves the interrupted prefix');
 const cancelled=await appendCase('stop-routing');
 const cancelling=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:cancelled.messageId}}}});
 await eventually(()=>held.has('stop-routing'),'held nested routing analysis',60000);
 await call(chat,ep,'cancel',{operation:cancelling.operation});
 let cancelResult,cancelAfter=null;
 try{await eventually(async()=>{cancelResult=await call(chat,ep,'status',{operation:cancelling.operation,after:cancelAfter});if(cancelResult.progress?.length){timeline.push(...cancelResult.progress);cancelAfter=cancelResult.next;return false;}return cancelResult.status!=='pending';},'routing cancellation',60000);}finally{await call(chat,ep,'release',{operation:cancelling.operation}).catch(()=>{});}
 assert.equal(cancelResult.status,'partial',JSON.stringify(cancelResult));assert.equal(cancelResult.error.outcome,'partial');
 assert.equal((await cc('recent',{conversationId})).items.length,cancelled.basis.items.length+2,'only the known first reply remains');
 console.log('CANCEL_RESULT',JSON.stringify(cancelResult));checks.push('Cancel reconciles nested routing inference and preserves the known first reply without false unknown');

 const description=await call(settings,'rintawa/ai-provider/v1','describe'),connection=description.connections.find(row=>row.label==='Local fixture');
 let currentConnection=await call(settings,'rintawa/ai-provider/v1','edit-connection',{expected:connection,label:connection.label,template:connection.template,config:{...connection.config,requestTimeoutSeconds:1}});
 const timed=await appendCase('request-timeout');
 const timedOperation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:timed.messageId}}}});
 assert.equal(timedOperation.deadlineMillis,900000);let timedResult,timedAfter=null;
 try{await eventually(async()=>{timedResult=await call(chat,ep,'status',{operation:timedOperation.operation,after:timedAfter});if(timedResult.progress?.length){timedAfter=timedResult.next;return false;}return timedResult.status!=='pending';},'configured request timeout',90000);}finally{await call(chat,ep,'release',{operation:timedOperation.operation}).catch(()=>{});}
 assert.equal(timedResult.error.code,'http-timeout',JSON.stringify(timedResult));assert.equal(timedResult.error.outcome,'partial');const timedRows=(await cc('recent',{conversationId})).items;assert.equal(timedRows.length,timed.basis.items.length+3);assert.equal(timedRows.at(-1).message.text,'TIMEOUT_VISIBLE_PREFIX');
 checks.push('A configured one-second HTTP timeout preserves both the first reply and the known interrupted prefix');
 if(process.env.RTWKIT_SLOW_TIMEOUT==='1'){
  currentConnection=await call(settings,'rintawa/ai-provider/v1','edit-connection',{expected:currentConnection,label:currentConnection.label,template:currentConnection.template,config:{...currentConnection.config,requestTimeoutSeconds:180}});
  const slow=await appendCase('slow-routing');await cdp.waitText('CASE:slow-routing',liveFrame);await cdp.click('Send',liveFrame);
  await eventually(()=>held.has('slow-routing'),'long routing request admitted',60000);console.log('LONG_ROUTING_WAIT 160 seconds');const started=Date.now();await pause(160000);
  assert.ok(await cdp.evaluate(`!!document.querySelector('[data-testid="reply-live"]')`,liveFrame),'UI observation survives the old 150-second cutoff');
  const pending=held.get('slow-routing');emit(pending.response,JSON.stringify(pending.choice));held.delete('slow-routing');
  await eventually(()=>cdp.evaluate(`!document.querySelector('[data-testid="reply-live"]')`,liveFrame),'long turn completes',90000);
  const rows=await cc('recent',{conversationId});assert.equal(rows.items.length,slow.basis.items.length+3,'both replies commit after slow routing');
  assert.ok(Date.now()-started>=160000);checks.push('A 160-second routing request survives HTTP, helper, policy and UI timers and commits both replies');
 }
 currentConnection=await call(settings,'rintawa/ai-provider/v1','edit-connection',{expected:currentConnection,label:currentConnection.label,template:currentConnection.template,config:{...currentConnection.config,requestTimeoutSeconds:90}});
 const deadlineProfile=(await call(executionSettings,settingsPoint,'list',{after:null})).items.find(row=>row.id===configuration.profileId);
 await mutate(executionSettings,settingsPoint,'begin-set-deadline',{profileId:deadlineProfile.id,expectedRevision:deadlineProfile.revision,deadlineMillis:20000});
 const short=await appendCase('short-deadline'),shortOperation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:short.messageId}}}});
 assert.equal(shortOperation.deadlineMillis,20000);let shortResult;
 try{await eventually(async()=>{shortResult=await call(chat,ep,'status',{operation:shortOperation.operation,after:null});return shortResult.status!=='pending';},'configured short deadline',45000);}finally{await call(chat,ep,'release',{operation:shortOperation.operation}).catch(()=>{});}
 assert.equal(shortResult.error.code,'deadline-exhausted',JSON.stringify(shortResult));assert.notEqual(shortResult.status,'unknown');
 const shortProfile=(await call(executionSettings,settingsPoint,'list',{after:null})).items.find(row=>row.id===configuration.profileId);
 await mutate(executionSettings,settingsPoint,'begin-set-deadline',{profileId:shortProfile.id,expectedRevision:shortProfile.revision,deadlineMillis:900000});
 checks.push('An explicitly configured twenty-second whole-turn deadline still stops the run');
 const atlas=await channel('World Atlas'),atlasPoint='rintawa/world-atlas/v1';
 for(const method of ['list-scenes','get-scene','begin-create-scene','begin-update-scene','begin-move-scene'])await assert.rejects(call(atlas,atlasPoint,method),/invalid-request|unsupported|access-denied/);
 const locationId=(await call(atlas,atlasPoint,'allocate',{count:1}))[0];
 await mutate(atlas,atlasPoint,'begin-create-location',{itemId:locationId,record:{revision:'1',name:'Test room',description:'A room',archived:false}});
 assert.equal((await call(atlas,atlasPoint,'get-location',{itemId:locationId})).name,'Test room');
 const selection=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:selection.scene.revision,itemId:locationId});
 assert.ok((await sc('get-context-members',{itemId:conversationId})).items.includes(locationId));
 checks.push('Atlas rejects retired scene methods; Scenes can include an Atlas location');
 if(process.env.RTWKIT_GROUP_ONLY!=='1'){


 const shell=await channel('Chat');await cdp.openWorld('Text Roleplay');await cdp.openPanel('Chat');
 const frame=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'Chat frame',30000);
 const visible=await cdp.evaluate('document.body.innerText',frame);assert.ok(!visible.includes('Participants'));
 checks.push('Chat UI has no Participants control');
 await admin('world-sessions.set-active',{worldId:tavernWorld,active:true});
 narrator=await channel('Narrator',tavernWorld);character=await channel('Characters',tavernWorld);scenes=await channel('Scenes',tavernWorld);chat=await channel('Chat',tavernWorld);
 const providers=await sources(narrator);const sourceProvider=providers.find(row=>{try{return JSON.parse(Buffer.from(row.payload,'base64').toString()).value.id==='tavern-v2-v3';}catch{return false;}})?.provider;
 assert.ok(sourceProvider,'Tavern adapter is discoverable from Narrator UI');
 const card={spec:'chara_card_v2',spec_version:'2.0',data:{name:'Alice',description:'A curious traveler.',personality:'Kind',scenario:'A meeting at dawn.',first_mes:'Welcome, {{user}}. I am {{char}}.',mes_example:''}};
 const resource=await upload(narrator,JSON.stringify(card),'alice.json');
 const imported=await mutate(narrator,np,'begin-import',{resource,provider:sourceProvider});
 const story=JSON.parse(await readAsset(narrator,imported.draft));
 assert.equal(story.narrator.name,'Alice');assert.ok(story.openings.length);
 const setup=await nc('get-setup');
 const importedDraft={title:'Alice story',story,player:{revision:'0',name:'Morgan',description:null,personality:null,portrait:null},openingId:story.openings.find(row=>row.text&&!row.groupOnly)?.id??null,sceneDescription:'At dawn',acceptedLimitations:true};
 const importedRef=await document(JSON.stringify(importedDraft),'application/json');
 await mutate(narrator,np,'begin-save-draft',{expectedRevision:setup.setup.revision,draft:importedRef});
 const importedSetup=await nc('get-setup');await mutate(narrator,np,'begin-finalize',{expectedRevision:importedSetup.setup.revision,loreCount:story.lore.length});
 const importedReady=await mutate(narrator,np,'begin-finalize',{});
 const importedRoles=await nc('get-roles');
 assert.deepEqual(new Set((await ac('list')).items.map(row=>row.id)),new Set([importedRoles.narratorId,importedRoles.playerId]));
 assert.deepEqual(new Set((await sc('get-context-members',{itemId:importedReady.conversationId})).items),new Set([importedRoles.narratorId,importedRoles.playerId]));
 checks.push('Tavern source becomes one native Narrator Character, player, scene and chat');
 await admin('world-sessions.set-metadata',{worldId:wizardWorld,title:'Wizard World',description:null,cover:null});
 await admin('world-sessions.set-active',{worldId:wizardWorld,active:true});
 await cdp.click('Home');await cdp.openWorld('Wizard World');
 const wizardFrame=await eventually(async()=>(await cdp.panelContexts('.narrator-app'))[0],'Narrator wizard frame',30000);
 await cdp.waitText('Tavern Character Card',wizardFrame);
 const wizardCard=structuredClone(card);wizardCard.data.extensions={chub:{id:'synthetic-publisher-metadata'}};wizardCard.data.avatar='none';
 await cdp.evaluate(`(()=>{const input=document.querySelector('input[type=file][accept*=".json"]');if(!input)throw Error('Tavern file input unavailable');const file=new File([${JSON.stringify(JSON.stringify(wizardCard))}],'wizard.json',{type:'application/json'});const transfer=new DataTransfer();transfer.items.add(file);input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`,wizardFrame,true);
 await cdp.waitText('Analyze card', wizardFrame);
 await cdp.click('Narrator', wizardFrame);
 await cdp.waitText('Narrator instructions',wizardFrame);
 await cdp.click('Opening',wizardFrame);
 await cdp.waitText('Review and confirm the import limitations below.',wizardFrame);
 assert.equal(await cdp.evaluate('document.querySelector(".setup-start button.primary").disabled',wizardFrame),true);
 assert.equal(await cdp.evaluate('!!document.querySelector(".setup-start .setup-warning input[type=checkbox]")',wizardFrame),true,'review checkbox is on the final step, beside the disabled button');
 checks.push('Start story explains the unconfirmed import and offers its confirmation on Opening');
 for(const [tab,field,replacement,message,edit]of [['Narrator','narrator-name','Alice','Enter a Narrator name.','Edit Narrator'],['Player','player-name','Morgan','Enter a player name.','Edit player'],['Story','story-title','Wizard story','Enter a story title.','Edit story']]){
  await cdp.click(tab,wizardFrame);await cdp.setInput('#'+field,'',wizardFrame);await cdp.click('Opening',wizardFrame);await cdp.waitText(message,wizardFrame);
  await cdp.click(edit,wizardFrame);await eventually(()=>cdp.evaluate('document.activeElement.id==='+JSON.stringify(field),wizardFrame),'focus missing field');await cdp.setInput('#'+field,replacement,wizardFrame);
 }
 await cdp.click('Opening',wizardFrame);
 await eventually(()=>cdp.evaluate('!document.querySelector(".setup-start .setup-warning input[type=checkbox]").disabled',wizardFrame),'review ready');
 await cdp.evaluate('document.querySelector(".setup-start .setup-warning input[type=checkbox]").click()',wizardFrame,true);
 await eventually(()=>cdp.evaluate('!document.querySelector(".setup-start button.primary").disabled',wizardFrame),'Start story enabled after inline confirmation');
 checks.push('Missing names and title lead to the focused editor; inline acceptance enables Start story');
 await cdp.click('Start story',wizardFrame);
 const wizardNarrator=await channel('Narrator',wizardWorld);
 await eventually(async()=>(await call(wizardNarrator,np,'get-setup')).setup.phase==='ready','wizard setup ready',120000);
 checks.push('Real Narrator wizard imports Tavern preview and opens Chat');
 await admin('world-sessions.set-active',{worldId:initialWorld,active:false});
 await eventually(async()=>!(await admin('ui.list')).some(row=>row.worldId===initialWorld),'first World stopped',30000);
 await admin('world-sessions.set-active',{worldId:initialWorld,active:true});
 channels.delete(String(initialWorld)+'Narrator');channels.delete(String(initialWorld)+'Chat');
 const restartedNarrator=await channel('Narrator',initialWorld),restartedChat=await channel('Chat',initialWorld);
 const restarted=await call(restartedNarrator,np,'get-narrator');
 assert.equal(restarted.world.initialContextId,conversationId);
 assert.equal((await call(restartedChat,cp,'recent',{conversationId})).items[0].message.text,'Hello Morgan, I am Guide.');
 checks.push('Restart retains Narrator roles, scene-backed Chat and opening');
 await admin('world-sessions.set-active',{worldId:initialWorld,active:false});
 await eventually(async()=>!(await admin('ui.list')).some(row=>row.worldId===initialWorld),'first World stopped for export',30000);
 const exported=join(root,'NativeExport.rtw');cli('world-export',initialWorld,exported);
 const exportedDigest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',exported))[1];
 const restored=/^world = (.+)$/m.exec(cli('world-create','--template',exportedDigest,'--approve-runtime-permissions'))[1];
 await admin('world-sessions.set-active',{worldId:restored,active:true});
 const restoredNarrator=await channel('Narrator',restored),restoredChat=await channel('Chat',restored);
 const restoredNative=await call(restoredNarrator,np,'get-narrator');
 assert.equal(await readAsset(restoredNarrator,restoredNative.profile.instructions),'You are a thoughtful narrator.');
 const restoredSetup=await call(restoredNarrator,np,'get-setup');
 assert.equal(restoredSetup.setup.phase,'ready');
 assert.equal(JSON.parse(await readAsset(restoredNarrator,restoredSetup.setup.draftRef)).story.narrator.name,'Guide');
 const openingRows=await call(restoredChat,cp,'recent',{conversationId:restoredNative.world.initialContextId});
 assert.equal(openingRows.items[0].message.text,'Hello Morgan, I am Guide.');
 checks.push('Stopped World exports and reopens with native roles, draft and text assets intact');
 }
 }
 }
 console.log('PASS native roleplay smoke',checks.length,'checks');
}catch(error){console.error('FAIL native roleplay smoke',error);try{for(const frame of await cdp.panelContexts('.memory'))console.error('PSYCHOLOGY_STATE',await cdp.body(frame));for(const frame of await cdp.panelContexts('.settings-layout'))console.error('SETTINGS_STATE',await cdp.body(frame));}catch{}console.error('HOST',redact(hostLog.slice(-12000)));console.error('CHROME',chromeLog.slice(-4000));process.exitCode=1;}
finally{await writeFile(join(root,'execution.json'),JSON.stringify({checks,requests,analysisRequests,timeline},null,2));await writeFile(join(root,'host.log'),hostLog);cdp?.close?.();chrome?.kill();host?.kill();server.close();}
