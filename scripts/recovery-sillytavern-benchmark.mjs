// Actual isolated SillyTavern frontend prompt generation. Setup uses only its
// own native card import and group API; no reimplementation of prompt logic.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir,cp} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const cwd=process.cwd();
const {CDP,eventually,pause}=await import(pathToFileURL(join(cwd,'scripts/browser-driver.mjs')));
const {loadPairedFixture,model,options,verifyModel,pairedStream}=await import(pathToFileURL(join(cwd,'scripts/recovery-paired-provider.mjs')));
const root=resolve(process.env.ST_REFERENCE_ROOT??'target/test-evidence/product-recovery/sillytavern-reference');
const run=resolve(process.env.ST_EVIDENCE??join(root,'benchmark'));await mkdir(run,{recursive:true});
const dry=process.env.ST_DRY==='1', fixture=loadPairedFixture();
const modelDetails=dry?null:await verifyModel();
const data=join(run,'data');await cp(join(root,'data'),data,{recursive:true,errorOnExist:true,force:false});
let scene='setup',turn=0,host,chrome,cdp,hostLog='',chromeLog='';
const requests=[],scenes=[];
const proxy=createServer(async(req,res)=>{
 if(req.method==='GET'&&req.url==='/v1/models'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({object:'list',data:[{id:model,object:'model',owned_by:'local'}]}));return;}
 const chunks=[];for await(const chunk of req)chunks.push(chunk);
 let row;try{
  assert.equal(req.url,'/v1/chat/completions');assert.equal(req.method,'POST');
  const body=JSON.parse(Buffer.concat(chunks));row={scene,turn,at:Date.now(),body,requestBytes:Buffer.concat(chunks).length,responseBytes:0};requests.push(row);
  assert.equal(body.model,model);assert.equal(body.temperature,0);assert.equal(body.stream,true);
  const max=body.max_completion_tokens??body.max_tokens;assert.ok(Number.isSafeInteger(max)&&max>0&&max<=2048,'model ceiling');
  if(dry){res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content:'Synthetic setup response.'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');row.done=true;row.content='Synthetic setup response.';return;}
  await pairedStream({...body,max_completion_tokens:max},res,row);
 }catch(e){if(row)row.error=String(e);console.error('PROXY ERROR',String(e));if(!res.headersSent)res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:String(e)}}));}
 finally{await writeFile(join(run,'requests-live.json'),JSON.stringify(requests,null,2));}
});
await new Promise(r=>proxy.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+proxy.address().port;
const settingsFile=join(data,'default-user/settings.json');const settings=JSON.parse(await readFile(settingsFile,'utf8'));
settings.firstRun=false;settings.username=fixture.PLAYER;settings.main_api='openai';
Object.assign(settings.oai_settings,{chat_completion_source:'custom',custom_url:origin+'/v1',custom_model:model,temp_openai:0,openai_max_context:8192,openai_max_tokens:2048,stream_openai:true,max_context_unlocked:true,seed:42,show_external_models:true,custom_include_body:'',custom_include_headers:''});
await writeFile(settingsFile,JSON.stringify(settings,null,2));
// Exact same synthetic cards and common setting; no user data.
const files=[];for(const [name,personality] of Object.entries(fixture.CARDS)){
 const file=join(run,name+'.json');await writeFile(file,JSON.stringify({spec:'chara_card_v2',spec_version:'2.0',data:{name,description:'',personality,scenario:fixture.SETTING,first_mes:fixture.OPENING,mes_example:'',creator_notes:'',system_prompt:'',post_history_instructions:'',alternate_greetings:[],tags:[],creator:'',character_version:'',extensions:{talkativeness:0.5}}},null,2));files.push(file);
}
async function stop(child,sig){if(child&&child.exitCode===null&&child.signalCode===null){child.kill(sig);await Promise.race([new Promise(r=>child.once('exit',r)),pause(5000)]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}}
const evalPage=(s)=>cdp.evaluate(s,undefined,true);
const snap=()=>evalPage(`SillyTavern.getContext().chat.map(x=>({actor:x.name,text:x.mes,kind:x.is_user?'player':x.is_system?'system':'character'}))`);
async function setupOpening(){
 // Normalize only the synthetic initial transcript to a shared opening.
 // Use ST's own saved chat and rendering functions; generation unmodified.
 await evalPage(`(async()=>{const c=SillyTavern.getContext();await c.clearChat({clearData:false});c.chat.splice(0,c.chat.length,{name:'Рассказчик',is_user:false,is_system:false,send_date:Date.now(),mes:${JSON.stringify(fixture.OPENING)},extra:{}});await c.printMessages();await c.saveChat();})()`);
}
async function createGroup(name){
 await evalPage(`(async()=>{const c=SillyTavern.getContext();const members=${JSON.stringify(fixture.SCENES.group[0])}.map(n=>c.characters.find(x=>x.name===n).avatar);const chatId='Fixture-'+Date.now();const r=await fetch('/api/groups/create',{method:'POST',headers:c.getRequestHeaders(),body:JSON.stringify({name:${JSON.stringify(name)},members,avatar_url:'',allow_self_responses:false,hideMutedSprites:false,activation_strategy:0,generation_mode:0,disabled_members:[],fav:false,chat_id:chatId,chats:[chatId],auto_mode_delay:5})});if(!r.ok)throw Error('group create '+r.status);const v=await r.json();await c.getCharacters();const g=await import('/scripts/group-chats.js');if(!await g.openGroupById(v.id))throw Error('group open failed');return v.id;})()`);
}
async function send(text){
 const before=(await snap()).length;const started=Date.now(),n=requests.length;await cdp.setInput('#send_textarea',text);await evalPage("document.querySelector('#send_but').click()");
 await eventually(()=>requests.length>n,'native ST provider request',120000);
 await eventually(async()=>{const chat=await snap();return chat.length>before+1&&chat.some(x=>x.kind==='player'&&x.text===text);},'native ST visible reply',300000);
 // Both group queue and single generation must be terminal, not merely a token.
 await eventually(async()=>{const x=await evalPage(`(async()=>{const m=await import('/script.js'),g=await import('/scripts/group-chats.js');return !m.is_send_press&&!m.isChatSaving&&!g.is_group_generating&&document.querySelector('#send_but').getClientRects().length>0;})()`);return x&&requests.slice(n).every(r=>r.done||r.error);},'native ST terminal generation',900000);
 const transcript=await snap();await pause(800);return {text,started,finished:Date.now(),outputs:transcript.slice(before).filter(x=>x.kind==='character'),requests:requests.length-n};
}
try{
 host=spawn('node',['server.js','--configPath',join(root,'config.yaml'),'--dataRoot',data,'--port','18492','--browserLaunchEnabled','false'],{cwd:join(root,'source'),stdio:['ignore','pipe','pipe']});for(const s of[host.stdout,host.stderr])s.on('data',b=>hostLog+=b);
 await eventually(()=>{if(host.exitCode!==null)throw Error('ST host exited');return hostLog.includes('SillyTavern is listening on IPv4: 127.0.0.1:18492');},'ST server ready',90000);
 chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--remote-debugging-port=0','--user-data-dir='+join(run,'chromium'),'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>chromeLog+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(run,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}},'browser ready');
 const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 for(const method of['Runtime.enable','Page.enable','Log.enable','Network.enable'])await cdp.call(method);
 cdp.rootFrame=(await cdp.call('Page.navigate',{url:'http://127.0.0.1:18492/'})).frameId;
 await eventually(async()=>{try{return await evalPage("!!window.SillyTavern?.getContext?.().characters&&!!document.querySelector('#character_import_file')");}catch{return false;}},'native UI ready',90000);
 await pause(1500);
 await evalPage("document.querySelector('#api_button_openai').click()");
 await eventually(()=>evalPage("SillyTavern.getContext().onlineStatus!=='no_connection'"),'custom local connection',30000);
 const doc=await cdp.call('DOM.getDocument');const node=await cdp.call('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#character_import_file'});
 await cdp.call('DOM.setFileInputFiles',{nodeId:node.nodeId,files});
 await eventually(()=>evalPage(`['Кая','Кор'].every(n=>SillyTavern.getContext().characters.some(c=>c.name===n))`),'native card import',90000);
 console.log('PASS native ST configuration and card import');
 for(const name of ['single','group','continuity']){
  scene=name;turn=0;
  if(name==='single')await evalPage(`SillyTavern.getContext().selectCharacterById(SillyTavern.getContext().characters.findIndex(c=>c.name==='Кая'))`);else await createGroup('Fixture '+name);
  await setupOpening();
  const record={scene:name,turns:[],transcript:[]};scenes.push(record);
  for(const text of fixture.SCENES[name][1]){turn++;record.turns.push(await send(text));record.transcript=await snap();await writeFile(join(run,'report-live.json'),JSON.stringify({scenes,requests},null,2));console.log('PASS',name,turn,record.turns.at(-1).requests);}
 }
 console.log('PASS native ST scenes complete');
}finally{
 await writeFile(join(run,'report.json'),JSON.stringify({mode:dry?'setup-mock':'native-browser',revision:(await readFile(join(root,'revision'),'utf8')).trim(),modelDetails,options,fixture,scenes,requests,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures},null,2));
 await writeFile(join(run,'host.log'),hostLog);await writeFile(join(run,'chromium.log'),chromeLog);
 cdp?.socket.close();await stop(chrome,'SIGTERM');await stop(host,'SIGINT');proxy.closeAllConnections();await new Promise(r=>proxy.close(r));
}
