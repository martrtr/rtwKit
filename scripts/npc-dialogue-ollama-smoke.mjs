// Real-provider acceptance test: isolated Core/World, Russian NPC exchange and
// two Continue operations. Read transcript.txt to assess prose and agency;
// successful transport and two actor IDs alone do not prove narrative quality.
// RINTAWA_BINARY=/path/to/rintawa RTWKIT_SMOKE_ARTIFACTS=target/local-kit \
// RTWKIT_EVIDENCE_ROOT=/absolute/evidence/dir node scripts/npc-dialogue-ollama-smoke.mjs
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';

// Paired diagnostic mode consumes the reference fixture directly, avoiding
// drifting cards/actions. It is a capabilities-disabled cost probe, not a
// native UI quality gate.
if(process.argv.includes('--paired-dry-run')){
 const {validateFixture}=await import('./recovery-paired-provider.mjs');validateFixture();process.exit(0);
}
if(process.env.RTWKIT_MATCH_SOW==='1'){
 const script=fileURLToPath(new URL('./product-recovery-browser.mjs',import.meta.url));
 const result=spawnSync(process.execPath,[script],{stdio:'inherit',env:process.env});
 process.exit(result.status??1);
}
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'execution-roleplay-')),home=join(root,'home');
console.log('EVIDENCE',root);
const checks=[],requests=[],timeline=[],streams=[];
const recordCheck=checks.push.bind(checks);checks.push=(...items)=>{console.log('PASS',...items);return recordCheck(...items);};
let host,chrome,cdp,rpc,admin,world,hostLog='',chromeLog='';
const server=createServer((request,response)=>{let bytes='';request.on('data',b=>bytes+=b);request.on('end',async()=>{
 try{
 const body=JSON.parse(bytes),directing=body.messages[0].content.startsWith('Choose the next public response');
 requests.push({directing,body});assert.equal(body.max_tokens,1024,'inference respects saved ceiling');console.log('AI_REQUEST',directing?'direction':'output');
  const start=Date.now();body.model=process.env.RTWKIT_OLLAMA_MODEL??'qwen3.5:4b-q4_K_M';
  const controller=new AbortController();response.on('close',()=>controller.abort());const upstream=await fetch('http://127.0.0.1:11434/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(95000)])});
  assert.equal(upstream.status,200,'real Ollama HTTP status');response.writeHead(200,{'content-type':'text/event-stream'});
  let first=null,responseBytes=0,raw='';for await(const chunk of upstream.body){if(first===null)first=Date.now()-start;responseBytes+=chunk.length;raw+=Buffer.from(chunk).toString('utf8');response.write(chunk);}
  response.end();const chunks=raw.split('\n').filter(line=>line.startsWith('data:')&&!line.includes('[DONE]')).flatMap(line=>{try{return JSON.parse(line.slice(5)).choices??[]}catch{return[]}});console.log('REAL_CONTENT',JSON.stringify({directing,text:chunks.map(c=>c.delta?.content??'').join(''),finish:chunks.map(c=>c.finish_reason).filter(Boolean)}));const stream={directing,firstChunkMillis:first,totalMillis:Date.now()-start,bytes:responseBytes};streams.push(stream);console.log('REAL_STREAM',JSON.stringify(stream));return; }catch(error){response.end();requests.push({error:String(error)});}
 });});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
function cli(...args){const command=[core,'--home',home,...args];const r=spawnSync(command[0],command.slice(1),{encoding:'utf8'});assert.equal(r.status,0,`${args[0]}: ${r.stderr}`);return r.stdout;}
function install(slug,components){const id=/^instance = (.+)$/m.exec(cli('install',join(artifacts,slug+'.rtw')))[1];for(const[component,permissions]of Object.entries(components))for(const permission of permissions)cli('grant-runtime',id,component,permission);return id;}
async function connect(){
 await cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let root,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=()=>reject(Error('auth'));ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){root=v.channel;resolve();return;}const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}};});window.__rpc=(channel,method,args={})=>new Promise((resolve,reject)=>{const id=String(++n),timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timeout '+method));},30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel:channel==='ROOT'?root:channel,method,args}));});window.__fixtureReplies=new Map();window.__close=()=>ws.close();})()`);
 let sequence=0;
 return async(channel,method,args={})=>{const id=++sequence;await cdp.evaluate(`void window.__rpc(${JSON.stringify(channel)},${JSON.stringify(method)},${JSON.stringify(args)}).then(value=>window.__fixtureReplies.set(${id},{ok:true,value}),error=>window.__fixtureReplies.set(${id},{ok:false,code:error.message}))`);const reply=await eventually(()=>cdp.evaluate(`window.__fixtureReplies.get(${id})??null`),method,35000);await cdp.evaluate(`window.__fixtureReplies.delete(${id})`);if(!reply.ok)throw Error(reply.code);return reply.value;};
}
async function callOnce(channel,point,method,args={}){
 const handle=await rpc(channel,'transport.begin-query',{point,payload:Buffer.from(JSON.stringify({method,...args})).toString('base64')});
 try{let result;await eventually(async()=>{const rows=await rpc(channel,'transport.poll-query',{handle});if(rows===null)return false;if(!rows.length)throw Error('unavailable');assert.equal(rows.length,1,`${method}: exactly one owner reply`);result=JSON.parse(Buffer.from(rows[0],'base64').toString());return true;},method,30000);if(!result.ok)throw Error(result.error.code);return result.value;}
 finally{await rpc(channel,'transport.close-query',{handle}).catch(()=>{});}
}
// A transient read/allocation failure may be observed again. Never repeat begin,
// configuration or another mutation after its admission became uncertain.
const readMethods=new Set(['describe','allocate','status','get','get-setup','get-roles','get-narrator','get-execution','get-scene','get-context-members','recent','list']);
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
 await rpc(channel,'user-resources.append-upload',{handle,bytes:bytes.toString('base64')});return rpc(channel,'user-resources.finish-upload',{handle});
}
async function document(text,mediaType='text/plain'){
 const resource=await upload(narrator,text,mediaType==='text/plain'?'story.txt':'draft.json',mediaType);
 const result=await mutate(narrator,np,'begin-store-document',{resource});return result.asset;
}
async function freshWorld(){
 const templateFile=join(artifacts,process.env.RTWKIT_TEMPLATE_FILE??'TextRoleplay.rtw');
 const digest=/^digest = (sha256:[0-9a-f]+)$/m.exec(cli('package-install',templateFile))[1];
 return /^world = (.+)$/m.exec(cli('world-create','--template',digest,'--approve-runtime-permissions'))[1];
}
try{
 install('web-runtime',{runtime:['background-task','loopback-listen']});
 install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','world-session-write','runtime-policy-write'],home:['background-task','world-session-read']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 install('ai-provider',{backend:['background-task','http-request','published-preference-read','published-preference-write','shared-credential-read'],settings:['background-task']});
 world=await freshWorld();
 const composition=await readFile(join(home,'worlds',world,'composition.toml'),'utf8');
 const ai=/instance-id = "([^"]+)"/.exec(composition.split('[[activations]]').find(row=>row.includes('subject = "rintawa.rtwkit.ai-provider"')))[1];
 cli('grant-http-origin',ai,'backend',origin,'--scope','world:'+world);
 host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});host.stdout.on('data',b=>hostLog+=b);host.stderr.on('data',b=>hostLog+=b);
 const launch=await eventually(()=>{if(host.exitCode!==null)throw Error(hostLog);return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostLog)?.[1];},'Host launch',60000);
 const profile=await mkdtemp(join(tmpdir(),'rtw-native-roleplay-chrome-'));
 chrome=spawn(process.env.CHROMIUM_BINARY??'chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{env:{...process.env,TMPDIR:'/tmp'},stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeLog+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}},'Chromium');
 const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of ['Runtime.enable','Page.enable','Log.enable'])await cdp.call(method);
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();rpc=await connect();admin=(method,args={})=>rpc('ROOT',method,args);
 const settings=await channel('Ai Provider',null);
 await call(settings,'rintawa/ai-provider/v1','add-connection',{label:'Local fixture',template:'ollama',config:{baseUrl:origin+'/v1',model:'fixture',requiresApiKey:false,maxOutputTokens:1024,temperature:0,thinking:false}});
 await admin('world-sessions.set-active',{worldId:world,active:true});
 narrator=await channel('Narrator');chat=await channel('Chat');character=await channel('Characters');scenes=await channel('Scenes');
 const initial=await nc('get-setup');assert.equal(initial.setup.phase,'draft');
 const opening=await document('В комнате тихо. За окном шумит дождь.');
 const instructions=null;
 const draft={narration:'group',title:'Разговор Каи и Кор',story:{narrator:{name:'Рассказчик (исекай гой)',description:null,personality:null,portrait:null,promptName:'Рассказчик (исекай гой)',instructions,postHistoryInstructions:null,dialogueExamples:null},scenario:null,openings:[{id:'primary',text:opening,groupOnly:false}],lore:[],source:null,report:{unsupported:[]}},player:{revision:'0',name:'Март',description:null,personality:null,portrait:null},openingId:'primary',sceneDescription:'Комната, за окном идёт дождь. Кая и Кор стоят у окна.',acceptedLimitations:false};
 const draftRef=await document(JSON.stringify(draft),'application/json');
 await mutate(narrator,np,'begin-save-draft',{expectedRevision:initial.setup.revision,draft:draftRef});
 const saved=await nc('get-setup');assert.equal(saved.setup.phase,'draft');
 await mutate(narrator,np,'begin-finalize',{expectedRevision:saved.setup.revision,loreCount:0});
 assert.equal((await nc('get-setup')).setup.phase,'finalizing');
 const ready=await mutate(narrator,np,'begin-finalize',{});
 assert.equal((await nc('get-setup')).setup.phase,'ready');
 const roles=await nc('get-roles'),conversationId=ready.conversationId;
 assert.equal(roles.narratorId!==roles.playerId,true);
 const characters=await ac('list');assert.deepEqual(new Set(characters.items.map(row=>row.id)),new Set([roles.narratorId,roles.playerId]));
 assert.deepEqual(new Set((await sc('get-context-members',{itemId:conversationId})).items),new Set([roles.narratorId,roles.playerId]));
 const scene=await sc('get-scene',{sceneId:conversationId});assert.equal(scene.scene.title,'Разговор Каи и Кор');
 const recent=await cc('recent',{conversationId});assert.equal(recent.items.length,1);assert.equal(recent.items[0].message.text,'В комнате тихо. За окном шумит дождь.');
 assert.equal(recent.items[0].attribution.actorId,roles.narratorId);
 assert.equal(recent.conversation.participants,undefined);
 checks.push('Custom setup creates exactly Narrator and player Character, one editable Scene and attributed opening');
 const configuration=await cc('get-execution');
 // Two output slots bound test duration; selection remains entirely model-driven.
 configuration.config={...configuration.config,maxOutputs:2};
 const actorId=(await ac('allocate',{count:1}))[0];
 const personality=await document('Дерзкая и любит перебивать');
 await mutate(character,ap,'begin-ensure-profile',{itemId:actorId,profile:{revision:'0',name:'Кая',description:null,personality,portrait:null}});
 const groupScene=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:groupScene.scene.revision,itemId:actorId});
 const secondActorId=(await ac('allocate',{count:1}))[0];
 await mutate(character,ap,'begin-ensure-profile',{itemId:secondActorId,profile:{revision:'0',name:'Кор',description:null,personality:await document('Вечно грустная'),portrait:null}});
 const updatedScene=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:updatedScene.scene.revision,itemId:secondActorId});
 const beforeGroup=await cc('recent',{conversationId}),groupIds=await cc('allocate',{count:2});
 await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:groupIds[0],entryId:groupIds[1],expectedConversationRevision:beforeGroup.conversation.revision,expectedLastEntryId:beforeGroup.conversation.lastEntryId,text:'А теперь поговорите пожалуйста друг с другом',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Март',generatedBy:null}});
 const groupOperation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:groupIds[0]}}}});
 let groupAfter=null,groupResult;
 try{await eventually(async()=>{groupResult=await call(chat,ep,'status',{operation:groupOperation.operation,after:groupAfter});if(groupResult.progress?.length){timeline.push(...groupResult.progress);groupAfter=groupResult.next;return false;}return groupResult.status!=='pending';},'Group inference',920000);}finally{await call(chat,ep,'release',{operation:groupOperation.operation}).catch(()=>{});}
 assert.equal(groupResult.status,'completed',JSON.stringify(groupResult));
 const groupMessages=(await cc('recent',{conversationId})).items.slice(beforeGroup.items.length+1);
 assert.ok(groupMessages.length>=2,'actual conversation needs reciprocal replies');
 assert.ok(groupMessages.some(row=>row.attribution.actorId===actorId)&&groupMessages.some(row=>row.attribution.actorId===secondActorId),'both NPCs have their own attributed replies');
 console.log('REAL_MESSAGES',JSON.stringify(groupMessages.map(row=>({name:row.attribution.name,text:row.message.text}))));
 console.log('PASS real provider full-stack exchange',groupMessages.length);
 for(let turn=1;turn<=2;turn++){
  const basis=await cc('recent',{conversationId});
  const op=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'continue',expectedRevision:basis.conversation.revision,expectedHead:basis.conversation.lastEntryId}}}});
  let next=null,receipt;
  try{await eventually(async()=>{receipt=await call(chat,ep,'status',{operation:op.operation,after:next});if(receipt.progress?.length){timeline.push(...receipt.progress);next=receipt.next;return false;}return receipt.status!=='pending';},'Continue '+turn,920000);}finally{await call(chat,ep,'release',{operation:op.operation}).catch(()=>{});}
  console.log('CONTINUE_RESULT',turn,JSON.stringify(receipt));
  assert.equal(receipt.status,'completed',JSON.stringify(receipt));
  const transcript=(await cc('recent',{conversationId})).items;
  assert.ok(transcript.length>basis.items.length,'Continue must advance this ongoing NPC conversation');
  console.log('CONTINUE_MESSAGES',turn,JSON.stringify(transcript.slice(basis.items.length).map(row=>({name:row.attribution.name,text:row.message.text}))));
  await writeFile(join(root,'transcript.json'),JSON.stringify(transcript,null,2));
  await writeFile(join(root,'transcript.txt'),transcript.map(row=>row.attribution.name+'\n'+row.message.text).join('\n\n'));
 }
 checks.push('Russian NPC conversation and two Continue operations complete on real Ollama');

}catch(error){console.error('FAIL real provider full-stack exchange',error);console.error('HOST',redact(hostLog.slice(-4000)));process.exitCode=1;}
finally{await writeFile(join(root,'execution.json'),JSON.stringify({checks,requests,timeline,streams},null,2));await writeFile(join(root,'host.log'),hostLog);cdp?.close?.();chrome?.kill();host?.kill();server.close();}
