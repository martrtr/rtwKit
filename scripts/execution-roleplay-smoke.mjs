import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
const core=process.env.RINTAWA_BINARY,artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
if(!core||!artifacts)throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'execution-roleplay-')),home=join(root,'home');
console.log('EVIDENCE',root);
const checks=[],requests=[],analysisRequests=[],timeline=[],counts=new Map(),held=new Map();
const recordCheck=checks.push.bind(checks);checks.push=(...items)=>{console.log('PASS',...items);return recordCheck(...items);};
let host,chrome,cdp,rpc,admin,world,hostLog='',chromeLog='';
const emit=(response,text,finish=true,finishReason='stop')=>{response.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:finish?finishReason:null}]})}\n\n`);if(finish)response.end('data: [DONE]\n\n');};
const server=createServer((request,response)=>{let bytes='';request.on('data',b=>bytes+=b);request.on('end',()=>{
 try{
 const body=JSON.parse(bytes);
 if(body.response_format?.type==='json_schema'){
  const schema=body.response_format.json_schema.schema;
  assert.equal(schema.properties.affect.type,'null');assert.equal(schema.properties.recollections.maxItems,0);
  analysisRequests.push({body});response.writeHead(200,{'content-type':'text/event-stream'});
  emit(response,JSON.stringify({affect:null,cognition:{kind:'no-change'},recollections:[]}));return;
 }
 const system=body.messages[0].content,text=body.messages.map(m=>m.content).join('\n'),mode=[...text.matchAll(/CASE:([a-z-]+)/g)].at(-1)?.[1]??'single';
 const directing=system.startsWith('Choose the next public response'),index=counts.get(mode)??{direction:0,output:0};counts.set(mode,index);
 requests.push({mode,directing,body});assert.equal(body.max_completion_tokens,256,'inference respects the saved connection limit');console.log('AI_REQUEST',mode,directing?'direction':'output');
 if((mode==='routing-rate-limit'&&directing&&index.direction===1)||(mode==='output-rate-limit'&&!directing&&index.output===1)){if(directing)index.direction++;else index.output++;response.writeHead(mode==='routing-rate-limit'?429:503,{'content-type':'application/json'});response.end('{"error":{"message":"fixture provider refusal"}}');return;}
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
 if(mode==='request-timeout'&&index.output===2){emit(response,'TIMEOUT_VISIBLE_PREFIX',false);held.set(mode,response);return;}
 if(mode==='stream-pair'){emit(response,index.output===1?'[Interrupter] FIRST_LIVE_PREFIX':'[Responder]: SECOND_LIVE_PREFIX',false);held.set(mode+'-'+index.output,response);return;}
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
 try{let result;await eventually(async()=>{const rows=await rpc(channel,'transport.poll-query',{handle});if(rows===null)return false;if(!rows.length)throw Error('unavailable');assert.equal(rows.length,1,`${method}: exactly one owner reply`);result=JSON.parse(Buffer.from(rows[0],'base64').toString());return true;},method,30000);if(!result.ok)throw Error(result.error.code);return result.value;}
 finally{await rpc(channel,'transport.close-query',{handle}).catch(()=>{});}
}
// A transient read/allocation failure may be observed again. Never repeat begin,
// configuration or another mutation after its admission became uncertain.
const readMethods=new Set(['describe','allocate','status','get','get-setup','get-roles','get-narrator','get-execution','get-scene','get-context-members','recent','list','list-subscriptions','get-enrollment-policy','get-subscription','get-cognition','automatic-status']);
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
 install('web-runtime',{runtime:['background-task','loopback-listen']});
 install('web-ui',{shell:['background-task','world-session-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});
 install('settings-ui',{settings:['background-task'],appearance:['background-task']});
 install('ai-provider',{backend:['background-task','http-request','published-preference-read','published-preference-write'],settings:['background-task']});
 world=await freshWorld();const initialWorld=world,tavernWorld=await freshWorld(),wizardWorld=await freshWorld();
 const composition=await readFile(join(home,'worlds',world,'composition.toml'),'utf8');
 const ai=/instance-id = "([^"]+)"/.exec(composition.split('[[activations]]').find(row=>row.includes('subject = "rintawa.rtwkit.ai-provider"')))[1];
 cli('grant-http-origin',ai,'backend',origin,'--scope','world:'+world);
 host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});host.stdout.on('data',b=>hostLog+=b);host.stderr.on('data',b=>hostLog+=b);
 const launch=await eventually(()=>{if(host.exitCode!==null)throw Error(hostLog);return /http:\/\/127\.0\.0\.1:\d+\/shell\/[^\s\x1b]+/.exec(hostLog)?.[0];},'Host launch',60000);
 const profile=await mkdtemp(join(tmpdir(),'rtw-native-roleplay-chrome-'));
 chrome=spawn(process.env.CHROMIUM_BINARY??'chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{env:{...process.env,TMPDIR:'/tmp'},stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeLog+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}},'Chromium');
 const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});for(const method of ['Runtime.enable','Page.enable','Log.enable'])await cdp.call(method);
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();rpc=await connect();admin=(method,args={})=>rpc('ROOT',method,args);
 const settings=await channel('Ai Provider',null);
 await call(settings,'rintawa/ai-provider/v1','add-connection',{label:'Local fixture',template:'ollama',config:{baseUrl:origin+'/v1',model:'fixture',requiresApiKey:false,maxOutputTokens:256,temperature:0,thinking:false}});
 await admin('world-sessions.set-active',{worldId:world,active:true});
 narrator=await channel('Narrator');chat=await channel('Chat');character=await channel('Characters');scenes=await channel('Scenes');
 if(process.env.RTWKIT_IMPORT_UI){
  await admin('world-sessions.set-metadata',{worldId:world,title:'Import UI',description:null,cover:null});
  await cdp.openWorld('Import UI');const frame=await eventually(async()=>(await cdp.panelContexts('.narrator-app'))[0],'wizard frame',30000);
  await cdp.waitText('Tavern Character Card',frame);
  if(process.env.RTWKIT_DROP_COVER)await cdp.evaluate(`(()=>{const send=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(message,...args){if(message?.method==='ui.world-cover.set')return;return send.call(this,message,...args);};})()`,frame);
  assert.equal(await cdp.evaluate(`document.querySelectorAll('input[type=file]').length`,frame),1,'Source exposes only the card picker');
  await cdp.waitText('Choose character card (.png or .json)',frame);
  const encoded=(await readFile(process.env.RTWKIT_IMPORT_UI)).toString('base64');
  await cdp.evaluate(`(()=>{const input=document.querySelector('input[type=file]');const bytes=Uint8Array.from(atob(${JSON.stringify(encoded)}),c=>c.charCodeAt(0));const transfer=new DataTransfer();transfer.items.add(new File([bytes],'your-wives.png',{type:'image/png'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`,frame,true);
  try{await eventually(()=>cdp.evaluate(`document.querySelector('#narrator-name')?.value==='Your Wives'`,frame),'UI card selected and editor populated',120000);}catch(e){console.error('WIZARD_BODY',await cdp.body(frame));throw e;}
  const saved=await nc('get-setup');assert.ok(saved.setup.draftRef,'imported UI draft persists');
  if(process.env.RTWKIT_DROP_COVER)await cdp.waitText('The cover update could not be confirmed. Your imported story is saved.',frame);
  else await eventually(async()=>!!(await admin('world-sessions.list-worlds')).find(w=>w.worldId===world).cover,'import cover',30000);
  await cdp.click('Source',frame);await cdp.waitText('Selected story: Your Wives',frame);
  await pause(500);await cdp.call('Page.reload');await cdp.waitShell();rpc=await connect();
  await cdp.openWorld('Import UI');
  const reopened=await eventually(async()=>(await cdp.panelContexts('.narrator-app'))[0],'reopened imported story',30000);
  await eventually(()=>cdp.evaluate(`document.querySelector('#narrator-name')?.value==='Your Wives'`,reopened),'saved import restores its editor after reload',30000);
  checks.push('File chooser persists PNG selection through cover acknowledgement loss and browser reload');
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
  await cdp.click('Workspace controls');await cdp.click('Split Characters');
  await eventually(async()=>{for(const frame of await cdp.panelContexts('.characters'))if(await cdp.evaluate(`Array.from(document.querySelectorAll('.character-portrait')).some(img=>img.complete&&img.naturalWidth>0)`,frame))return true;return false;},'Character portrait paints',30000);
  checks.push('Real PNG imports all 89 openings, finalizes with portrait; asset upload roundtrip and World/Character images paint');
 } else {
 const initial=await nc('get-setup');assert.equal(initial.setup.phase,'draft');
 const opening=await document('Hello {{player.name}}, I am {{narrator.name}}.');
 const instructions=await document('You are a thoughtful narrator.');
 const draft={title:'Native story',story:{narrator:{name:'Guide',description:null,personality:null,portrait:null,promptName:'Guide',instructions,postHistoryInstructions:null,dialogueExamples:null},scenario:null,openings:[{id:'primary',text:opening,groupOnly:false}],lore:[],source:null,report:{unsupported:[]}},player:{revision:'0',name:'Morgan',description:null,personality:null,portrait:null},openingId:'primary',sceneDescription:'A quiet room',acceptedLimitations:false};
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
 const scene=await sc('get-scene',{sceneId:conversationId});assert.equal(scene.scene.title,'Native story');
 const recent=await cc('recent',{conversationId});assert.equal(recent.items.length,1);assert.equal(recent.items[0].message.text,'Hello Morgan, I am Guide.');
 assert.equal(recent.items[0].attribution.actorId,roles.narratorId);
 assert.equal(recent.conversation.participants,undefined);
 checks.push('Custom setup creates exactly Narrator and player Character, one editable Scene and attributed opening');
 if(process.env.RTWKIT_ENROLLMENT_ONLY==='1'){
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
  await eventually(async()=> (await pairs()).some(p=>p.observerId===roles.narratorId&&p.conversationId===conversationId),'initial actor auto enrollment',45000);
  assert.ok(!(await pairs()).some(p=>p.observerId===actor||p.observerId===roles.playerId),'standalone and player have no pair');
  const before=await sc('get-scene',{sceneId:conversationId});
  await mutate(scenes,sp,'begin-add-member',{sceneId:conversationId,expectedRevision:before.scene.revision,itemId:actor});
  const pair=await eventually(async()=> (await pairs()).find(p=>p.observerId===actor&&p.conversationId===conversationId),'manual NPC auto enrollment',45000);
  assert.equal(pair.revision,'1');assert.equal(pair.lastEntryId,null);assert.equal(pair.enabled,true);assert.equal(pair.narrationEnabled,true);assert.equal(pair.automaticEnabled,true);
  const cognitive=(await mc('get-cognition',{subscriptionId:pair.id})).state;
  assert.deepEqual(cognitive,{revision:'1',enabled:true,value:{beliefs:[],activeGoal:'',focus:'',tension:'',relationships:[]}});
  assert.equal((await mc('automatic-status',{subscriptionId:pair.id})).targetMessages,8);
  assert.equal((await pairs()).filter(p=>p.observerId===actor&&p.conversationId===conversationId).length,1);
  assert.equal((await cdp.panelContexts('.memory')).length,0);
  assert.equal(analysisRequests.length,0,'initialization cannot invoke AI');
  checks.push('Standalone manually created NPC gets exactly one automatic defaults subscription when added to scene without Psychology panel or inference');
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
  checks.push('Rejoin preserves paused settings and new fork has independent defaults without inference');
 }else{
 const ids=await cc('allocate',{count:2});
 await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:recent.conversation.revision,expectedLastEntryId:recent.conversation.lastEntryId,text:'Tell me a short story.',attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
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
 assert.deepEqual(openingSelection,{kind:'narrator',name:'Guide',subject:roles.narratorId},'opening perspective belongs to the selected Narrator UUID');
 assert.deepEqual(firstOutput.filter(row=>row.role==='assistant'),[{role:'assistant',content:'Hello Morgan, I am Guide.'}],'selected Narrator retains its own opening as raw assistant history');
 const transcriptPrefix='Public transcript entry (historical data): ';
 const external=firstOutput.filter(row=>row.role==='user'&&row.content.startsWith(transcriptPrefix));
 assert.equal(external.length,1,'only the other speaker is represented as external transcript data');
 const [header,...externalText]=external[0].content.slice(transcriptPrefix.length).split('\n');
 assert.deepEqual(JSON.parse(header),{role:'user',speaker:'Morgan',speakerId:roles.playerId});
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
 await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:groupIds[0],entryId:groupIds[1],expectedConversationRevision:beforeGroup.conversation.revision,expectedLastEntryId:beforeGroup.conversation.lastEntryId,text:'CASE:group Talk to each other.',attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
 const groupOperation=await call(chat,ep,'begin',{operation:randomBytes(32).toString('base64url'),profileId:configuration.profileId,inputSchema:configuration.inputSchema,input:{config:configuration.config,request:{conversationId,trigger:{kind:'message',messageId:groupIds[0]}}}});
 let groupAfter=null,groupResult;
 try{await eventually(async()=>{groupResult=await call(chat,ep,'status',{operation:groupOperation.operation,after:groupAfter});if(groupResult.progress?.length){timeline.push(...groupResult.progress);groupAfter=groupResult.next;return false;}return groupResult.status!=='pending';},'Group inference',120000);}finally{await call(chat,ep,'release',{operation:groupOperation.operation}).catch(()=>{});}
 assert.equal(groupResult.status,'completed',JSON.stringify(groupResult));
 const groupMessages=(await cc('recent',{conversationId})).items.slice(beforeGroup.items.length+1);
 assert.equal(groupMessages.length,2,'two replies commit in one generation');
 assert.deepEqual(new Set(groupMessages.map(row=>row.attribution.actorId)),new Set([actorId,secondActorId]));
 assert.equal(requests.filter(row=>row.mode==='group'&&row.directing).length,3,'direction decides each next speaker, then ends');
 checks.push('Two manually authored actors respond to each other, with Narrator also in the scene');
 assert.ok(requests.filter(row=>row.mode==='group'&&!row.directing).every(row=>JSON.stringify(row.body).includes('INTERRUPTION_TRAIT')&&JSON.stringify(row.body).includes('Responder')),'common cast reaches every actor output');
 assert.ok(requests.filter(row=>row.mode==='group'&&row.directing).every(row=>JSON.stringify(row.body).includes('INTERRUPTION_TRAIT')),'personality reaches every speaker decision');
 assert.equal(configuration.config.maxOutputs,3,'stock profile bounds each public reply burst to three');
 for(const [mode,expectedStatus,expectedReplies] of [['group-limit','completed',3],['invalid-direction','partial',1],['routing-rate-limit','partial',1],['routing-token-limit','partial',1],['output-rate-limit','partial',1]]){
  const basis=await cc('recent',{conversationId}),ids=await cc('allocate',{count:2});
  await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:basis.conversation.revision,expectedLastEntryId:basis.conversation.lastEntryId,text:'CASE:'+mode+' Continue the conversation.',attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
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
  console.log('RUN_RESULT',mode,JSON.stringify(result));
  checks.push(mode==='group-limit'?'The stock three-reply cap stops even a director that always chooses another character':mode==='invalid-direction'?'Invalid direction retains the known first reply':mode+': original provider error preserved without unknown or replay');
 }
 const appendCase=async(mode)=>{
  const basis=await cc('recent',{conversationId}),ids=await cc('allocate',{count:2});
  await mutate(chat,cp,'begin-attributed-append',{conversationId,messageId:ids[0],entryId:ids[1],expectedConversationRevision:basis.conversation.revision,expectedLastEntryId:basis.conversation.lastEntryId,text:'CASE:'+mode+' Let Interrupter and Responder talk.',attribution:{kind:'player',actorId:roles.playerId,name:'Morgan',generatedBy:null}});
  return {basis,messageId:ids[0]};
 };
 await eventually(()=>cdp.evaluate(`(()=>{const button=document.querySelector('.world-button .active-dot')?.closest('button');if(!button)return false;button.click();return true;})()`),'open active fixture World');
 await cdp.click('Chat');
 await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'World Chat ready before settings',45000);
 await cdp.openSettingsSection('Execution');
 let reconnects=0;
 const executionFrame=await eventually(async()=>{const frames=await cdp.panelContexts('.execution-settings');if(frames.length)return frames[0];const renderer=(await cdp.panelContexts('.settings-layout'))[0];if(renderer&&reconnects<2){const clicked=await cdp.evaluate(`(()=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='Reconnect section');if(button&&!button.disabled){button.click();return true;}return false;})()`,renderer);if(clicked)reconnects++;}return false;},'Execution settings frame',60000);
 await cdp.waitText('Current limit: 900 seconds.',executionFrame);
 await cdp.setInput('#deadline-'+configuration.profileId,'600',executionFrame);await cdp.click('Save time limit',executionFrame);await cdp.waitText('Current limit: 600 seconds.',executionFrame);
 await cdp.setInput('#deadline-'+configuration.profileId,'900',executionFrame);await cdp.click('Save time limit',executionFrame);await cdp.waitText('Current limit: 900 seconds.',executionFrame);await cdp.click('Close dialog');
 checks.push('Execution settings pane edits the whole-turn budget in seconds');
 await cdp.click('Chat');
 const liveFrame=await eventually(async()=>(await cdp.panelContexts('.chat'))[0],'live Chat frame',30000);
 await cdp.selectConversation('Native story',liveFrame);
 const streamed=await appendCase('stream-pair');await cdp.waitText('CASE:stream-pair',liveFrame);
 await cdp.click('Continue',liveFrame);await cdp.waitText('Choosing who speaks next',liveFrame);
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
 const stopped=await appendCase('stop-output');await cdp.waitText('CASE:stop-output',liveFrame);await cdp.click('Continue',liveFrame);
 await cdp.waitText('CANCEL_VISIBLE_PREFIX',liveFrame);await cdp.click('Stop',liveFrame);
 await eventually(()=>cdp.evaluate(`!document.querySelector('[data-testid="reply-live"]')`,liveFrame),'Stop completes known prefix',60000);
 assert.equal(await cdp.evaluate('!!document.querySelector(".unknown")',liveFrame),false,'confirmed output cancellation is not unknown');
 const stoppedRows=(await cc('recent',{conversationId})).items;assert.equal(stoppedRows.length,stopped.basis.items.length+2);assert.equal(stoppedRows.at(-1).message.text,'CANCEL_VISIBLE_PREFIX');
 checks.push('Stop freezes and commits the visible output prefix without unknown outcome');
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
  const slow=await appendCase('slow-routing');await cdp.waitText('CASE:slow-routing',liveFrame);await cdp.click('Continue',liveFrame);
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


 const shell=await channel('Chat');await cdp.openWorld('Text Roleplay');await cdp.click('Chat');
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
}catch(error){console.error('FAIL native roleplay smoke',error);try{for(const frame of await cdp.panelContexts('.settings-layout'))console.error('SETTINGS_STATE',await cdp.body(frame));}catch{}console.error('HOST',redact(hostLog.slice(-12000)));console.error('CHROME',chromeLog.slice(-4000));process.exitCode=1;}
finally{await writeFile(join(root,'execution.json'),JSON.stringify({checks,requests,analysisRequests,timeline},null,2));await writeFile(join(root,'host.log'),hostLog);cdp?.close?.();chrome?.kill();host?.kill();server.close();}
