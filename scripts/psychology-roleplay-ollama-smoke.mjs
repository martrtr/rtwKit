// Real-provider acceptance: attributed group dialogue and private cognition.
// Read transcript.txt and cognition.json to assess narrative behavior;
// successful transport and two actor IDs alone do not prove narrative quality.
// Set RTWKIT_PSYCHOLOGY_COST_ONLY=1 for a single combined analysis of the opening exchange.
// RTWKIT_SMOKE_UPSTREAM can point to a trusted local OpenAI-compatible test proxy.
// RINTAWA_BINARY=/path/to/rintawa RTWKIT_SMOKE_ARTIFACTS=target/local-kit \
// RTWKIT_EVIDENCE_ROOT=/absolute/evidence/dir node scripts/psychology-roleplay-ollama-smoke.mjs
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {appendFile,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';

const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'psychology-roleplay-')),home=join(root,'home');
console.log('EVIDENCE',root);
const checks=[],requests=[],timeline=[],streams=[];
const recordCheck=checks.push.bind(checks);checks.push=(...items)=>{console.log('PASS',...items);return recordCheck(...items);};
let host,chrome,cdp,rpc,admin,world,hostLog='',chromeLog='';
const server=createServer((request,response)=>{let bytes='';request.on('data',b=>bytes+=b);request.on('end',async()=>{
 try{
 const body=JSON.parse(bytes),system=body.messages[0].content,directing=system.startsWith('Choose the next public response');
 const fields=body.response_format?.json_schema?.schema?.properties;
 const kind=directing?'direction':fields?.cognition?'psychology':fields?.entities?'world-atlas':body.response_format?'other-structured':'output';
 const requestIndex=requests.length;
 requests.push({directing,kind,body});console.log('AI_REQUEST',kind);
  const start=Date.now();body.model=process.env.RTWKIT_OLLAMA_MODEL??'qwen3.5:4b-q4_K_M';
  assert.equal(body.stream_options?.include_usage,true,"provider adapter requests actual token usage");
  const controller=new AbortController();response.on('close',()=>controller.abort());const upstream=await fetch(process.env.RTWKIT_SMOKE_UPSTREAM??'http://127.0.0.1:11434/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(305000)])});
  assert.equal(upstream.status,200,'real provider HTTP status');response.writeHead(200,{'content-type':'text/event-stream'});
  let first=null,firstContent=null,responseBytes=0,pending='',usage=null;
  const decoder=new TextDecoder(),chunks=[];
  const observeLine=line=>{
   if(!line.startsWith('data:')||line.includes('[DONE]'))return;
   let choices;try{const packet=JSON.parse(line.slice(5));choices=packet.choices??[];if(packet.usage!=null)usage=packet.usage;}catch{return;}
   if(firstContent===null&&choices.some(c=>typeof c.delta?.content==='string'&&c.delta.content.length>0))firstContent=Date.now()-start;
   chunks.push(...choices);
  };
  for await(const chunk of upstream.body){
   if(first===null)first=Date.now()-start;
   responseBytes+=chunk.length;pending+=decoder.decode(chunk,{stream:true});
   const lines=pending.split('\n');pending=lines.pop();for(const line of lines)observeLine(line);
   response.write(chunk);
  }
  pending+=decoder.decode();for(const line of pending.split('\n'))observeLine(line);
  response.end();console.log('REAL_CONTENT',JSON.stringify({directing,kind,text:chunks.map(c=>c.delta?.content??'').join(''),finish:chunks.map(c=>c.finish_reason).filter(Boolean)}));
  // Proxy latency to the first nonempty content delta, not browser paint latency.
  const stream={requestIndex,directing,kind,firstChunkMillis:first,firstContentDeltaMillis:firstContent,totalMillis:Date.now()-start,bytes:responseBytes,usage,finishReasons:chunks.map(c=>c.finish_reason).filter(Boolean)};
  streams.push(stream);console.log('REAL_STREAM',JSON.stringify(stream));return;
 }catch(error){console.error('PROXY_ERROR',String(error));response.end();requests.push({error:String(error)});}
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
const readMethods=new Set(['get-cognition','get-subscription','describe','allocate','status','get','get-setup','get-roles','get-narrator','get-execution','get-scene','get-context-members','recent','list','get-enrollment-policy']);
async function call(channel,point,method,args={}){
 const deadline=Date.now()+30000;
 for(;;){try{return await callOnce(channel,point,method,args);}catch(error){
  if(!readMethods.has(method)||Date.now()>=deadline||!/unavailable|limit-exceeded|queue-full/.test(String(error)))throw error;
  console.log('OBSERVE_RETRY',method,String(error));await pause(80);
 }}
}
const channels=new Map();
async function channel(title,scope=world){const key=String(scope)+title;if(channels.has(key))return channels.get(key);const view=await eventually(async()=>(await admin('ui.list')).find(v=>v.worldId===scope&&v.title===title),'view '+title,45000);const mounted=await admin('ui.mount',{id:view.id});channels.set(key,mounted.channel);return mounted.channel;}
async function mutate(channel,point,method,args){const operation=await call(channel,point,method,args);try{let result;await eventually(async()=>{result=await call(channel,point,'status',{operation:operation.operation});return result.status!=='pending';},method+' completion',360000);assert.equal(result.status,'committed',JSON.stringify(result));return result;}finally{await call(channel,point,'release',{operation:operation.operation}).catch(()=>{});}}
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
async function runSmoke(){
 const runtime=install('web-runtime',{runtime:['background-task','loopback-listen']});
 await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtime)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
 install('web-ui',{settings:['background-task'],shell:['background-task','world-session-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});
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
 await call(settings,'rintawa/ai-provider/v1','add-connection',{label:'Local fixture',template:'ollama',config:{baseUrl:origin+'/v1',model:'fixture',requiresApiKey:false,maxOutputTokens:2048,requestTimeoutSeconds:300,temperature:0,thinking:false}});
 await admin('world-sessions.set-active',{worldId:world,active:true});
 // Manual-analysis regression deliberately isolates the prior explicit workflow.
 // Disable default enrollment before any Character/Scene creation; no race with
 // manual pair creation or automatic inference in this fixture.
 const memory=await channel('Psychology'),mp='rintawa/memory/v1',subscriptions=[],cognitionSnapshots=[];
 const enrollmentPolicy=await call(memory,mp,'get-enrollment-policy');
 if(enrollmentPolicy.enabled)await mutate(memory,mp,'begin-set-enrollment-policy',{expectedRevision:enrollmentPolicy.revision,enabled:false});
 assert.equal((await call(memory,mp,'get-enrollment-policy')).enabled,false);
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
 const personality=await document('Дерзкая, перебивает, скрывает тревогу за Кор за колкостями. Хочет убедить Кор остаться в безопасности. Не признаётся в заботе легко.');
 await mutate(character,ap,'begin-ensure-profile',{itemId:actorId,profile:{revision:'0',name:'Кая',description:await document('Молодая женщина, подруга Кор.'),personality,portrait:null}});
 const groupScene=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:groupScene.scene.revision,itemId:actorId});
 const secondActorId=(await ac('allocate',{count:1}))[0];
 await mutate(character,ap,'begin-ensure-profile',{itemId:secondActorId,profile:{revision:'0',name:'Кор',description:await document('Молодая женщина, подруга Каи.'),personality:await document('Грустная и упрямая. Хочет сама решать, куда идти. Воспринимает контроль как недоверие. Ценит честные извинения, но не меняет отношение мгновенно.'),portrait:null}});
 const updatedScene=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:updatedScene.scene.revision,itemId:secondActorId});

 const thirdActorId=(await ac('allocate',{count:1}))[0];
 await mutate(character,ap,'begin-ensure-profile',{itemId:thirdActorId,profile:{revision:'0',name:'Лея',description:await document('Женщина, знакомая Каи и Кор.'),personality:await document('Спокойная подруга. Не любит решать за других. Помогает договориться конкретным предложением, но не читает чужих мыслей.'),portrait:null}});
 const thirdScene=await sc('get-scene',{sceneId:conversationId});
 await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:thirdScene.scene.revision,itemId:thirdActorId});

 if(process.env.RTWKIT_ACTOR_STATE==='1'){
  const providers=await rpc(chat,'runtime-context.selected-providers',{id:'example.actor-state',version:1});
  assert.equal(providers.length,1,'independent actor-state extension installed alongside Memory');
  const handle=await admin('world-sessions.begin-command',{worldId:world,owner:providers[0],schema:'example.actor-state.configure@1',payload:JSON.stringify({itemId:'c0e36869-031b-4340-9ebf-c85078eb5ef3',expectedRevision:null,config:{revision:'1',observerId:actorId,conversationId,enabled:true,privateNote:'PRIVATE_ACTOR_STATE_SENTINEL: hesitant around sudden noises',baseline:3}})});
  let terminal=false;
  try{let result;await eventually(async()=>{result=await admin('world-sessions.poll-command',{handle});terminal=result.status!=='pending';return terminal;},'author additive state');assert.equal(result.status,'committed',JSON.stringify(result));}finally{if(!terminal)await admin('world-sessions.close-command',{handle}).catch(()=>{});}
 }
 async function snapshotPsychology(pair,round){
  const sub=await call(memory,mp,'get-subscription',{subscriptionId:pair.subscriptionId});
  const state=await call(memory,mp,'get-cognition',{characterId:pair.observerId});
  assert.equal(sub.id,pair.subscriptionId);assert.equal(sub.observerId,pair.observerId);
  assert.equal(sub.conversationId,conversationId);assert.equal(state.characterId,pair.observerId);
  assert.equal(sub.enabled,true);assert.equal(sub.narrationEnabled,true);assert.equal(state.state?.enabled,true);
  cognitionSnapshots.push({...pair,round,afterRequestCount:requests.length,subscriptionRevision:sub.revision,checkpoint:sub.lastEntryId,state});
 }
 for(const observerId of [actorId,secondActorId,thirdActorId]){
  const subscriptionId=(await call(memory,mp,'allocate',{count:1}))[0];
  await mutate(memory,mp,'begin-create-subscription',{subscriptionId,observerId,conversationId});
  let sub=await call(memory,mp,'get-subscription',{subscriptionId});
  await mutate(memory,mp,'begin-configure-cognition',{characterId:observerId,expectedStateRevision:null,enabled:true,value:null});
  sub=await call(memory,mp,'get-subscription',{subscriptionId});
  await mutate(memory,mp,'begin-set-narration',{subscriptionId,expectedRevision:sub.revision,enabled:true});
  const pair={subscriptionId,observerId};subscriptions.push(pair);
  await snapshotPsychology(pair,0);
 }
 async function processPsychology(round){
  for(const pair of subscriptions){
   const sub=await call(memory,mp,'get-subscription',{subscriptionId:pair.subscriptionId});
   await mutate(memory,mp,'begin-process',{subscriptionId:pair.subscriptionId,expectedRevision:sub.revision});
   await snapshotPsychology(pair,round);
  }
  await writeFile(join(root,'cognition.json'),JSON.stringify(cognitionSnapshots,null,2));
 }
 const eligibleActors=new Set([actorId,secondActorId,thirdActorId,roles.narratorId]);
 function assertPublicReplies(rows,receipt){
  assert.equal(receipt.result?.value?.outputs,rows.length,'publication count matches the completed narrative receipt');
  assert.ok(rows.every(row=>row.message.role==='assistant'&&eligibleActors.has(row.attribution?.actorId)&&row.message.text.trim()),'each publication is a nonempty eligible actor message');
 }
 const beforeGroup=await cc('recent',{conversationId}),groupIds=await cc('allocate',{count:2});
 await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:groupIds[0],entryId:groupIds[1],expectedConversationRevision:beforeGroup.conversation.revision,expectedLastEntryId:beforeGroup.conversation.lastEntryId,text:(process.env.RTWKIT_ACTOR_STATE==='1'?'[ACTOR_STATE_EVENT] ':'')+'Кая, Кор, поговорите друг с другом: Кор хочет уйти одна под дождь, а Кая против. Я пока послушаю.',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Март',generatedBy:null}});
 const groupOperation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:groupIds[0]}}}});
 let groupAfter=null,groupResult;
 try{await eventually(async()=>{groupResult=await call(chat,ep,'status',{operation:groupOperation.operation,after:groupAfter});if(groupResult.progress?.length){timeline.push(...groupResult.progress);groupAfter=groupResult.next;return false;}return groupResult.status!=='pending';},'Group inference',920000);}finally{await call(chat,ep,'release',{operation:groupOperation.operation}).catch(()=>{});}
 assert.equal(groupResult.status,'completed',JSON.stringify(groupResult));
 const groupMessages=(await cc('recent',{conversationId})).items.slice(beforeGroup.items.length+1);
 assertPublicReplies(groupMessages,groupResult);
 if(process.env.RTWKIT_PSYCHOLOGY_COST_ONLY==='1'){
  assert.ok(groupMessages.length,'opening exchange must publish a reply');
  const pair=subscriptions[0],{subscriptionId,observerId}=pair;
  const {state}=await call(memory,mp,'get-extraction',{subscriptionId});
  const sub=await call(memory,mp,'get-subscription',{subscriptionId});
  await mutate(memory,mp,'begin-configure-extraction',{subscriptionId,expectedRevision:sub.revision,settings:{...state.settings,enabled:true}});
  await mutate(memory,mp,'begin-configure-cycles',{characterId:observerId,expectedStateRevision:null,enabled:true,settings:{batchSize:8,interpretation:'',temperament:'',values:[],traits:[],reactivityPercent:100,baseline:{valence:0,activation:0,dominance:0,stress:0},recoverySeconds:{valence:60,activation:120,dominance:240,stress:300}}});
  const configured=await call(memory,mp,'get-subscription',{subscriptionId});
  const before=requests.length;
  await mutate(memory,mp,'begin-process',{subscriptionId,expectedRevision:configured.revision});
  await snapshotPsychology(pair,1);
  assert.ok(cognitionSnapshots.at(-1).checkpoint);
  assert.equal(streams.filter(s=>s.requestIndex>=before&&s.kind==='psychology').length,1);
  // Capture a normal reply after the update, for same-turn prompt A/B replay.
  const basis=await cc('recent',{conversationId}),ids=await cc('allocate',{count:2});
  await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:basis.conversation.revision,expectedLastEntryId:basis.conversation.lastEntryId,text:'Кая, чего ты сейчас боишься?',attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Март',generatedBy:null}});
  const replyStart=requests.length;
  const op=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:{...configuration.config,maxOutputs:1},request:{conversationId,trigger:{kind:'message',messageId:ids[0]}}}});
  try{
   let receipt,after=null;
   await eventually(async()=>{
    receipt=await call(chat,ep,'status',{operation:op.operation,after});
    if(receipt.progress?.length){after=receipt.next;return false;}
    return receipt.status!=='pending';
   },'Reply after psychology update',360000);
   assert.equal(receipt.status,'completed',JSON.stringify(receipt));
  }finally{await call(chat,ep,'release',{operation:op.operation}).catch(()=>{});}
  const reply=requests.slice(replyStart).find(r=>r.kind==='output');
  assert.ok(reply?.body.messages.some(m=>m.content.includes("Selected observer's subjective memory and psychology")));
  for(const {usage} of streams){
   assert.ok(Number.isInteger(usage?.prompt_tokens)&&usage.prompt_tokens>0);
   assert.ok(Number.isInteger(usage.completion_tokens)&&usage.completion_tokens>0);
   assert.equal(usage.total_tokens,usage.prompt_tokens+usage.completion_tokens);
  }
  await writeFile(join(root,'token-usage.json'),JSON.stringify({
   model:requests.find(r=>r.body)?.body.model,
   observerCount:1,
   analyzedSourceEntries:basis.items.length,
   calls:streams.map(({kind,usage,totalMillis})=>({kind,usage,totalMillis})),
   totalPromptTokens:streams.reduce((n,s)=>n+s.usage.prompt_tokens,0),
   totalCompletionTokens:streams.reduce((n,s)=>n+s.usage.completion_tokens,0)
  },null,2));
  checks.push('One combined inference commits an observer checkpoint and provider reports prompt and completion tokens for every call');
  return;
 }
 assert.ok(groupMessages.length>=2,'actual conversation needs reciprocal replies');
 assert.ok(groupMessages.some(row=>row.attribution.actorId===actorId)&&groupMessages.some(row=>row.attribution.actorId===secondActorId),'addressed NPCs have distinct replies');
 console.log('REAL_MESSAGES',JSON.stringify(groupMessages.map(row=>({name:row.attribution.name,text:row.message.text}))));
 console.log('PASS real provider full-stack exchange',groupMessages.length);
 for(let turn=1;turn<=6;turn++){
  if(turn<6)await processPsychology(turn);
  const intervention=turn===3?'Лея, помоги им договориться, но не решай за них.':turn===4?'Кая, Кор говорит, что ей больно от твоего недоверия. Объясни, чего ты боишься.':turn===6?'Пожалуйста, остановите разговор. Теперь я сам решу, что делать дальше; дождитесь моего решения.':null;
  let userMessageId=null;
  if(intervention){
   const previous=await cc('recent',{conversationId}),ids=await cc('allocate',{count:2});
   await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:previous.conversation.revision,expectedLastEntryId:previous.conversation.lastEntryId,text:intervention,attachments:[],attribution:{kind:'player',actorId:roles.playerId,name:'Март',generatedBy:null}});
   userMessageId=ids[0];
  }
  const basis=await cc('recent',{conversationId});
  const op=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:userMessageId?{kind:'message',messageId:userMessageId}:{kind:'continue',expectedRevision:basis.conversation.revision,expectedHead:basis.conversation.lastEntryId}}}});
  let next=null,receipt;
  try{await eventually(async()=>{receipt=await call(chat,ep,'status',{operation:op.operation,after:next});if(receipt.progress?.length){timeline.push(...receipt.progress);next=receipt.next;return false;}return receipt.status!=='pending';},'Continue '+turn,920000);}finally{await call(chat,ep,'release',{operation:op.operation}).catch(()=>{});}
  console.log('CONTINUE_RESULT',turn,JSON.stringify(receipt));
  assert.equal(receipt.status,'completed',JSON.stringify(receipt));
  const transcript=(await cc('recent',{conversationId})).items,publications=transcript.slice(basis.items.length);
  console.log('CONTINUE_MESSAGES',turn,JSON.stringify(publications.map(row=>({name:row.attribution.name,text:row.message.text}))));
  await writeFile(join(root,'transcript.json'),JSON.stringify(transcript,null,2));
  await writeFile(join(root,'transcript.txt'),transcript.map(row=>row.attribution.name+'\n'+row.message.text).join('\n\n'));
  assertPublicReplies(publications,receipt);
  if(turn===1)assert.ok(publications.length>0,'first Continue produces another independent actor reply');
  if(turn===3)assert.equal(publications[0]?.attribution.actorId,thirdActorId,'direct address to Leia routes to Leia first');
  if(turn===4)assert.equal(publications[0]?.attribution.actorId,actorId,'direct address to Kaya routes to Kaya first');
  if(turn===6)assert.equal(publications.length,0,'explicit player decision pause ends without manufacturing NPC replies');
 }

 if(process.env.RTWKIT_ACTOR_STATE==='1'){
  let hits=0;
  for(const request of requests.filter(r=>r.body)){
   const selection=request.body.messages.findLast(m=>m.role==='user'&&m.content.includes('"currentResponse"'));
   const serialized=JSON.stringify(request.body);
   if(selection && JSON.parse(selection.content).currentResponse.name==='Кая'){
    assert.ok(serialized.includes('PRIVATE_ACTOR_STATE_SENTINEL')&&serialized.includes('Fictional stress score 5/10.'));
    hits++;
   }else if(request.directing||selection){assert.ok(!serialized.includes('PRIVATE_ACTOR_STATE_SENTINEL'),'private addon state does not leak to routing or another actor');}
  }
  assert.ok(hits>0);
  checks.push('Independent actor-state extension composes alongside Memory with selected-actor isolation');
 }
 // Examine actual model-visible context, not mere field names or private
 // validation metadata. Reconcile each request with the most recent captured
 // owner state before it; later batches may legitimately modify that state.
 const memoryPrefix="Selected observer's subjective memory and psychology (not shared knowledge or objective truth):\n";
 function memoryFacts(context){
  return (context??[]).filter(row=>row.schema==='rintawa.context.facts@1'&&row.value?.text?.startsWith(memoryPrefix))
   .map(row=>({payload:JSON.parse(row.value.text.slice(memoryPrefix.length)),sourceRefs:row.value.sourceRefs}));
 }
 let committedProjectionHits=0,observedActors=new Set();
 for(const [requestIndex,request] of requests.entries()){
  if(!request.body)continue;
  const messages=request.body.messages;
  if(request.directing){
   const publicContext=JSON.parse(messages.findLast(m=>m.role==='user').content).publicContext;
   assert.equal(memoryFacts(publicContext.context).length,0,'public direction never receives private Memory context');
   continue;
  }
  if(request.kind!=='output')continue;
  const selection=JSON.parse(messages.findLast(m=>m.role==='user'&&m.content.includes('"currentResponse"')).content).currentResponse;
  const data=messages.find(m=>m.role==='user'&&m.content.startsWith('Narrative data: '));
  assert.ok(data,'model receives descriptive narrative data');
  const facts=memoryFacts(JSON.parse(data.content.slice('Narrative data: '.length)).context);
  assert.ok(facts.length<=1,'one output cannot receive another observer\'s Memory contribution');
  for(const {payload,sourceRefs} of facts){
   assert.equal(sourceRefs,undefined,'transport source refs are not model-visible');
   for(const key of ['observerId','subscriptionId','subscriptionRevision','checkpoint','conversationId'])
    assert.equal(Object.hasOwn(payload,key),false,'private storage field: '+key);
   const observer=new Map([['Кая',actorId],['Кор',secondActorId],['Лея',thirdActorId]]).get(selection.name);
   assert.ok(observer,'only a configured observer can disclose private state');
   const captured=cognitionSnapshots.findLast(s=>s.observerId===observer&&s.afterRequestCount<=requestIndex);
   assert.ok(captured,'observer state was captured before this output');
   const {relationships,...expected}=captured.state.state.value;
   const {relationships:projected=[],...visible}=payload.cognition??{};
   assert.deepEqual(visible,Object.fromEntries(Object.entries(expected).filter(([,v])=>v!==''&&(!Array.isArray(v)||v.length))),'prompt uses the selected observer’s committed cognition');
   assert.ok(projected.length<=4);
   for(const {targetId,perception,stance,unresolvedTension,...fields} of projected){
    const original=relationships.find(r=>r.targetId===targetId);
    assert.ok(original);
    assert.deepEqual([perception??'',stance??'',unresolvedTension??''],[original.perception,original.stance,original.unresolvedTension]);
    assert.ok(Object.keys(fields).every(key=>key==='attitude'));
   }
   observedActors.add(observer);
   if(BigInt(captured.state.state.revision)>1n&&
      (visible.beliefs?.length||visible.activeGoal?.trim()||visible.focus?.trim()||visible.tension?.trim()||projected.length)){
    committedProjectionHits++;
   }
  }
 }
 assert.ok(cognitionSnapshots.some(s=>s.state.state?.value?.relationships?.length),'real analysis forms a directed relationship');
 assert.ok(cognitionSnapshots.some(a=>a.round>0&&a.checkpoint&&cognitionSnapshots.some(b=>
  b.round===a.round&&b.observerId!==a.observerId&&b.checkpoint===a.checkpoint&&
  JSON.stringify(b.state.state.value)!==JSON.stringify(a.state.state.value))),'two observers form different interpretations at the same source checkpoint');
 assert.ok(committedProjectionHits>0,'a nonempty committed cognition update reaches its selected observer\'s later prompt');
 assert.ok(observedActors.size>=2,'multiple actor outputs exercise selected-observer projection');
 checks.push('Manual Memory owner API processing yields distinct subjective cognition; projected cognition reaches selected actor only, never public direction');
 checks.push('Three NPCs speak, first Continue publishes, two direct addresses route to their recipients, explicit player pause publishes nothing');
 // Automatic after-reply processing and the scene-setup button are separate
 // acceptance paths; this harness deliberately uses manual owner API processing.

}
try{await runSmoke();}catch(error){console.error('FAIL real provider full-stack exchange',error);console.error('HOST',redact(hostLog.slice(-4000)));process.exitCode=1;}
finally{await writeFile(join(root,'execution.json'),JSON.stringify({checks,requests,timeline,streams},null,2));await writeFile(join(root,'host.log'),hostLog);cdp?.close?.();chrome?.kill();host?.kill();server.close();}
