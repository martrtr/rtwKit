// Browser-only product journey; CLI is used only to provision the clean install.
// No owner RPCs, paid providers, or imported user content.
import assert from 'node:assert/strict';
import { verifyWorldWorkspaces } from './world-workspace-browser.mjs';
import { verifyPanelShelf } from './workspace-panel-shelf-browser.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,writeFile,readdir,stat,appendFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {CDP,eventually,pause,redact} from './browser-driver.mjs';
import {finishImportedSetup,finishCustomSetup} from './native-setup-browser.mjs';
import {cardFixture} from './recovery-card-fixture.mjs';
import {loadPairedFixture,model as pairedModel,options as pairedOptions,verifyModel,pairedStream} from './recovery-paired-provider.mjs';

const core=process.env.RINTAWA_BINARY, artifacts=process.env.RTWKIT_SMOKE_ARTIFACTS;
assert.ok(core&&artifacts,'Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const evidence=resolve(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir());
await mkdir(evidence,{recursive:true});
const root=await mkdtemp(join(evidence,'journey-')), home=join(root,'home');
const checks=[], requests=[], turns=[], samples=[], stages=[], bridgeTrace=[], uiTrace=[];
const paired=process.env.RTWKIT_MATCH_SOW==='1',pairedDry=paired&&process.env.RTWKIT_MATCH_SOW_DRY==='1';
const memoryVisual=process.env.RTWKIT_RECOVERY_MEMORY_VISUAL==='1';
const memoryProbe=process.env.RTWKIT_RECOVERY_MEMORY_PROBE==='1'||memoryVisual;
const memoryStress=memoryProbe&&!memoryVisual&&process.env.RTWKIT_RECOVERY_MEMORY_STRESS==='1';
const memoryFactTurn=memoryVisual?0:memoryStress?36:1;
const discoveryProbe=process.env.RTWKIT_RECOVERY_DISCOVERY_PROBE==='1';
const discoveryReal=discoveryProbe&&process.env.RTWKIT_RECOVERY_DISCOVERY_REAL==='1';
const discoveryExtra=discoveryProbe&&process.env.RTWKIT_RECOVERY_DISCOVERY_EXTRA==='1';
const discoveryRace=discoveryProbe&&process.env.RTWKIT_RECOVERY_DISCOVERY_RACE==='1';
let releaseDiscoveryRace=null,discoveryRaceHeld=false;
const discoverySuffix=' in West Hall. Mira enters and greets us.'+(discoveryExtra?' The Star Relic rests here.':'');
let realDiscoveryStarted=false;
const startupOnly=process.env.RTWKIT_RECOVERY_STARTUP_ONLY==='1';
// A user-specified card is an import-only check in a fresh isolated World.
// Never send its contents to a provider or save screenshots/transcript text.
const externalCard=process.env.RTWKIT_RECOVERY_CARD_FILE?resolve(process.env.RTWKIT_RECOVERY_CARD_FILE):null;
assert.ok(!externalCard||!paired&&!memoryProbe,'private card fixture is import-only');
assert.ok(!externalCard||/\.(png|json)$/i.test(externalCard),'expected PNG or JSON card');
assert.ok(!(memoryProbe&&paired),'memory probe uses single imported card');
const rememberedFact='The copper key is inside the blue cup on the windowsill.';
let realMemoryStarted=false,recallTurn=null;
const pairedMockTurns=paired?Number(process.env.RTWKIT_MATCH_SOW_MOCK_TURNS??0):0;
const pairedMockMemory=pairedMockTurns>0&&process.env.RTWKIT_GROUP_MEMORY_DEFAULTS==='1';
const pairedRealDefaults=paired&&process.env.RTWKIT_RECOVERY_REAL_DEFAULTS==='1';
const retainedMemoryDefaults=pairedMockMemory||pairedRealDefaults;
const explicitExchange=pairedMockTurns>0&&process.env.RTWKIT_RECOVERY_EXPLICIT_EXCHANGE==='1';
assert.ok(Number.isSafeInteger(pairedMockTurns)&&pairedMockTurns>=0);
assert.ok(!(pairedDry&&pairedMockTurns),'dry setup cannot also generate mock turns');
const pairFixture=paired?loadPairedFixture():null;
const pairScene=process.env.RTWKIT_MATCH_SOW_SCENE??'group';
assert.ok(!paired||Object.hasOwn(pairFixture.SCENES,pairScene),'unknown paired scene');
assert.ok(!pairedMockTurns||pairScene==='group','mock group fixture requires group scene');
assert.ok(!pairedRealDefaults||!pairedDry&&!pairedMockTurns&&pairScene==='group','real defaults fixture requires the real group scene');
const pairActors=paired?pairFixture.SCENES[pairScene][0]:null;
const modelDetails=(discoveryReal||memoryProbe||paired&&!pairedDry&&!pairedMockTurns)?await verifyModel():null;
if(paired||memoryProbe)await writeFile(join(root,'fixture.json'),JSON.stringify({fixture:pairFixture,scene:paired?pairScene:null,modelDetails,options:pairedOptions,dry:pairedDry,mockTurns:pairedMockTurns,memoryDefaults:retainedMemoryDefaults,realDefaults:pairedRealDefaults,memoryProbe,memoryVisual,memoryStress,memoryFactTurn,rememberedFact:memoryProbe?rememberedFact:null},null,2));
const traceEnabled=process.env.RTWKIT_RECOVERY_TRACE==='1';
const dropExecutionAck=process.env.RTWKIT_RECOVERY_DROP_EXECUTION_ACK==='1';
const failTerminalRead=process.env.RTWKIT_RECOVERY_FAIL_TERMINAL_READ==='1';
assert.ok(!failTerminalRead||!paired&&!memoryProbe&&!externalCard&&!dropExecutionAck,'terminal read probe uses isolated synthetic card');
assert.ok(!dropExecutionAck||!paired&&!memoryProbe&&!externalCard,'execution acknowledgement probe uses an isolated synthetic card');
let host,chrome,cdp,hostLog='',chromeLog='',mode='normal',turn=0,stage='boot',sampling;
const log=(label)=>{checks.push(label);console.log('PASS',label);};
const mark=(label)=>{stage=label;stages.push({label,at:Date.now()});console.log('STAGE',label);};
const live=new Set();
const server=createServer(async(req,res)=>{
  const started=Date.now();
  let chunks=[];for await(const chunk of req)chunks.push(chunk);
  const raw=Buffer.concat(chunks);
  const record={turn,mode,method:req.method,path:req.url,started,requestBytes:raw.length,responseBytes:0};
  requests.push(record);live.add(res);
  res.on('close',()=>{record.closed=Date.now();record.completed=res.writableEnded;live.delete(res);});
  const write=s=>{if(res.destroyed||res.writableEnded)return;record.responseBytes+=Buffer.byteLength(s);res.write(s);};
  const finish=s=>{write(s);if(!res.destroyed&&!res.writableEnded)res.end();};
  if(req.method==='GET'&&req.url==='/v1/models'){
    record.status=200;res.writeHead(200,{'content-type':'application/json'});finish(JSON.stringify({data:[{id:paired||memoryProbe||discoveryReal?pairedModel:'fixture-model'}]}));return;
  }
  try{
    const body=JSON.parse(raw);
    record.body=body;
    assert.equal(req.url,'/v1/chat/completions');
    const system=body.messages[0].content;
    const direction=system.startsWith('Choose the next public response');
    const discovery=system.startsWith('Identify newly introduced fictional entities');
    const review=!!body.response_format?.json_schema?.schema?.properties?.actors;
    const analysis=body.response_format?.type==='json_schema'&&!direction&&!discovery&&!review;
    record.kind=review?'review':discovery?'discovery':direction?'direction':analysis?'analysis':'output';
    const realMemoryAnalysis=memoryProbe&&!memoryVisual&&analysis&&!realMemoryStarted&&JSON.stringify(body.messages).includes(rememberedFact);
    if(realMemoryAnalysis)realMemoryStarted=true;
    if(pairedRealDefaults&&analysis){
      const data=JSON.parse(body.messages.findLast(m=>m.role==='user').content.split('\n\nJSON only:',1)[0]);
      record.observer=data.observerProfile?.name??null;
    }
    if(pairedRealDefaults||!discovery&&(paired&&!pairedDry&&!pairedMockTurns||realMemoryAnalysis||memoryProbe&&!analysis&&!direction&&!review&&turn===recallTurn)){
      record.realInference=true;
      await pairedStream(body,res,record);
      await writeFile(join(root,'requests-live.json'),JSON.stringify(requests,null,2));return;
    }
    if(discovery&&discoveryReal&&!realDiscoveryStarted){
      realDiscoveryStarted=true;record.realInference=true;
      await pairedStream(body,res,record);
      await writeFile(join(root,'requests-live.json'),JSON.stringify(requests,null,2));return;
    }
    if(!direction&&!analysis&&!discovery&&!review&&['rate-limit','rate-limit-cooldown','unavailable'].includes(mode)){
      record.status=mode==='unavailable'?503:429;record.retryAfterMillis=mode==='rate-limit-cooldown'?8000:1000;res.writeHead(record.status,{'content-type':'application/json','retry-after':String(record.retryAfterMillis/1000)});
      finish('{"error":{"message":"Synthetic fixture refusal"}}');return;
    }
    record.status=200;res.writeHead(200,{'content-type':'text/event-stream'});
    const emit=(content,finishReason=null)=>write('data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:finishReason}]})+'\n\n');
    const usage=()=>{ // deliberately synthetic counts; bytes above are actual HTTP payload sizes
      const prompt=Math.ceil(Buffer.byteLength(JSON.stringify(body.messages))/4);
      const completion=Math.ceil((record.outputText??'').length/4);
      record.syntheticUsage={prompt_tokens:prompt,completion_tokens:completion,total_tokens:prompt+completion,prompt_tokens_details:{cached_tokens:0}};
      write('data: '+JSON.stringify({choices:[],usage:record.syntheticUsage})+'\n\n');
      finish('data: [DONE]\n\n');
    };
    if(review){
      record.outputText=JSON.stringify({actors:[],place:''});
      record.firstChunk=Date.now();emit(record.outputText,'stop');usage();return;
    }
    if(direction){
      const data=JSON.parse(body.messages.findLast(m=>m.role==='user').content);
      const seen=requests.filter(r=>r.turn===turn&&r.kind==='direction').length;
      if(pairedMockTurns){
        const target=['Кая','Кор'][data.publicContext.outputsAlreadyWritten];
        const candidate=data.publicContext.candidates.find(row=>row.label===target);
        record.outputText=JSON.stringify(candidate?{kind:'subject',candidate:candidate.candidate,continueAfterReply:data.publicContext.outputsAlreadyWritten===0}:{kind:'end'});
      }else{
        record.outputText=JSON.stringify(seen===1&&data.publicContext.candidates.length?{kind:'subject',candidate:1,continueAfterReply:false}:{kind:'end'});
      }
      record.firstChunk=Date.now();emit(record.outputText,'stop');usage();return;
    }
    if(discovery){
      if(discoveryRace&&!discoveryRaceHeld){
        discoveryRaceHeld=true;
        await new Promise(resolve=>{const timer=setTimeout(resolve,20000);releaseDiscoveryRace=()=>{clearTimeout(timer);resolve();};res.once('close',()=>{clearTimeout(timer);resolve();});});
      }
      const data=JSON.parse(body.messages.at(-1).content);
      const entities=[];
      if(discoveryProbe){
        const row=data.events.findLast(row=>row.role==='assistant'&&row.text.includes('Mira')&&row.text.includes('West Hall'));
        if(row){const kinds=body.response_format.json_schema.schema.properties.entities.items.properties.kind.enum;const actor=kinds.find(k=>k==='rintawa.character.actor'||k==='actor'),location=kinds.find(k=>k==='rintawa.world-atlas.location'||k==='location');if(actor)entities.push({kind:actor,name:'Mira',description:'A quiet guide who arrived in the hall.',sourceIndices:[row.index]});if(location)entities.push({kind:location,name:'West Hall',description:'The hall the party currently occupies.',sourceIndices:[row.index]});if(discoveryExtra&&kinds.includes('example.relic'))entities.push({kind:'example.relic',name:'Star Relic',description:'A named magical relic.',sourceIndices:[row.index]});}
      }
      record.outputText=JSON.stringify({entities});record.firstChunk=Date.now();emit(record.outputText,'stop');usage();return;
    }
    if(analysis){
      if(pairedMockMemory){
        const data=JSON.parse(body.messages.findLast(m=>m.role==='user').content.split('\n\nJSON only:',1)[0]);
        record.observer=data.observerProfile?.name??null;
      }
      let recollections=[],cognition={kind:'no-change'};
      if(memoryStress||memoryVisual){
        const data=JSON.parse(body.messages.findLast(m=>m.role==='user').content.split('\n\nJSON only:',1)[0]);
        const rows=data.transcript.filter(row=>row.message.role==='user'&&row.message.text.startsWith('I inspect shelf '));
        recollections=rows.slice(0,3).map(row=>({body:'I remember the visitor inspected '+row.message.text.slice('I inspect '.length),sourceIndices:[row.sourceIndex]}));
        // After the paid fact extraction, later mock cycles deliberately
        // replace the current cognition so the old fact cannot be recalled
        // merely because it happened to persist in the active belief state.
        if(realMemoryStarted)cognition={kind:'replace',value:{beliefs:[],activeGoal:'Finish cataloguing the shelves.',focus:'The current shelf.',tension:'',relationships:[]}};
      }
      record.outputText=JSON.stringify({affect:null,cognition,recollections});
      record.firstChunk=Date.now();emit(record.outputText,'stop');usage();return;
    }
    await pause(mode==='lost-execution-ack'?8000:200);
    if(mode==='malformed'){finish('data: not-json\n\n');return;}
    if(pairedMockTurns){
      const selected=body.messages.map(m=>{try{return JSON.parse(m.content).currentResponse;}catch{return null;}}).find(Boolean);
      assert.ok(['Кая','Кор'].includes(selected?.name),'mock group selects an expected actor');
      record.actor=selected.name;
      record.outputText='Fixture '+record.actor+' reply '+turn+': A separate response';
    }else {
      if(discoveryProbe){const selected=body.messages.map(m=>{try{return JSON.parse(m.content).currentResponse;}catch{return null;}}).find(Boolean); record.actor=selected?.name??null;}
      record.outputText=memoryProbe?'Ada points to shelf '+turn:'Fixture reply '+turn+': The lantern glows';
    }
    record.firstChunk=Date.now();emit(record.outputText);
    if(mode==='cancel')return;
    await pause(record.mode==='discovery-race'?6500:1500);
    if(mode==='interrupt'){res.destroy();return;}
    if(mode==='usage-malformed'){
      record.syntheticUsage={prompt_tokens:137,completion_tokens:11,total_tokens:148,prompt_tokens_details:{cached_tokens:43}};
      write('data: '+JSON.stringify({choices:[],usage:record.syntheticUsage})+'\n\n');
      await pause(150);finish('data: not-json\n\n');return;
    }
    const suffix=pairedMockTurns?' to the other actor.':memoryProbe?' and continues sorting books.':discoveryProbe?discoverySuffix:' beside the library door.';
    record.outputText+=suffix;emit(suffix,'stop');usage();
  }catch(error){record.error=String(error);res.destroy();if(paired)await writeFile(join(root,'requests-live.json'),JSON.stringify(requests,null,2));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
// Passive trace: never retain raw WS frames, channels, auth, operation tokens,
// user texts or provider credentials. Only method labels, RPC IDs and timings.
function traceBridge(socket){
  const pending=new Map(), queryLabels=new Map();
  const label=x=>typeof x==='string'&&/^[a-z0-9_.@/-]{1,96}$/i.test(x)?x:null;
  socket.addEventListener('message',event=>{
    if(stage!=='normal turns'&&!startupOnly)return;
    try{
      const e=JSON.parse(event.data);
      if(!['Network.webSocketFrameSent','Network.webSocketFrameReceived'].includes(e.method))return;
      const frame=e.params.response;
      if(frame.opcode!==1)return;
      const msg=JSON.parse(frame.payloadData),id=msg.id;
      if(typeof id!=='string'||!/^[0-9]{1,20}$/.test(id))return;
      const key=e.params.requestId+':'+id;
      if(e.method==='Network.webSocketFrameSent'){
        const method=label(msg.method);
        if(!method)return;
        const queryKey=String(msg.channel)+':'+String(msg.args?.handle);
        let query=queryLabels.get(queryKey);
        if(method.startsWith('transport.begin-query')){
          let call=null;
          try{call=label(JSON.parse(Buffer.from(msg.args.payload,'base64').toString()).method);}catch{}
          query={point:label(msg.args?.point),call};
        }
        const row={turn,id,method,...query,at:Date.now(),sentMonotonic:e.params.timestamp};
        bridgeTrace.push(row);pending.set(key,{row,channel:msg.channel,queryKey});
      }else{
        const item=pending.get(key);if(!item)return;pending.delete(key);
        const {row,channel,queryKey}=item;
        row.received=Date.now();row.roundtripMs=(e.params.timestamp-row.sentMonotonic)*1000;
        row.ok=msg.ok;row.code=label(msg.error?.code);
        if(msg.ok&&row.method.startsWith('transport.begin-query')&&typeof msg.value==='string'){
          queryLabels.set(String(channel)+':'+msg.value,{point:row.point,call:row.call});
        }
        if(msg.ok&&row.method.startsWith('transport.poll-query')){
          row.poll=msg.value===null?'pending':'ready';
          if(Array.isArray(msg.value)){
            row.replyCount=msg.value.length;
            for(const value of msg.value){
              try{
                const response=JSON.parse(Buffer.from(typeof value==='string'?value:value.payload,'base64').toString());
                row.ownerStatus=label(response.value?.status);
                row.ownerCode=label(response.error?.code??response.value?.error?.code);
                row.progress=(response.value?.progress??[]).map(p=>({kind:label(p.kind),schema:label(p.schema),...(p.schema==='rintawa.execution.call@1'?{binding:label(p.value?.binding),operation:label(p.value?.operation)}:{})}));
              }catch{}
            }
            queryLabels.delete(queryKey);
          }
        }
      }
    }catch{ /* Ignore unrelated non-JSON websocket events. */ }
  });
}
async function observeUiPhases(c){
  await cdp.evaluate(`(()=>{window.__fixturePhases=[];let last='';
    const record=()=>{const phase=document.querySelector('.reply-live-status')?.textContent??null,
      disabled=!!document.querySelector('.composer textarea:disabled'),
      preview=!!document.querySelector('.reply-preview .message-body p'),
      key=JSON.stringify({phase,disabled,preview});
      if(key!==last){last=key;window.__fixturePhases.push({at:performance.timeOrigin+performance.now(),phase,disabled,preview});}
    };
    window.__fixturePhaseObserver?.disconnect();window.__fixturePhaseObserver=new MutationObserver(record);
    window.__fixturePhaseObserver.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});record();
  })()`,c);
}
const cli=(...args)=>{const r=spawnSync(core,['--home',home,...args],{encoding:'utf8'});assert.equal(r.status,0,redact(r.stderr));return r.stdout;};
const install=(slug,permissions)=>{const id=/^instance = (.+)$/m.exec(cli('install',join(artifacts,slug+'.rtw')))[1];for(const [component,grants]of Object.entries(permissions))for(const grant of grants)cli('grant-runtime',id,component,grant);return id;};
const panel=selector=>eventually(async()=>(await cdp.panelContexts(selector))[0],selector,90000);
const shot=async name=>{if(!externalCard)await writeFile(join(root,name+'.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));};
const waitText=(s,c)=>eventually(async()=>(await cdp.body(c)).includes(s),s,90000);
const ready=(c)=>eventually(()=>cdp.evaluate('!!document.querySelector(".composer textarea:not(:disabled)")',c),'composer enabled',120000);
const contents=c=>cdp.evaluate('[...document.querySelectorAll("article.message:not(.reply-preview) .message-body p")].map(p=>p.textContent)',c);
const lastMarker=()=>memoryProbe?'Ada points to shelf '+turn:'Fixture reply '+turn+': The lantern glows';
async function sample(){
  const r=spawnSync('ps',['-e','-o','pid=,ppid=,pcpu=,rss=,time='],{encoding:'utf8'});
  const processes=(r.stdout??'').trim().split('\n').filter(Boolean).map(line=>{
    const [pid,ppid,pcpu,rss,time]=line.trim().split(/\s+/);
    return {pid:Number(pid),ppid:Number(ppid),pcpu:Number(pcpu),rss:Number(rss),time};
  });
  const cpuSeconds=clock=>{const [days,hms]=clock.includes('-')?clock.split('-'):[0,clock];const [hours,minutes,seconds]=hms.split(':').map(Number);return Number(days)*86400+hours*3600+minutes*60+seconds;};
  function tree(rootPid){
    if(!rootPid)return null;
    const ids=new Set([rootPid]);
    for(let changed=true;changed;){
      changed=false;
      for(const process of processes)if(ids.has(process.ppid)&&!ids.has(process.pid)){ids.add(process.pid);changed=true;}
    }
    const rows=processes.filter(process=>ids.has(process.pid));
    return {processes:rows.length,rssKiB:rows.reduce((sum,p)=>sum+p.rss,0),lifetimeCpuPercentSum:rows.reduce((sum,p)=>sum+p.pcpu,0),cpuByPid:rows.map(p=>({pid:p.pid,seconds:cpuSeconds(p.time)}))};
  }
  const parents=processes.filter(p=>p.pid===host?.pid||p.pid===chrome?.pid);
  samples.push({at:Date.now(),stage,ps:parents.map(p=>[p.pid,p.pcpu,p.rss,p.time].join(' ')).join('\n'),coreTree:tree(host?.pid),browserTree:tree(chrome?.pid)});
}
async function begin(c,message){
  turn++;const row={turn,mode,started:Date.now(),message};turns.push(row);
  await ready(c);
  if(message){await cdp.setInput('.composer textarea',message,c);await cdp.click('Send',c);}
  else await cdp.click('Send',c);
  return row;
}
async function assertMemoryCardsVisible(panelContext){
  const geometry=await cdp.evaluate(`(()=>{
    const list=document.querySelector('.memory-list');
    const cards=[...list.querySelectorAll('.memory-entry')].map(card=>{
      const preview=card.querySelector('.memory-preview'), text=preview.querySelector('span:last-child');
      const outer=card.getBoundingClientRect(),inner=preview.getBoundingClientRect(),line=text.getBoundingClientRect();
      return {height:outer.height,preview:inner.height,text:line.height,clipped:inner.bottom>outer.bottom+1||line.bottom>outer.bottom+1};
    });
    return {cards,height:list.clientHeight,scroll:list.scrollHeight};
  })()`,panelContext);
  assert.ok(geometry.cards.length>=1&&geometry.height>0);
  assert.ok(geometry.cards.every(c=>c.height>=c.preview-1&&c.text>=12&&!c.clipped),
    'memory cards must render their text, not shrink into empty clipped bars: '+JSON.stringify(geometry));
  if(geometry.cards.length>=10)assert.ok(geometry.scroll>geometry.height,'large archive scrolls without compressing its rows');
}
async function observe(c,row,{cancel=false,screens=false,inspectScroll=false}={}){
  await eventually(()=>cdp.evaluate('!!document.querySelector("[data-testid=reply-live]")',c),'generation loading',30000);
  if(screens)await shot('03-loading');
  await eventually(async()=>{
    const state=await cdp.evaluate('({preview:document.querySelector("[data-testid=reply-preview] .message-body p")?.textContent??"",ready:!!document.querySelector(".composer textarea:not(:disabled)"),notice:document.querySelector(".thread-notices")?.innerText??""})',c);
    if(state.preview.includes(lastMarker()))return true;
    if(state.ready&&state.notice)throw Error('Generation ended before first live token: '+state.notice);
    return false;
  },'first visible live token',120000);
  row.firstVisible=Date.now();
  if(screens)await shot('04-streaming');
  if(inspectScroll){
    const overflow=await cdp.evaluate('(()=>{const node=document.querySelector(".transcript");node.scrollTop=0;return node.scrollHeight-node.clientHeight;})()',c,true);
    assert.ok(overflow>200,'scroll test requires a long transcript');
    await eventually(()=>cdp.evaluate('document.querySelector(".transcript").scrollTop<80',c),'reader moved up');
  }
  if(cancel){row.cancelRequested=Date.now();await cdp.click('Stop',c);}
  await ready(c);row.finished=Date.now();
  if(inspectScroll){
    const top=await cdp.evaluate('document.querySelector(".transcript").scrollTop',c);
    assert.ok(top<80,'stream and commit should not force a reader back to the latest reply');
    log('reading earlier history remains possible during live generation');
    await shot('scroll-reading');
  }
  const text=cancel?lastMarker():lastMarker()+(memoryProbe?' and continues sorting books.':discoveryProbe?discoverySuffix:' beside the library door.');
  const rows=await contents(c);
  if(row.message&&row.message!=='Regenerate')assert.equal(rows.filter(s=>s===row.message).length,1,'one committed user message');
  assert.equal(rows.filter(s=>s===text).length,1,'one committed reply');
  assert.equal(await cdp.evaluate('!!document.querySelector(".unknown")',c),false);
}
async function stopChild(child,signal){if(child&&child.exitCode===null&&child.signalCode===null){child.kill(signal);await Promise.race([new Promise(r=>child.once('exit',r)),pause(5000)]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}}
try{
  const runtimeInstance=install('web-runtime',{runtime:['background-task','loopback-listen']});
  install('web-ui',{shell:['background-task','world-session-read','composition-read','world-session-write','runtime-policy-write','asset-read','asset-import'],home:['background-task','world-session-read','asset-read']});
  install('settings-ui',{settings:['background-task'],appearance:['background-task']});
  install('ai-provider',{backend:['background-task'],settings:['background-task','secret-prompt','credential-manage']});
  if(process.env.RTWKIT_RECOVERY_VIEW_PRESENTATION==='1'){
    assert.ok(!externalCard,'presentation regression uses synthetic fixtures only');
    const probe=join(root,'presentation-probe.rtw');
    const built=spawnSync('node',['scripts/build-panel-probe.mjs',probe],{env:{...process.env,RTWKIT_TEST_VIEW_PRESENTATION:'1'},encoding:'utf8'});
    assert.equal(built.status,0,built.stderr);
    const instance=/^instance = (.+)$/m.exec(cli('install',probe))[1];
    cli('grant-runtime',instance,'probe','background-task');
  }
  const installStarted=Date.now();
  cli('package-install',join(artifacts,'TextRoleplay.rtw'));
  const packageInstallMs=Date.now()-installStarted;
  const preparedCache=process.env.RTWKIT_RECOVERY_EXPECT_PREPARED==='1';
  async function compiledFiles(){
    const entries=await readdir(join(home,'.wasmtime-cache','modules'),{recursive:true,withFileTypes:true});
    return (await Promise.all(entries.filter(e=>e.isFile()&&!e.name.endsWith('.stats')).map(async e=>{
      const file=join(e.parentPath,e.name),info=await stat(file);
      return {file,size:info.size,mtimeMs:info.mtimeMs};
    }))).sort((a,b)=>a.file.localeCompare(b.file));
  }
  const beforeCache=preparedCache?await compiledFiles():null;
  if(preparedCache){
    assert.ok(beforeCache.length>0,'template installation prepared native cache before the Host starts');
    log('private local WASM cache populated during template installation, before Host or World creation');
  }
  if(process.env.RTWKIT_RECOVERY_EPHEMERAL_PORT==='1')await appendFile(join(home,'profiles/baseline.toml'),'\n[[preferences]]\nscope-id = "host"\ninstance-id = '+JSON.stringify(runtimeInstance)+'\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n');
  host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:process.env.RTWKIT_RECOVERY_HOST_LOG??'info'},stdio:['ignore','pipe','pipe']});
  for(const s of[host.stdout,host.stderr])s.on('data',b=>hostLog+=b);
  const launch=await eventually(()=>{if(host.exitCode!==null)throw Error('Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostLog)?.[1];},'host ready',60000);
  if(process.env.RTWKIT_RECOVERY_EPHEMERAL_PORT!=='1')assert.equal(launch,'http://127.0.0.1:44719/');assert.ok(!hostLog.includes('Rintawa browser launch (private'));
  chrome=spawn(process.env.CHROMIUM_BINARY??'/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--no-first-run','--remote-debugging-port=0','--user-data-dir='+join(root,'chromium'),'about:blank'],{stdio:['ignore','ignore','pipe']});
  chrome.stderr.on('data',b=>chromeLog+=b);
  const port=await eventually(async()=>{try{return(await readFile(join(root,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}},'browser ready');
  const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  if(traceEnabled)traceBridge(cdp.socket);
  await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});
  for(const method of['Runtime.enable','Page.enable','Log.enable','Network.enable'])await cdp.call(method);
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  if(process.env.RTWKIT_RECOVERY_RECONNECT==='1'){
    await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`if(window===window.top){
      const Native=WebSocket;
      window.WebSocket=class extends Native{constructor(...args){super(...args);window.__testRootSocket=this;}};
    }`});
  }
  if(process.env.RTWKIT_RECOVERY_DROP_CREATE_ACK==='1'){
    await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`{
      const Native=WebSocket;window.__worldCreateCount=0;window.__worldCreateAckLost=false;
      window.WebSocket=class extends Native{
        constructor(...args){super(...args);this.addEventListener('message',event=>{
          try{const row=JSON.parse(event.data);if(row.id===this.__worldCreateId&&row.ok){this.__worldCreateId=undefined;window.__worldCreateAckLost=true;event.stopImmediatePropagation();}}catch{}
        });}
        send(data){try{const row=JSON.parse(data);if(row.method==='world-sessions.create-from-template-with-permissions'){window.__worldCreateCount++;this.__worldCreateId=row.id;}}catch{}super.send(data);}
      };
    }`});
  }
  if(dropExecutionAck){
    await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`{
      const Native=WebSocket;window.__executionBeginCount=0;window.__executionAckLost=false;
      window.WebSocket=class extends Native{
        constructor(...args){super(...args);this.__executionQueries=new Map();this.__executionHandles=new Set();this.addEventListener('message',event=>{
          try{
            const row=JSON.parse(event.data),query=this.__executionQueries.get(row.id);
            if(!query)return;
            this.__executionQueries.delete(row.id);
            if(query.kind==='begin'&&row.ok&&typeof row.value==='string'){
              this.__executionHandles.add(query.channel+':'+row.value);
            }else if(query.kind==='poll'&&row.ok&&Array.isArray(row.value)){
              const admitted=row.value.some(value=>{
                try{const answer=JSON.parse(atob(typeof value==='string'?value:value.payload));
                  return answer.ok===true&&answer.value?.status==='pending'&&typeof answer.value?.operation==='string'&&Number.isInteger(answer.value?.deadlineMillis);
                }catch{return false;}
              });
              if(admitted&&!window.__executionAckLost){
                window.__executionAckLost=true;this.__executionHandles.delete(query.key);
                event.stopImmediatePropagation();
              }
            }
          }catch{}
        });}
        send(data){
          try{
            const row=JSON.parse(data),channel=String(row.channel);
            if(row.method?.startsWith('transport.begin-query')&&row.args?.point==='rintawa/execution/v3'){
              const call=JSON.parse(atob(row.args.payload));
              if(call.method==='begin'){window.__executionBeginCount++;this.__executionQueries.set(row.id,{kind:'begin',channel});}
            }else if(row.method?.startsWith('transport.poll-query')){
              const key=channel+':'+String(row.args?.handle);
              if(this.__executionHandles.has(key))this.__executionQueries.set(row.id,{kind:'poll',key});
            }
          }catch{}
          super.send(data);
        }
      };
    }`});
  }
  if(failTerminalRead)await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const Native=WebSocket;window.__terminalReadFaults=0;window.__terminalReadEarlyFaults=0;window.__terminalReadArmed=false;
    window.WebSocket=class extends Native{
      constructor(...args){super(...args);this.__readQueries=new Map();this.__readHandles=new Map();this.addEventListener('message',event=>{
        try{
          const row=JSON.parse(event.data),query=this.__readQueries.get(row.id);if(!query)return;
          this.__readQueries.delete(row.id);
          if(query.phase==='begin'&&row.ok&&typeof row.value==='string')this.__readHandles.set(query.channel+':'+row.value,query.kind);
          else if(query.phase==='poll'&&row.ok&&Array.isArray(row.value)){
            this.__readHandles.delete(query.key);
            if(query.kind==='execution'&&row.value.some(value=>{try{const answer=JSON.parse(atob(typeof value==='string'?value:value.payload));return answer.ok===true&&answer.value?.status==='completed';}catch{return false;}}))window.__terminalReadArmed=true;
            if(query.kind==='recent'&&row.value.length===1){
              // Suppress delivery of the newly committed row before terminal
              // status as well; otherwise a hint can reconcile the UI first
              // and make this fault injection incapable of detecting stale UI.
              const raw=atob(typeof row.value[0]==='string'?row.value[0]:row.value[0].payload);
              const early=!window.__terminalReadArmed&&raw.includes('Fixture reply 1:');
              const terminal=window.__terminalReadArmed&&window.__terminalReadFaults<2;
              if(early||terminal){
                const code=early?(window.__terminalReadEarlyFaults++,'unavailable'):window.__terminalReadFaults++===0?'unavailable':'limit-exceeded';
                const fault=btoa(JSON.stringify({ok:false,error:{code}}));
                row.value=[typeof row.value[0]==='string'?fault:{...row.value[0],payload:fault}];
                event.stopImmediatePropagation();this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(row)}));
              }
            }
          }
        }catch{}
      });}
      send(data){try{const row=JSON.parse(data),channel=String(row.channel);
        if(row.method?.startsWith('transport.begin-query')){
          const call=JSON.parse(atob(row.args.payload));
          const kind=row.args.point==='rintawa/chat/v1'&&call.method==='recent'?'recent':row.args.point==='rintawa/execution/v3'&&call.method==='status'?'execution':null;
          if(kind)this.__readQueries.set(row.id,{phase:'begin',kind,channel});
        }else if(row.method?.startsWith('transport.poll-query')){
          const key=channel+':'+String(row.args?.handle),kind=this.__readHandles.get(key);
          if(kind)this.__readQueries.set(row.id,{phase:'poll',kind,key});
        }
      }catch{}super.send(data);}
    };
  }`});
  cdp.rootFrame=(await cdp.call('Page.navigate',{url:launch})).frameId;await cdp.waitShell();
  assert.equal(await cdp.evaluate('location.href'),launch,'canonical stable URL after admission');
  assert.ok(await cdp.evaluate('!!sessionStorage.getItem("rintawa.session")'),'internal session was established without a private link');
  sampling=setInterval(()=>void sample(),2000);
  if(process.env.RTWKIT_RECOVERY_VIEW_PRESENTATION==='1'){
    mark('view presentation');
    await cdp.click('Panel Probe');
    let probe=await panel('canvas');
    await eventually(()=>cdp.evaluate('!!window.fixturePresentation',probe),'presentation fixture ready');
    await cdp.evaluate(`(async()=>{const client=window.fixturePresentation,target=(await client.views()).find(v=>v.title==='Panel Probe');await client.openView(target,{presentation:'dialog',state:{marker:'dialog'}})})()`,probe);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".view-dialog-overlay dialog:modal")'),'extension opens dialog');
    const modalProbe=await eventually(async()=>{
      for(const frame of await cdp.panelContexts('canvas'))if(await cdp.evaluate('window.fixturePresentation?.initialState.marker==="dialog"',frame))return frame;
    },'modal receives initial view state');
    assert.equal((await cdp.panelContexts('canvas')).length,2,'separate Home and modal bindings');
    assert.equal(await cdp.evaluate(`window.fixturePresentation.request('ui.close-view',{id:'another'}).then(()=> 'unexpected',error=>error.code)`,modalProbe),'invalid-request','close cannot select another binding');
    await cdp.evaluate(`(()=>{void window.fixturePresentation.closeView().catch(error=>{document.querySelector('#result').textContent=error.message;});return true})()`,modalProbe);
    await eventually(async()=>(await cdp.panelContexts('canvas')).length===1,'closing modal releases only its frame');
    assert.equal(await cdp.evaluate('!!window.fixturePresentation',probe),true);
    log('extension dialog mount and close verified');
    // The panel request deliberately remounts its own source frame. Do not
    // await a CDP evaluation in an execution context that is being retired.
    await cdp.evaluate(`(()=>{const client=window.fixturePresentation;void client.views().then(views=>client.openView(views.find(v=>v.title==='Panel Probe'),{presentation:'panel',state:{marker:'panel'}})).catch(error=>{document.querySelector('#result').textContent=error.message;});return true})()`,probe);
    const homeProbe=await eventually(async()=>{
      for(const frame of await cdp.panelContexts('canvas'))if(await cdp.evaluate('window.fixturePresentation?.initialState.marker==="panel"',frame))return frame;
    },'same view opens as full Home panel with new state');
    assert.equal(await cdp.evaluate('!!document.querySelector(".view-dialog-overlay")'),false);
    await cdp.evaluate(`(()=>{void window.fixturePresentation.closeView().catch(()=>{});return true})()`,homeProbe);
    await eventually(async()=>(await cdp.panelContexts('canvas')).length===0,'extension closes its own Home presentation');
    log('ordinary extension opens a single view as dialog or Home panel; modal cleanup preserves underlying binding and state is delivered');
  }
  mark('provider setup');
  await shot('00-home');
  await cdp.openSettingsSection('Ai Provider');
  const ai=await panel('.ai-settings');
  await cdp.click('Add provider',ai);await cdp.click('Ollama',ai);
  await cdp.setInput('#ai-label','Deterministic local fixture',ai);
  await cdp.setInput('#ai-url',origin+'/v1',ai);await cdp.setInput('#ai-model',paired||memoryProbe||discoveryReal?pairedModel:'fixture-model',ai);
  if(paired||memoryProbe||discoveryReal){await cdp.evaluate('document.querySelector(".ai-settings details").open=true',ai,true);await cdp.setInput('#ai-timeout','300',ai);await cdp.setInput('#ai-output','2048',ai);await cdp.setInput('#ai-temperature','0',ai);}
  await cdp.click('Save provider',ai);await cdp.click('Allow selected');await waitText('Models loaded',ai);await shot('01-provider');
  await cdp.click('Close dialog');log('configure provider and grant loopback access in UI');
  mark('new world');
  await cdp.click('New World');await cdp.setInput('#world-name',paired?'Paired rain scene':'Recovery library');
  await eventually(()=>cdp.evaluate('!!document.querySelector(".template-approval input")'),'world permission review');
  await cdp.evaluate('document.querySelector(".template-approval input").click()');
  if(startupOnly)await cdp.evaluate(`(()=>{window.__startupErrors=[];new MutationObserver(()=>{const text=document.querySelector('.shell-error')?.innerText;if(text&&!window.__startupErrors.includes(text))window.__startupErrors.push(text);}).observe(document.body,{subtree:true,childList:true,characterData:true});})()`);
  const createStarted=Date.now();await cdp.click('Create world');
  let duringPreparation=null;
  if(startupOnly && process.env.RTWKIT_RECOVERY_RESPONSIVE_STARTUP==='1'){
    // Wait for real Host acknowledgement with an authoritative pending state,
    // not merely an optimistic local spinner. Then mount a fresh Home surface.
    const pendingWorld=()=>cdp.worldCalls.some(row=>row.ok&&row.method==='world-sessions.list-worlds'&&Array.isArray(row.value)&&row.value.some(world=>world.title==='Recovery library'&&world.pendingActive===true&&!world.active));
    await eventually(pendingWorld,'authoritative pending World state',30000);
    await eventually(()=>cdp.evaluate('!document.querySelector("dialog:modal")'),'creation dialog closed');
    const start=Date.now(),offset=cdp.worldCalls.length;
    await cdp.click('Home');
    const homeContext=await panel('.home-content');
    await waitText('Recovery library',homeContext);
    const livePending=()=>cdp.worldCalls.slice(offset).some(row=>row.ok&&row.method==='world-sessions.list-worlds'&&Array.isArray(row.value)&&row.value.some(world=>world.title==='Recovery library'&&world.pendingActive===true&&!world.active));
    await eventually(livePending,'fresh Home read while compilation is pending',10000);
    duringPreparation=Date.now()-start;
    assert.ok(duringPreparation<10000,'fresh Home read completes during cold preparation');
    await cdp.click('Open world Recovery library');
    log('Home remains interactive and returns authoritative pending World state during cold preparation');
  }
  const wizard=await panel('.narrator-app');await waitText('Tavern Character Card',wizard);
  if(startupOnly){
    const createAck=cdp.worldCalls.find(row=>row.method==='world-sessions.create-from-template-with-permissions'&&row.ok&&row.receivedAt>=createStarted);
    assert.ok(createAck,'durable creation acknowledgement');
    const timing=[{kind:'template-package-install',elapsedMs:packageInstallMs},
      {kind:'fresh-create-publication',elapsedMs:createAck.receivedAt-createStarted},
      {kind:'fresh-create-and-activate',elapsedMs:Date.now()-createStarted}];
    if(duringPreparation!==null)timing.push({kind:'home-read-during-preparation',elapsedMs:duringPreparation});
    if(process.env.RTWKIT_RECOVERY_RECONNECT==='1'){
      mark('actual socket closure and automatic reconnect');
      const before=cdp.worldCommands.filter(row=>row.method.startsWith('world-sessions.create-')||row.method==='world-sessions.set-active').length;
      const start=Date.now();
      assert.equal(await cdp.evaluate('(()=>{const socket=window.__testRootSocket;if(!socket||socket.readyState!==WebSocket.OPEN)return false;window.__closedRootSocket=socket;socket.close();return true;})()'),true);
      await eventually(()=>cdp.evaluate('window.__testRootSocket!==window.__closedRootSocket&&window.__testRootSocket?.readyState===WebSocket.OPEN'),'new authenticated root socket',20000);
      const current=await panel('.narrator-app');await waitText('Tavern Character Card',current);
      assert.equal(cdp.worldCommands.filter(row=>row.method.startsWith('world-sessions.create-')||row.method==='world-sessions.set-active').length,before,'no lifecycle replay on reconnect');
      timing.push({kind:'automatic-reconnection',elapsedMs:Date.now()-start});
      log('actual root socket closure automatically restored the same World without lifecycle replay');
    }
    for(let index=0;index<2;index++){
      mark('world startup restart '+(index+1));
      await cdp.click('Stop World');await cdp.waitText('Start World');
      const started=Date.now();await cdp.click('Start World');
      const current=await panel('.narrator-app');await waitText('Tavern Character Card',current);
      timing.push({kind:'restart',elapsedMs:Date.now()-started});
    }
    const errs=await cdp.evaluate('window.__startupErrors');
    if(process.env.RTWKIT_RECOVERY_RESTART_HOST==='1'){
      mark('restart Host with same artifact cache');
      await cdp.click('Stop World');await cdp.waitText('Start World');
      // This branch tests a clean application/Host restart, separately from the
      // injected live-socket failure above. Close the old page before stopping
      // its Host so it does not reconnect to a deliberately retired address.
      await cdp.call('Page.navigate',{url:'about:blank'});
      await stopChild(host,'SIGINT');
      assert.ok(host.exitCode!==null||host.signalCode!==null,'first Host exited before second opens home');
      const offset=hostLog.length, started=Date.now();
      host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:process.env.RTWKIT_RECOVERY_HOST_LOG??'info'},stdio:['ignore','pipe','pipe']});
      for(const stream of [host.stdout,host.stderr])stream.on('data',bytes=>hostLog+=bytes);
      const secondLaunch=await eventually(()=>{if(host.exitCode!==null)throw Error('second Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostLog.slice(offset))?.[1];},'second Host ready',60000);
      cdp.rootFrame=(await cdp.call('Page.navigate',{url:secondLaunch})).frameId;await cdp.waitShell();
      await cdp.click('Open world Recovery library');
      const activation=Date.now();await cdp.click('Start World');
      const current=await panel('.narrator-app');await waitText('Tavern Character Card',current);
      timing.push({kind:'second-host-activate',elapsedMs:Date.now()-activation,hostAndActivationMs:Date.now()-started});
    }
    if(preparedCache){
      assert.deepEqual(await compiledFiles(),beforeCache,'World creation and subsequent Host/World restarts reuse the prepared machine code without rewriting it');
      log('native compiled cache files unchanged across creation and restarts');
    }
    await writeFile(join(root,'startup-timing.json'),JSON.stringify({timing,shellErrors:errs,preparedCodeFiles:beforeCache?.length??null},null,2));
    assert.equal(requests.filter(r=>r.method==='POST').length,0);
    log('cold creation and two actual World restarts measured without model calls');
  } else {
  if(process.env.RTWKIT_RECOVERY_DROP_CREATE_ACK==='1'){
    assert.equal(await cdp.evaluate('window.__worldCreateCount'),1,'creation mutation is never replayed');
    assert.equal(await cdp.evaluate('window.__worldCreateAckLost'),true,'actual successful acknowledgement was dropped');
    log('lost create acknowledgement reconciled by exact World identity without replay');
  }
  let chat;
  if(paired){
    const title=pairScene==='group'?'Разговор Каи и Кор':pairScene==='single'?'Разговор с Каей':'Запасной ключ',narrator='Рассказчик';
    mark('paired custom story');
    await finishCustomSetup(cdp,wizard,{title,narrator,player:pairFixture.PLAYER,setting:pairFixture.SETTING,opening:pairFixture.OPENING});
    chat=await panel('.chat');await waitText(pairFixture.OPENING,chat);await ready(chat);await shot('02-opening');
    log('exact paired custom opening and setting');
    // Fresh setup creates only Narrator and player. Pause any already-enrolled
    // narrator pair and disable enrollment before the two other Characters join.
    mark('paired memory controls');
    await cdp.splitPanel('Psychology');
    const memory=await panel('.memory'),toggle='input[aria-label="Automatic psychology defaults"]';
    await eventually(()=>cdp.evaluate('!!document.querySelector(".memory-setup summary")',memory),'scene psychology settings');
    await cdp.evaluate('document.querySelector(".memory-setup").open=true',memory,true);
    await eventually(()=>cdp.evaluate('!!document.querySelector('+JSON.stringify(toggle+':not(:disabled)')+')',memory),'automatic defaults loaded',90000);
    if(retainedMemoryDefaults){
      assert.equal(await cdp.evaluate('document.querySelector('+JSON.stringify(toggle)+').checked',memory),true,'stock automatic psychology defaults enabled');
    }else{
      if(await cdp.evaluate('document.querySelector('+JSON.stringify(toggle)+').checked',memory))await cdp.evaluate('document.querySelector('+JSON.stringify(toggle)+').click()',memory,true);
      await eventually(()=>cdp.evaluate('!document.querySelector('+JSON.stringify(toggle)+').checked&&!document.querySelector('+JSON.stringify(toggle)+').disabled',memory),'automatic defaults off',90000);
    }
    async function selectOption(selector,label,context){
      await eventually(()=>cdp.evaluate(`(()=>{const s=document.querySelector(${JSON.stringify(selector)});const o=[...s?.options??[]].find(o=>o.textContent===${JSON.stringify(label)});if(!o||s.disabled)return false;s.value=o.value;s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`,context,true),'option '+label,90000);
    }
    await selectOption('select[aria-label="Conversation"]',title,memory);
    await selectOption('select[aria-label="Character"]',narrator,memory);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".memory .memory-heading")||[...document.querySelectorAll("button")].some(b=>b.textContent==="Set up memory"&&!b.disabled)',memory),'narrator memory loaded',90000);
    if(!retainedMemoryDefaults&&await cdp.evaluate('!!document.querySelector(".memory-heading")',memory)){
      await cdp.evaluate('document.querySelector("details.memory-advanced").open=true',memory,true);
      if(await cdp.evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent==="Pause memory")',memory))await cdp.click('Pause memory',memory);
      await waitText('Memory paused',memory);
    }
    await shot('paired-memory');
    log(retainedMemoryDefaults?'stock Memory defaults retained; no new actor pair opened manually':'automatic defaults disabled, narrator existing pair paused or absent');
    if(!pairedMockTurns&&!pairedDry&&!pairedRealDefaults){
      // Matched public-narration comparison must not include an unrelated
      // background observation. Discovery has its own actual lifecycle and
      // usage fixtures; disable it through the real World UI for this run.
      await cdp.splitPanel('World discovery');
      const discovery=await panel('.discovery');
      const selector='input[aria-label="Automatic discovery"]';
      await eventually(()=>cdp.evaluate('!!document.querySelector('+JSON.stringify(selector+':not(:disabled)')+')',discovery),'discovery policy loaded',90000);
      if(await cdp.evaluate('document.querySelector('+JSON.stringify(selector)+').checked',discovery))
        await cdp.evaluate('document.querySelector('+JSON.stringify(selector)+').click()',discovery,true);
      await eventually(()=>cdp.evaluate('!document.querySelector('+JSON.stringify(selector)+').checked&&!document.querySelector('+JSON.stringify(selector)+').disabled',discovery),'automatic discovery off for matched public comparison',90000);
      await cdp.click('Workspace controls');await cdp.click('Close active view');
      await eventually(async()=>!(await cdp.panelContexts('.discovery')).length,'discovery panel closed after policy confirmation',30000);
      log('automatic discovery disabled in the isolated matched public comparison');
    }
    mark('paired characters');
    await cdp.splitPanel('Characters');
    const characters=await panel('.characters');
    for(const name of pairActors){
      await cdp.click('Add Character',characters);
      await eventually(()=>cdp.evaluate('!!document.querySelector(".profile-editor label input:not(:disabled)")',characters),'profile editor');
      await cdp.setInput('.profile-editor label input',name,characters);
      // Description and Personality are labels around their own textarea.
      await cdp.setInput('.profile-editor label:nth-of-type(3) textarea',pairFixture.CARDS[name],characters);
      await cdp.click('Save Character',characters);
      await eventually(()=>cdp.evaluate(`!document.querySelector(".profile-editor")&&[...document.querySelectorAll(".character-card strong")].some(e=>e.textContent===${JSON.stringify(name)})`,characters),'saved '+name,90000);
    }
    if(process.env.RTWKIT_RECOVERY_CHARACTER_INLINE==='1'){
      const count=await cdp.evaluate('document.querySelectorAll(".character-card").length',characters);
      assert.ok(count>=2,'at least two cards');
      const select=async name=>cdp.evaluate(`(()=>{const row=[...document.querySelectorAll('.character-card')].find(c=>c.querySelector('strong').textContent===${JSON.stringify(name)});if(!row)throw Error('Card absent');row.querySelector('.character-card-toggle').click();})()`,characters,true);
      // Expand the existing card directly.
      await select(pairActors[0]);
      await eventually(()=>cdp.evaluate(`document.querySelector('.character-card.selected strong')?.textContent===${JSON.stringify(pairActors[0])}`,characters),'expanded original character card');
      assert.equal(await cdp.evaluate('document.querySelectorAll(".character-card").length',characters),count);
      assert.equal(await cdp.evaluate('document.querySelectorAll(".character-card .character-card-toggle[aria-expanded=true]").length',characters),1);
      assert.equal(await cdp.evaluate('document.querySelectorAll(".character-card.selected .profile-editor").length',characters),1);
      assert.equal(await cdp.evaluate('!!document.querySelector(".character-detail")',characters),false);
      await shot('character-inline-expanded');
      await eventually(()=>cdp.evaluate(`document.querySelector('.profile-editor label input')?.value===${JSON.stringify(pairActors[0])}`,characters),'expanded card opens correct editor');
      await select(pairActors[0]);
      await eventually(()=>cdp.evaluate('!document.querySelector(".character-card.selected")',characters),'same card collapses');
      assert.equal(await cdp.evaluate('document.querySelectorAll(".character-card").length',characters),count);
      await select(pairActors[1]);
      await eventually(()=>cdp.evaluate(`document.querySelector('.character-card.selected strong')?.textContent===${JSON.stringify(pairActors[1])}`,characters),'second card expands in place');
      log('existing character card expands, edits, collapses and switches without duplicate list rows');
    }
    await shot('paired-characters');
    mark('paired scene membership');
    await cdp.splitPanel('Scenes');
    const scenes=await panel('.scenes');
    await cdp.click(title,scenes);
    await eventually(()=>cdp.evaluate(`!!document.querySelector('input[aria-label="Search context items"]:not(:disabled)')`,scenes),'scene membership editor',90000);
    assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="Scene description"]').value`,scenes),pairFixture.SETTING);
    for(const name of pairActors){
      await cdp.setInput('[aria-label="Search context items"]',name,scenes);
      await eventually(()=>cdp.evaluate(`(()=>{const row=[...document.querySelectorAll(".scene-member")].find(r=>r.querySelector("span")?.firstChild?.textContent===${JSON.stringify(name)}&&r.querySelector("button")?.textContent==="Add");const button=row?.querySelector("button");if(!button||button.disabled)return false;button.click();return true;})()`,scenes,true),'add '+name,90000);
      await eventually(()=>cdp.evaluate(`[...document.querySelectorAll(".scene-member")].some(r=>r.querySelector("span")?.firstChild?.textContent===${JSON.stringify(name)}&&r.querySelector("button")?.textContent==="Remove")`,scenes),'member '+name,90000);
    }
    if(process.env.RTWKIT_RECOVERY_SCENE_RESPONSIVE==='1'){
      const layout=await cdp.evaluate(`(()=>{const root=document.querySelector('.scenes'),a=root.querySelector('aside').getBoundingClientRect(),b=root.querySelector('section').getBoundingClientRect();return {width:root.clientWidth,sideLeft:a.left,editorLeft:b.left,sideBottom:a.bottom,editorTop:b.top,editorWidth:b.width};})()`,scenes);
      assert.ok(layout.width<=600,'fixture has narrow scene pane');assert.ok(Math.abs(layout.sideLeft-layout.editorLeft)<2&&layout.editorTop>=layout.sideBottom-1&&layout.editorWidth>=layout.width-2,'narrow scene uses full-width stacked editor');
      await shot('scene-narrow-stacked');
      await cdp.click('Current scenes',scenes);await eventually(()=>cdp.evaluate('!!document.querySelector(".scene-selection")&&getComputedStyle(document.querySelector(".scenes")).display==="none"',scenes),'current scenes hides editor');
      await cdp.click('Scene editor',scenes);await eventually(()=>cdp.evaluate('getComputedStyle(document.querySelector(".scenes")).display!=="none"&&!document.querySelector(".scene-selection")',scenes),'editor restored without duplicate panel');
      log('narrow Scenes layout stacks list/editor and tabs do not duplicate panels');
    }
    await shot('paired-scene');log('all exact character cards are in the native scene');
    // Leave the group UI setup as proof, without any provider invocation.
    if(!pairedDry){
      mark(pairedMockTurns?'paired mock group turns':'paired real turns');
      const transcript=()=>cdp.evaluate('[...document.querySelectorAll("article.message:not(.reply-preview)")].map(r=>({actor:r.querySelector(".message-body strong")?.textContent,role:r.querySelector(".message-avatar")?.classList.contains("user")?"player":"actor",content:r.querySelector(".message-body p")?.textContent}))',chat);
      const sceneActions=pairFixture.SCENES[pairScene][1];
      const actions=pairedRealDefaults?[...sceneActions,
        'Кор, что ты думаешь о решении Каи?',
        'Кая, спроси Кор, почему она хочет уйти одна?'] : explicitExchange?['А теперь поговорите пожалуйста друг с другом','Кая, Кор, поговорите друг с другом: Кор хочет уйти одна под дождь, а Кая против. Я пока послушаю.',...(pairedMockMemory?['Кая, Кор, поговорите друг с другом: обсудите, что делать дальше.']:[])]:pairedMockTurns?Array.from({length:pairedMockTurns},(_,index)=>sceneActions[index%sceneActions.length]+' (Test '+(index+1)+'.)'):sceneActions;
      for(const action of actions){
        const row=await begin(chat,action);
        const hold=pairScene==='single'&&action===sceneActions[1];
        if(hold)await eventually(()=>cdp.evaluate('!!document.querySelector("[data-testid=reply-live]")',chat),'hold acknowledged',30000);
        else await eventually(()=>requests.some(r=>r.turn===turn&&(r.kind==='output'||r.kind==='direction')),'first public provider request',90000);
        await eventually(async()=>{
          const state=await cdp.evaluate('({preview:document.querySelector("[data-testid=reply-preview] .message-body p")?.textContent,ready:!!document.querySelector(".composer textarea:not(:disabled)"),notice:document.querySelector(".thread-notices")?.innerText})',chat);
          if(state.preview){row.firstVisible=Date.now();return true;}
          if(state.ready&&state.notice)throw Error(state.notice);
          return state.ready;
        },'first public content or terminal result',920000);
        await eventually(()=>cdp.evaluate('!!document.querySelector(".composer textarea:not(:disabled)")',chat),'paired turn terminal',920000);
        row.finished=Date.now();
        const rows=await transcript();
        const anchors=rows.map((message,index)=>message.content===action&&message.actor===pairFixture.PLAYER?index:-1).filter(index=>index>=0);
        assert.equal(anchors.length,1,'exactly one committed player action');
        row.publications=rows.slice(anchors[0]+1);
        row.notice=await cdp.evaluate('document.querySelector(".thread-notices")?.innerText??""',chat);
        await writeFile(join(root,'transcript.json'),JSON.stringify(rows,null,2));
        await writeFile(join(root,'transcript.txt'),rows.map(r=>r.actor+'\n'+r.content).join('\n\n'));
        assert.ok(row.publications.length<=3);assert.ok(!row.notice,row.notice);
        if(hold){
          assert.equal(row.publications.length,0,'explicit player hold produces no publication');
          assert.equal(requests.filter(r=>r.turn===turn&&r.method==='POST').length,0,'hold needs no model call');
        }
        if(pairScene==='single'&&turn===1)assert.equal(requests.find(r=>r.turn===turn&&r.method==='POST').kind,'output','direct named request skips paid initial direction');
        if(process.env.RTWKIT_RECOVERY_SINGULAR_ADDRESS==='1'&&!pairedMockTurns&&((pairScene==='group'&&turn===2)||(pairScene==='continuity'&&turn===3))){
          const calls=requests.filter(r=>r.turn===turn&&r.method==='POST');
          assert.deepEqual(row.publications.map(p=>p.actor),[pairScene==='group'?'Кая':'Кор'],'singular explicit address receives only the named answer');
          assert.equal(calls.length,1,'singular address needs one model call');assert.equal(calls[0].kind,'output');
        }
        if(pairScene==='continuity'&&!pairedMockTurns){
          const calls=requests.filter(r=>r.turn===turn&&r.method==='POST');
          if(process.env.RTWKIT_RECOVERY_FOCUSED_PROMPT==='1'){
            if(turn===1){assert.equal(calls.filter(r=>r.kind==='direction').length,1,'ordinary fact needs one semantic decision');assert.equal(row.publications.length,1,'ordinary fact has one useful reaction');assert.match(row.publications[0].content.toLowerCase(),/ключ|чаш|подоконник/,'reaction grounds itself in newest fact');}
            if(turn===2){assert.match(row.publications[0]?.content.toLowerCase(),/почему[^?]*\?/,'named handoff actually asks the requested why question');}
          }
          if(turn===2){
            assert.deepEqual(row.publications.map(p=>p.actor),['Кая','Кор'],'explicit ask must be a bounded exact two-person exchange');
            assert.ok(calls.every(r=>r.kind==='output'),'explicit ask needs no paid direction');
          }
          if(turn===3){
            assert.equal(calls[0]?.kind,'output','conditional direct question skips paid initial direction');
            assert.equal(row.publications[0]?.actor,'Кор','the uniquely addressed actor answers first');
            const answer=row.publications[0].content.toLowerCase();
            assert.ok(answer.includes('син')&&answer.includes('чаш')&&answer.includes('подоконник'),'first addressed answer recalls the exact key location');
          }
        }
        if(pairedRealDefaults){
          const actors=row.publications.map(p=>p.actor);
          if(turn===1||turn===4)assert.deepEqual(actors,['Кая','Кор'],'explicit exchange has two independently attributed replies with stock background observers');
          if(turn===2||turn===3)assert.deepEqual(actors,[turn===2?'Кая':'Кор'],'direct address produces only the requested actor reply');
          assert.ok(row.firstVisible,'nonempty streamed reply must be visible');
        }
        if(pairedMockTurns){
          assert.deepEqual(row.publications.map(p=>p.actor),['Кая','Кор'],'two independently attributed NPC beats');
          assert.deepEqual(row.publications.map(p=>p.content),['Кая','Кор'].map(actor=>'Fixture '+actor+' reply '+turn+': A separate response to the other actor.'));
          assert.equal(requests.filter(r=>r.turn===turn&&r.kind==='output').length,2);
          if(explicitExchange)assert.equal(requests.filter(r=>r.turn===turn&&r.kind==='direction').length,0,'explicit exchange must not pay for speaker selection');
        }
        console.log('MATCHED_TURN',JSON.stringify(row));
        if(pairedMockMemory)await pause(2000);
      }
      await pause(1500);
      if(pairedRealDefaults){
        await eventually(()=>['Кая','Кор'].every(actor=>requests.some(r=>r.kind==='analysis'&&r.observer===actor&&r.done))&&requests.some(r=>r.kind==='discovery'&&r.done),'actual private analyses and joint discovery completed',600000);
        await eventually(()=>requests.filter(r=>r.method==='POST').every(r=>r.done&&!r.error)&&Date.now()-Math.max(...requests.filter(r=>r.method==='POST').map(r=>r.closed??r.started))>=5000,'actual background work drained',600000);
        assert.ok(requests.filter(r=>r.method==='POST').every(r=>r.realInference&&r.usage),'actual usage receipts for all public and background calls');
        log('all stock public, private psychology and discovery requests completed with actual local provider usage');
      }else if(pairedMockMemory){
        await eventually(()=>['Кая','Кор'].every(actor=>requests.some(r=>r.kind==='analysis'&&r.observer===actor&&r.completed)), 'automatic psychology for both newly joined actors',60000);
        log('both new NPCs automatically issued private psychology analysis without opening their Memory pair');
      }else assert.ok(!requests.some(r=>r.kind==='analysis'),'unexpected automatic analysis in disabled memory probe');
      if(!pairedMockTurns&&!pairedRealDefaults){
        assert.ok(!requests.some(r=>r.kind==='discovery'),'unexpected background discovery in matched public comparison');
        assert.ok(requests.filter(r=>r.method==='POST').every(r=>r.done&&!r.error),'incomplete native request');
      }
      else if(!pairedRealDefaults)assert.ok(requests.filter(r=>r.method==='POST').every(r=>r.status===200&&!r.error&&r.completed),'incomplete mock request');
      log(pairedMockTurns?'mock group actions complete; two distinct NPC beats each':'paired scene actions complete; actual public beats retained');
    }else{
      assert.equal(requests.filter(r=>r.method==='POST').length,0,'dry setup must not generate');
      log('paired browser setup dry run: no inference requests');
    }
  }else{
  const card={spec:'chara_card_v2',spec_version:'2.0',data:{name:'Ada',description:'A fictional librarian in a local software test.',personality:'Friendly.',scenario:'A quiet library.',first_mes:'Welcome to the test library.',mes_example:'',creator_notes:'',system_prompt:'Stay in character. Reply in one short sentence.',post_history_instructions:'',alternate_greetings:[],tags:[],creator:'test',character_version:'1',extensions:{}}};
  if(process.env.RTWKIT_RECOVERY_LARGE_CARD==='1'){
    card.data.description='Ada carefully maintains the library catalog. '.repeat(280);
    card.data.personality='Patient, observant, curious about old books. '.repeat(195);
    assert.ok(Buffer.byteLength(card.data.description)+Buffer.byteLength(card.data.personality)>16*1024,'fixture exceeds old direction-only profile budget');
    assert.ok([card.data.description,card.data.personality].every(text=>Buffer.byteLength(text)<16*1024),'individual profile fields remain supported');
  }
  if(memoryProbe)Object.assign(card.data,{description:'Ada is a librarian who helps visitors find books and misplaced objects.',personality:'Attentive, practical and careful with details.',scenario:'A quiet library with shelves and a cup on the windowsill.',first_mes:'Welcome to the library.',system_prompt:'Stay in character as Ada. Answer in one short sentence, recalling relevant details when asked.'});
  const cardFormat=externalCard?(externalCard.toLowerCase().endsWith('.png')?'png-external':'json-external'):process.env.RTWKIT_RECOVERY_CARD??'json-v2';
  let file=externalCard;
  if(!file){const fixtureCard=cardFixture(card,cardFormat);file=join(root,fixtureCard.filename);await writeFile(file,fixtureCard.bytes);}
  const input=await cdp.call('Runtime.evaluate',{expression:'document.querySelector("input[type=file]")',contextId:wizard.id},wizard.sessionId);
  const {node}=await cdp.call('DOM.describeNode',{objectId:input.result.objectId},wizard.sessionId);
  await cdp.call('DOM.setFileInputFiles',{backendNodeId:node.backendNodeId,files:[file]},wizard.sessionId);
  await cdp.call('Runtime.releaseObject',{objectId:input.result.objectId},wizard.sessionId);
  await finishImportedSetup(cdp,wizard,{reviewLimitations:!!externalCard});
  chat=await panel('.chat');
  if(externalCard)await eventually(()=>cdp.evaluate('!!document.querySelector("article.message:not(.reply-preview) .message-body p")?.textContent?.trim()',chat),'imported opening is committed',90000);
  else await waitText(card.data.first_mes,chat);
  await ready(chat);await shot('02-opening');
  log('create world, import card and start with no manual character, scene or execution configuration');
  if(process.env.RTWKIT_RECOVERY_SETTINGS_SCOPES==='1'){
    assert.ok(!externalCard,'settings scope fixture uses synthetic data');
    await cdp.setInput('.composer textarea','Unsent settings scope draft',chat);
    const before=cdp.worldCommands.filter(row=>row.method==='world-sessions.set-active').length;
    const scopeState=()=>cdp.evaluate(`(()=>{const nav=document.querySelector('.settings-scope-picker'),items=[...nav.querySelectorAll('[role=menuitemradio]')];return items.length?items.map(b=>({label:b.querySelector('span').textContent,active:b.getAttribute('aria-checked')})):[{label:nav.querySelector('.settings-scope-label').textContent,active:'true'}];})()`);
    await cdp.openSettings();
    let renderer=await panel('.settings-layout');
    await waitText('Execution',renderer);await waitText('Ai Provider',renderer);
    assert.equal((await cdp.body(renderer)).includes('Appearance'),false);
    assert.deepEqual(await scopeState(),[{label:'General',active:'false'},{label:'Recovery library',active:'true'}]);
    await cdp.click('Ai Provider',renderer);
    let scoped=await panel('.ai-settings');
    await eventually(()=>cdp.evaluate('!!document.querySelector(".ai-connections[data-scope=world]")',scoped),'World-specific AI choice');
    await waitText('Deterministic local fixture',scoped);
    await shot('world-settings-scope');
    await cdp.click('Settings scope');
    await eventually(()=>cdp.evaluate('!!document.querySelector("#settings-scope-menu:popover-open")'),'custom scope popup');
    const menuStyle=await cdp.evaluate(`(()=>{const e=document.querySelector('#settings-scope-menu'),s=getComputedStyle(e);return {background:s.backgroundColor,radius:s.borderRadius,selected:e.querySelector('[aria-checked=true] span').textContent,check:!!e.querySelector('[aria-checked=true] svg')};})()`);
    assert.notEqual(menuStyle.background,'rgba(0, 0, 0, 0)');assert.equal(menuStyle.radius,'9px');assert.equal(menuStyle.selected,'Recovery library');assert.equal(menuStyle.check,true);
    await shot('world-settings-popup');
    await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
    await eventually(()=>cdp.evaluate('!document.querySelector("#settings-scope-menu:popover-open")&&!!document.querySelector(".view-dialog-overlay dialog:modal")'),'Escape closes popup without closing Settings');
    renderer=await cdp.openSettingsSection('Appearance','general');
    assert.equal((await cdp.body(renderer)).includes('Execution'),false);
    const appearance=await panel('#settings-theme');
    await eventually(()=>cdp.evaluate('!document.querySelector("#settings-theme").disabled',appearance),'General Appearance connected');
    await cdp.evaluate(`(()=>{const e=document.querySelector('#settings-theme');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,'light');e.dispatchEvent(new Event('change',{bubbles:true}));})()`,appearance);
    await eventually(()=>cdp.evaluate('document.documentElement.style.colorScheme==="light"'),'global theme from World settings');
    await cdp.click('Ai Provider',renderer);scoped=await panel('.ai-settings');
    await waitText('Deterministic local fixture',scoped);
    assert.equal(await cdp.evaluate('!!document.querySelector(".ai-connections[data-scope=world]")',scoped),false);
    await shot('general-settings-scope');
    renderer=await cdp.openSettingsSection('Ai Provider','world');
    scoped=await panel('.ai-settings');await eventually(()=>cdp.evaluate('!!document.querySelector(".ai-connections[data-scope=world]")',scoped),'World AI restored');
    assert.equal(await cdp.evaluate('document.querySelector(".composer textarea").value',chat),'Unsent settings scope draft');
    assert.equal(cdp.worldCommands.filter(row=>row.method==='world-sessions.set-active').length,before);
    await cdp.click('Open as panel');
    await eventually(()=>cdp.evaluate('!document.querySelector(".view-dialog-overlay")&&!!document.querySelector(".workspace-tab[title=Settings]")'),'same Settings view opens in Dockview');
    renderer=await panel('.settings-layout');await waitText('Execution',renderer);
    assert.equal((await cdp.body(renderer)).includes('Appearance'),false);
    const beforeDialog=await cdp.evaluate(`[...document.querySelectorAll('.workspace-tab')].map(e=>e.dataset.panelId)`);
    await cdp.panelMenu('Settings','Open as dialog');
    await eventually(async()=>(await cdp.panelContexts('.settings-layout')).length===2,'same exact Settings view has independent dialog binding');
    assert.ok(await cdp.evaluate('!!document.querySelector(".view-dialog-overlay dialog:modal")'));
    // Chromium's native dialog close watcher uses the actual Escape virtual key.
    await cdp.evaluate(`document.querySelector('.view-dialog-overlay button[aria-label="Close dialog"]').focus()`);
    await cdp.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
    await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
    await eventually(async()=>(await cdp.panelContexts('.settings-layout')).length===1&&!await cdp.evaluate('!!document.querySelector(".view-dialog-overlay")'),'Escape releases only dialog mount');
    assert.deepEqual(await cdp.evaluate(`[...document.querySelectorAll('.workspace-tab')].map(e=>e.dataset.panelId)`),beforeDialog,'dialog did not alter dock layout');
    await cdp.middleClosePanel('Settings');await eventually(async()=>(await cdp.panelContexts('.settings-layout')).length===0,'closing Settings panel releases its own frame');
    await cdp.openPanel('Chat');
    assert.equal(await cdp.evaluate('document.querySelector(".composer textarea").value',chat),'Unsent settings scope draft');
    log('Settings uses the same view in a modal and Dockview; nested bindings and close/Escape preserve the existing workspace');
    await cdp.setInput('.composer textarea','',chat);
    await cdp.click('Stop World');await cdp.waitText('Start World');
    await cdp.openSettings();renderer=await panel('.settings-layout');await waitText('Appearance',renderer);await waitText('Ai Provider',renderer);
    assert.deepEqual(await scopeState(),[{label:'General',active:'true'}]);
    assert.equal((await cdp.body(renderer)).includes('Execution'),false);
    await cdp.click('Ai Provider',renderer);scoped=await panel('.ai-settings');
    await waitText('Deterministic local fixture',scoped);
    assert.equal(await cdp.evaluate('!!document.querySelector(".ai-connections[data-scope=world]")',scoped),false);
    assert.equal(await cdp.evaluate('document.documentElement.style.colorScheme',scoped),'light');
    await shot('stopped-world-general-settings');
    await cdp.click('Close dialog');
    await cdp.click('Home');await cdp.openSettings();renderer=await panel('.settings-layout');
    await waitText('Appearance',renderer);assert.deepEqual(await scopeState(),[{label:'General',active:'true'}]);
    await cdp.click('Open as panel');
    await eventually(()=>cdp.evaluate('!document.querySelector(".view-dialog-overlay")&&document.querySelector(".home-apps button[aria-current=page]")?.textContent==="Settings"'),'General Settings opens as Home panel');
    renderer=await panel('.settings-layout');await waitText('Appearance',renderer);
    await cdp.click('Worlds');
    await eventually(async()=>(await cdp.panelContexts('.settings-layout')).length===0,'Home Settings panel closes when choosing Worlds');
    await cdp.openWorld('Recovery library');await cdp.click('Start World');
    chat=await panel('.chat');await ready(chat);await waitText(card.data.first_mes,chat);
    log('General and World settings switch without navigation, preserve Chat draft and lifecycle; stopped World and Home use General; theme and shared AI catalog remain available');
  }
  if(process.env.RTWKIT_RECOVERY_CHARACTER_EDITOR==='1'){
    assert.ok(!externalCard);
    await cdp.openPanel('Characters');
    const characters=await panel('.characters');
    await eventually(()=>cdp.evaluate('document.querySelectorAll(".character-card").length>=2',characters),'initial characters');
    const count=await cdp.evaluate('document.querySelectorAll(".character-card").length',characters);
    const select=async name=>cdp.evaluate(`[...document.querySelectorAll('.character-card')].find(c=>c.querySelector('strong').textContent===${JSON.stringify(name)}).querySelector('.character-card-toggle').click()`,characters,true);
    await cdp.click('Add Character',characters);
    await cdp.setInput('.profile-editor label input','Fixture Tall NPC',characters);
    const portrait=join(root,'tall.png');
    const png=spawnSync('python3',['-c','import struct,zlib,sys; chunk=lambda t,d:struct.pack(">I",len(d))+t+d+struct.pack(">I",zlib.crc32(t+d)); sys.stdout.buffer.write(bytes.fromhex("89504e470d0a1a0a")+chunk(b"IHDR",struct.pack(">IIBBBBB",24,80,8,2,0,0,0))+chunk(b"IDAT",zlib.compress((bytes([0])+bytes([100,150,200])*24)*80))+chunk(b"IEND",b""))']);
    assert.equal(png.status,0);await writeFile(portrait,png.stdout);
    const input=await cdp.call('Runtime.evaluate',{expression:'document.querySelector("input[type=file]")',contextId:characters.id},characters.sessionId);
    const {node}=await cdp.call('DOM.describeNode',{objectId:input.result.objectId},characters.sessionId);
    await cdp.call('DOM.setFileInputFiles',{backendNodeId:node.backendNodeId,files:[portrait]},characters.sessionId);
    await eventually(()=>cdp.evaluate('document.querySelector(".portrait-preview")?.naturalHeight===80',characters),'portrait loaded',90000);
    await cdp.click('Save Character',characters);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".character-card strong")].some(e=>e.textContent==="Fixture Tall NPC")&&!document.querySelector(".profile-editor")',characters),'NPC saved',90000);
    await select('Fixture Tall NPC');
    await eventually(()=>cdp.evaluate('document.querySelector(".character-card.selected .profile-editor label input")?.value==="Fixture Tall NPC"',characters),'inline editor');
    assert.equal(await cdp.evaluate('document.querySelectorAll(".character-card").length',characters),count+1);
    assert.equal(await cdp.evaluate('[...document.querySelectorAll("button")].some(e=>e.textContent==="Edit")',characters),false);
    await eventually(()=>cdp.evaluate('(()=>{const i=document.querySelector(".selected .character-avatar img"),a=i?.parentElement;if(!i||i.naturalHeight!==80)return false;const r=i.getBoundingClientRect(),b=a.getBoundingClientRect();return r.bottom<=b.bottom+1&&r.right<=b.right+1&&getComputedStyle(i).objectFit==="cover"})()',characters),'portrait fits avatar');
    await shot('inline-character-editor');
    await cdp.click('Delete Character',characters);await cdp.click('Delete',characters);
    await eventually(()=>cdp.evaluate('![...document.querySelectorAll(".character-card strong")].some(e=>e.textContent==="Fixture Tall NPC")',characters),'NPC deleted',90000);
    await select('Ada');
    await eventually(()=>cdp.evaluate('document.querySelector(".character-card.selected .profile-editor label input")?.value==="Ada"',characters),'narrator editor');
    await cdp.click('Delete Character',characters);await cdp.click('Delete',characters);
    await waitText('The current Narrator and player cannot be deleted.',characters);
    assert.equal(await cdp.evaluate('document.querySelectorAll(".character-card").length',characters),count);
    await cdp.click('Cancel',characters);await cdp.openPanel('Chat');chat=await panel('.chat');await ready(chat);
    log('inline character editor, portrait fit, NPC deletion and narrator protection');
  }
  if(process.env.RTWKIT_RECOVERY_OFFLINE_ICONS==='1'){
    assert.ok(!externalCard,'offline icons use a synthetic World');
    const logo=()=>cdp.evaluate(`(()=>{const i=document.querySelector('.workspace-tab[title="Chat"] img');return !!i&&i.complete&&i.naturalWidth>0;})()`);
    await eventually(logo,'active package logo');
    const point=await cdp.panelTabPoint('Chat');
    await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'right',clickCount:1});
    await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'right',clickCount:1});
    await eventually(()=>cdp.evaluate('!!document.querySelector(".dv-context-menu")'),'tab context menu');
    const themed=await cdp.evaluate(`(()=>{const menu=document.querySelector('.dv-context-menu'),root=document.documentElement;
      const old=root.style.getPropertyValue('--rtw-raised');
      const initial=getComputedStyle(menu).backgroundColor;
      root.style.setProperty('--rtw-raised','rgb(18, 52, 86)');
      const changed=getComputedStyle(menu).backgroundColor;
      if(old)root.style.setProperty('--rtw-raised',old);else root.style.removeProperty('--rtw-raised');
      return {initial,changed};
    })()`);
    assert.notEqual(themed.initial,'rgba(0, 0, 0, 0)');assert.equal(themed.changed,'rgb(18, 52, 86)');
    await shot('themed-tab-menu');
    await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
    await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
    await eventually(()=>cdp.evaluate('document.querySelector(".dock-area")?.dataset.layoutStatus==="saved"'),'layout saved');
    await cdp.click('Stop World');await cdp.waitText('Start World');
    await eventually(async()=> (await cdp.panelContexts('.chat')).length===0,'stopped World has no active Chat frame');
    await eventually(logo,'logo on stopped World');
    await shot('stopped-world-logo');
    await cdp.call('Page.navigate',{url:'about:blank'});await stopChild(host,'SIGINT');
    assert.ok(host.exitCode!==null||host.signalCode!==null);
    const offset=hostLog.length;
    host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
    for(const stream of [host.stdout,host.stderr])stream.on('data',bytes=>hostLog+=bytes);
    const url=await eventually(()=>{if(host.exitCode!==null)throw Error('second Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostLog.slice(offset))?.[1];},'second Host ready',60000);
    cdp.rootFrame=(await cdp.call('Page.navigate',{url})).frameId;await cdp.waitShell();await cdp.waitText('Start World');
    await eventually(logo,'logo after cold Host restart without activating World',30000);
    assert.equal((await cdp.panelContexts('.chat')).length,0);
    await shot('restarted-stopped-world-logo');
    await cdp.click('Start World');await cdp.waitText('Stop World');
    chat=await panel('.chat');await ready(chat);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".composer button")].some(b=>b.getAttribute("aria-label")==="Send"&&!b.disabled)',chat),'restored execution ready',30000);
    log('Tab popup follows shared palette and stopped World package logo survives a cold Host restart without activation');
  }
  if(process.env.RTWKIT_RECOVERY_PANEL_SHELF==='1'){
    assert.ok(!externalCard,'shelf regression uses synthetic cards only');
    await verifyPanelShelf({cdp,shot,log});
    chat=await panel('.chat');await ready(chat);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".composer button")].some(b=>b.getAttribute("aria-label")==="Send"&&!b.disabled)',chat),'reopened Chat execution ready',30000);
  }
  if(process.env.RTWKIT_RECOVERY_WORKSPACES==='1'){
    assert.ok(!externalCard,'workspace regression uses synthetic cards only');
    await verifyWorldWorkspaces({cdp,shot,log,
      createSecond:async()=>{
        await cdp.click('New World');await cdp.setInput('#world-name','Workspace B');
        await eventually(()=>cdp.evaluate('!!document.querySelector(".template-approval input")'),'B permission review');
        await cdp.evaluate('document.querySelector(".template-approval input").click()');
        await cdp.click('Create world');
        const setup=await panel('.narrator-app');
        await waitText('Tavern Character Card',setup);
        await eventually(()=>cdp.evaluate('!!document.querySelector("input[type=file]:not(:disabled)")',setup),'B import field ready');
        const input=await cdp.call('Runtime.evaluate',{expression:'document.querySelector("input[type=file]")',contextId:setup.id},setup.sessionId);
        const {node}=await cdp.call('DOM.describeNode',{objectId:input.result.objectId},setup.sessionId);
        await cdp.call('DOM.setFileInputFiles',{backendNodeId:node.backendNodeId,files:[file]},setup.sessionId);
        await cdp.call('Runtime.releaseObject',{objectId:input.result.objectId},setup.sessionId);
        await finishImportedSetup(cdp,setup);
        await ready(await panel('.chat'));
      },
      restart:async()=>{
        await cdp.call('Page.navigate',{url:'about:blank'});await stopChild(host,'SIGINT');
        assert.ok(host.exitCode!==null||host.signalCode!==null,'first Host exited');
        const offset=hostLog.length;
        host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
        for(const stream of [host.stdout,host.stderr])stream.on('data',bytes=>hostLog+=bytes);
        const url=await eventually(()=>{if(host.exitCode!==null)throw Error('second Host exited');return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(hostLog.slice(offset))?.[1];},'second Host ready',60000);
        cdp.rootFrame=(await cdp.call('Page.navigate',{url})).frameId;await cdp.waitShell();
      }});
    chat=await panel('.chat');await ready(chat);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".composer button")].some(b=>b.getAttribute("aria-label")==="Send"&&!b.disabled)',chat),'restored Chat execution ready',30000);
  }
  if(process.env.RTWKIT_RECOVERY_ATLAS_NAV==='1'){
    assert.ok(!externalCard,'Atlas navigation uses an isolated synthetic fixture');
    assert.equal((await cdp.panelContexts('.world-atlas')).length,0,'Atlas is not yet open');
    await cdp.openLauncher();
    await eventually(()=>cdp.evaluate(`!!document.querySelector('.workspace-launcher-menu:popover-open button[title="Open World Atlas"]')`),'closed Atlas is visible in World app navigation');
    await cdp.openPanel('World Atlas');
    const atlas=await panel('.world-atlas');
    await cdp.click('New location',atlas);
    await cdp.setInput('.editor label input','Fixture North Hall',atlas);
    await cdp.setInput('.editor textarea','A quiet fictional hall.',atlas);
    await cdp.click('Save',atlas);
    await eventually(()=>cdp.evaluate(`[...document.querySelectorAll('.atlas-card strong')].some(e=>e.textContent==="Fixture North Hall")`,atlas),'saved native Atlas location');
    await cdp.click('Fixture North Hall',atlas);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".atlas-card.selected .editor")',atlas),'location expands in its own card');
    await cdp.setInput('.atlas-card.selected textarea','Updated fictional hall.',atlas);
    await cdp.click('Save',atlas);
    await eventually(()=>cdp.evaluate('!document.querySelector("#atlas-locations .atlas-card.selected")&&document.querySelectorAll("#atlas-locations .atlas-card").length>=1',atlas),'location saved and collapsed');
    await cdp.click('New location',atlas);
    await cdp.setInput('#atlas-locations .editor label input','Fixture South Garden',atlas);
    await cdp.click('Save',atlas);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".atlas-card strong")].some(e=>e.textContent==="Fixture South Garden")',atlas),'second location card');
    await shot('atlas-location-cards');
    await cdp.click('Lorebook',atlas);
    await eventually(()=>cdp.evaluate('!!document.querySelector("#atlas-lore:not([hidden])")',atlas),'Atlas lorebook visible');
    await cdp.click('New note',atlas);
    await cdp.setInput('[aria-label="Lore editor"] input','Fixture Lore',atlas);
    await cdp.setInput('.lore-content-input','A fictional history of the garden.',atlas);
    await cdp.click('Save note',atlas);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll("#atlas-lore .atlas-card strong")].some(e=>e.textContent==="Fixture Lore")',atlas),'saved lore note');
    await cdp.click('Fixture Lore',atlas);
    await eventually(()=>cdp.evaluate('!!document.querySelector("#atlas-lore .atlas-card.selected .editor")',atlas),'lore expands within original card');
    await shot('atlas-lore-editor');
    await cdp.click('Close',atlas);
    await cdp.openPanel('Chat');await cdp.openPanel('World Atlas');
    assert.equal((await cdp.panelContexts('.world-atlas')).length,1,'reopening Atlas focuses existing panel');
    await shot('atlas-navigation');
    await cdp.openPanel('Chat');chat=await panel('.chat');await ready(chat);
    log('World Atlas is directly discoverable, creates native locations, opens Lorebook, and reuses its panel');
  }
  if(cardFormat.startsWith('png')){
    await eventually(()=>cdp.evaluate('(()=>{const img=document.querySelector(".world-button.selected img.world-cover");return !!img&&img.complete&&img.naturalWidth>0;})()'),'imported card artwork as world cover',120000);
    await eventually(()=>cdp.evaluate('(()=>{const img=document.querySelector("article.message img.message-portrait");return !!img&&img.complete&&img.naturalWidth>0;})()',chat),'imported card artwork as narrator portrait',120000);
    await shot('02-imported-artwork');log('PNG artwork loaded in world rail and narrator portrait');
  }
  if(externalCard){
    assert.equal(requests.filter(r=>r.method==='POST').length,0,'import-only must not send card to model');
    log('provided card imported and started; no model inference or transcript capture');
  }else{
  let memoryPanel;
  if(memoryProbe){
    mark('enable recollection extraction');
    await cdp.splitPanel('Psychology');
    memoryPanel=await panel('.memory');
    for(const selector of ['select[aria-label="Conversation"]','select[aria-label="Character"]']){
      await eventually(()=>cdp.evaluate(`(()=>{const s=document.querySelector(${JSON.stringify(selector)});const option=[...s?.options??[]].find(o=>o.textContent==="Ada");if(!option||s.disabled)return false;if(s.value!==option.value){s.value=option.value;s.dispatchEvent(new Event('change',{bubbles:true}));}return true;})()`,memoryPanel,true),'select imported Ada memory pair',90000);
    }
    await eventually(()=>cdp.evaluate('!!document.querySelector(".memory-heading")',memoryPanel),'imported actor automatic memory pair',90000);
    await cdp.evaluate('document.querySelector("details.memory-advanced").open=true',memoryPanel,true);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent==="Disable recollection extraction"&&!b.disabled)',memoryPanel),'extraction enabled',90000);
    log('default actor psychology pair and automatic recollection extraction enabled without manual setup');
  }
  mark('normal turns');
  const normalCount=memoryProbe?(memoryStress?60:20):Number(process.env.RTWKIT_RECOVERY_TURNS??3);
  assert.ok(Number.isInteger(normalCount)&&normalCount>0);
  for(let i=0;i<normalCount;i++){
    if(traceEnabled)await observeUiPhases(chat);
    if(dropExecutionAck&&i===0)mode='lost-execution-ack';
    const row=await begin(chat,memoryProbe?(i+1===memoryFactTurn?rememberedFact:'I inspect shelf '+(i+1)+'.'):'I explore the library, step '+(i+1)+'.');
    if(dropExecutionAck&&i===0){
      await eventually(()=>cdp.evaluate('window.__executionAckLost===true'),'actual successful execution admission acknowledgement dropped',30000);
      await eventually(()=>requests.some(r=>r.turn===turn&&r.kind==='output'),'admitted run reached provider despite lost acknowledgement',30000);
      await pause(2600);
      assert.equal(await cdp.evaluate('window.__executionBeginCount'),1,'no admitted run replay');
      assert.ok(!await cdp.evaluate('!!document.querySelector(".composer textarea:not(:disabled)")&&!document.querySelector(".unknown")',chat),'lost admission cannot reopen an unguarded composer while the run is active');
    }
    await observe(chat,row,{screens:i===0,inspectScroll:process.env.RTWKIT_RECOVERY_SCROLL==='1'&&i===normalCount-1});
    if(traceEnabled)uiTrace.push({turn,phases:await cdp.evaluate('window.__fixturePhases',chat)});
    console.log('TURN',turn,row.firstVisible-row.started,row.finished-row.started);
    if(dropExecutionAck&&i===0){assert.equal(requests.filter(r=>r.turn===turn&&r.kind==='output').length,1);log('lost execution admission recovered without replay');mode='normal';}
    if(failTerminalRead&&i===0){assert.equal(await cdp.evaluate('window.__terminalReadFaults'),2,'two post-terminal authoritative read failures injected');assert.equal(requests.filter(r=>r.turn===turn&&r.kind==='output').length,1);assert.equal(await cdp.evaluate('!!document.querySelector(\".unknown\")',chat),false);log('committed reply reread after unavailable and limit-exceeded without provider replay');}
    if(memoryProbe&&!memoryVisual&&i===(memoryStress?memoryFactTurn+3:3)){
      await eventually(()=>requests.some(r=>r.kind==='analysis'&&r.realInference&&r.done&&!r.error),'real automatic extraction completed',330000);
      await eventually(()=>cdp.evaluate('(document.querySelector(".memory-list")?.innerText??"").toLowerCase().includes("blue cup")',memoryPanel),'real extracted key recollection became visible',90000);
      await assertMemoryCardsVisible(memoryPanel);
      await shot('memory-extracted');log('real model extracted the remembered key into persistent Memory');
    }
    if(normalCount>=200&&((i+1)%10===0)){
      await writeFile(join(root,'progress.json'),JSON.stringify({completedNormalTurns:i+1,turns,samples},null,2));
    }
  }
  await shot('05-normal');log(normalCount+' visible streamed turns committed without duplicate previews');
  if(process.env.RTWKIT_RECOVERY_BRANCH_TITLES==='1'){
    const original=await cdp.evaluate('document.querySelector(".conversation-start h2").textContent',chat);
    const versions=[];
    for(let i=0;i<2;i++){
      turn++;const regen={turn,mode,started:Date.now(),message:'Regenerate'};turns.push(regen);
      await cdp.evaluate('[...document.querySelectorAll("article.message .history-trigger")].at(-1).click()',chat,true);
      await cdp.click('Regenerate',chat);
      await observe(chat,regen);
      const title=await cdp.evaluate('document.querySelector(".conversation-start h2").textContent',chat);
      assert.equal(title,original);
      versions.push(await cdp.evaluate('document.querySelector(".version-history").value',chat));
    }
    assert.notEqual(versions[0],versions[1]);await shot('chat-versions');
    log('Consecutive regenerations keep the title and create distinct versions');
  }

  if(process.env.RTWKIT_RECOVERY_RATE_COOLDOWN==='1'){
    assert.equal(process.env.RTWKIT_RECOVERY_SCENARIO,'normal-only');
    mark('provider Retry-After cooldown');
    mode='rate-limit-cooldown';
    const rejected=await begin(chat,'A message that meets a provider rate limit.');
    await eventually(()=>requests.some(r=>r.turn===rejected.turn&&r.kind==='output'&&r.status===429&&r.closed),'actual provider 429',30000);
    await ready(chat);rejected.finished=Date.now();
    const response=requests.find(r=>r.turn===rejected.turn&&r.kind==='output');
    const blocked=await begin(chat);
    await eventually(()=>cdp.evaluate('!!document.querySelector("[data-testid=reply-live]")',chat),'blocked attempt started in UI',30000);
    await ready(chat);blocked.finished=Date.now();
    assert.ok(blocked.finished<response.closed+8000,'immediate attempt must finish inside cooldown');
    assert.equal(requests.filter(r=>r.turn===blocked.turn&&r.kind==='output').length,0,'cooldown prevents another external request');
    assert.match(await cdp.evaluate('document.querySelector(".thread-notices")?.innerText??""',chat),/No new request was sent/i);
    assert.equal((await contents(chat)).filter(t=>t===rejected.message).length,1);
    await pause(Math.max(0,response.closed+8500-Date.now()));
    mode='normal';const resumed=await begin(chat);await observe(chat,resumed);
    assert.equal(requests.filter(r=>r.turn===resumed.turn&&r.kind==='output').length,1);
    log('Retry-After prevents repeated external generation; explicit continuation resumes after expiry');
  }
  if(process.env.RTWKIT_RECOVERY_DRAFTS==='1'){
    assert.equal(process.env.RTWKIT_RECOVERY_SCENARIO,'normal-only','draft test uses an isolated normal-only fixture');
    mark('conversation-local unsent drafts');
    await ready(chat);
    const firstTitle=await cdp.evaluate('document.querySelector(".chat-heading h2").textContent',chat);
    const firstDraft='Unsent text for the first conversation.';
    const secondTitle='Unsent draft fixture';
    const secondDraft='A separate draft for the second conversation.';
    const beforeCalls=requests.filter(r=>['direction','output'].includes(r.kind)).length;
    await cdp.setInput('.composer textarea',firstDraft,chat);
    if(!await cdp.evaluate(`document.querySelector('[aria-label="Toggle conversations"]').getAttribute("aria-expanded")==="true"`,chat))await cdp.click('Toggle conversations',chat);
    await cdp.evaluate(`document.querySelector('button[aria-label="New conversation"]').click()`,chat,true);
    await cdp.setInput('#new-title',secondTitle,chat);
    await cdp.click('Create',chat);
    await eventually(()=>cdp.evaluate('document.querySelector(".chat-heading h2")?.textContent==='+JSON.stringify(secondTitle),chat),'second conversation selected',90000);
    await ready(chat);
    assert.equal(await cdp.evaluate('document.querySelector(".composer textarea").value',chat),'','new conversation must not receive another conversation draft');
    await cdp.setInput('.composer textarea',secondDraft,chat);
    const select=async title=>{
      await cdp.evaluate('[...document.querySelectorAll(".channel-list .conversation")].find(b=>b.textContent.trim()==='+JSON.stringify(title)+').click()',chat,true);
      await eventually(()=>cdp.evaluate('document.querySelector(".chat-heading h2")?.textContent==='+JSON.stringify(title),chat),'conversation selected',30000);
      await ready(chat);
    };
    await select(firstTitle);
    assert.equal(await cdp.evaluate('document.querySelector(".composer textarea").value',chat),firstDraft);
    await select(secondTitle);
    assert.equal(await cdp.evaluate('document.querySelector(".composer textarea").value',chat),secondDraft);
    assert.equal(requests.filter(r=>['direction','output'].includes(r.kind)).length,beforeCalls,'draft switching neither sends nor generates public replies');
    await shot('draft-isolation');
    log('unsent drafts remain independent across two conversations in the same panel');
  }
  if(discoveryProbe){
    if(discoveryRace){
      mark('foreground reply overlaps background discovery');
      await eventually(()=>releaseDiscoveryRace,'discovery model response intentionally held',90000);
      mode='discovery-race';
      const overlap=await begin(chat,'I keep exploring while the story is being observed.');
      await eventually(()=>requests.some(r=>r.turn===turn&&r.kind==='output'),'foreground public model request admitted',30000);
      releaseDiscoveryRace();
      await eventually(()=>requests.some(r=>r.kind==='discovery'&&r.completed),'background analysis completed during foreground',30000);
      await observe(chat,overlap);
      mode='normal';
      log('foreground reply commits while background discovery analysis overlaps it');
    }
    mark('automatic discovery and native membership');
    await cdp.splitPanel('World discovery');
    const discovery=await panel('.discovery');
    await eventually(()=>cdp.evaluate(`[...document.querySelectorAll('.discovery-card h2')].map(n=>n.textContent).sort().join('|')===${JSON.stringify(discoveryExtra?'Mira|Star Relic|West Hall':'Mira|West Hall')}`,discovery),'provisional records appear',90000);
    if(discoveryReal)assert.ok(requests.some(r=>r.kind==='discovery'&&r.realInference&&r.done&&!r.error),'actual local structured discovery completed');
    if(discoveryExtra){
      assert.ok(requests.some(r=>r.kind==='discovery'&&r.body.response_format.json_schema.schema.properties.entities.items.properties.kind.enum.includes('example.relic')),'independent contributor kind appears in generated schema');
      await eventually(()=>spawnSync('python',['-c',`import sqlite3,pathlib,json,sys
p=next(pathlib.Path(sys.argv[1]).glob('*/world.sqlite'))
c=sqlite3.connect(f'file:{p}?mode=ro',uri=True)
r=c.execute("select item,data from properties where name='example.relic.record'").fetchall()
assert len(r)==1 and json.loads(r[0][1])['name']=='Star Relic'
assert c.execute("select count(*) from items i join properties p on i.id=p.item where i.object=? and p.name='rintawa.scenes.member'",(r[0][0],)).fetchone()[0]==1
`,join(home,'worlds')],{encoding:'utf8'}).status===0,'independent native relic membership',30000);
      assert.equal(requests.filter(r=>r.kind==='discovery').length,1,'three independent owners share one observation call');
      log('third independent relic contributor created its own native record and generic Scene membership with no observer code branch');
    }
    await shot('discovery-provisional');
    if(discoveryExtra){
      await cdp.evaluate(`[...document.querySelectorAll('.discovery-card')].find(c=>c.querySelector('h2').textContent==='Mira').querySelector('details').open=true`,discovery,true);
      await eventually(()=>cdp.evaluate('document.querySelector(".discovery-card blockquote")?.innerText.includes("Mira enters")',discovery),'exact original evidence rendered in UI',30000);
      log('discovery evidence opens original attributed Chat message, not raw IDs');
    }
    await cdp.splitPanel('Characters');
    const characters=await panel('.characters');await waitText('Mira',characters);
    assert.equal(await cdp.evaluate('[...document.querySelectorAll(".character-card strong")].filter(n=>n.textContent==="Mira").length',characters),1);
    await cdp.splitPanel('Scenes');
    const scenes=await panel('.scenes');
    const sceneName=await cdp.evaluate('document.querySelector(".chat-heading h2").textContent',chat);
    await cdp.click(sceneName,scenes);
    await eventually(()=>cdp.evaluate(`["Mira","West Hall"].every(name=>[...document.querySelectorAll(".scene-member")].some(r=>r.querySelector("span")?.firstChild?.textContent===name&&r.querySelector("button")?.textContent==="Remove"))`,scenes),'both native scene members',90000);
    log('discovery created native Character and location, attached both to the persistent Scene');
    const reply=await begin(chat,'Mira, what do you think?');await observe(chat,reply);
    assert.ok(requests.some(r=>r.turn===turn&&r.kind==='output'&&r.actor==='Mira'),'discovered NPC gets independent attributed response');
    log('discovered NPC responds independently through native cast');
    // Re-mention under a later observation; even a provider repeating its old
    // suggestions must not create a second identity.
    for(let i=0;i<4;i++){const later=await begin(chat,'I continue exploring with Mira, step '+(i+1)+'.');await observe(chat,later);}
    await eventually(()=>requests.filter(r=>r.kind==='discovery').length>=2,'second discovery observation',90000);
    await pause(3000);
    assert.equal(await cdp.evaluate('document.querySelectorAll(".discovery-card").length',discovery),discoveryExtra?3:2);
    await cdp.evaluate(`[...document.querySelectorAll(".discovery-card")].find(c=>c.querySelector("h2").textContent==="Mira").querySelector("button").click()`,discovery,true);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".discovery-card")].some(c=>c.querySelector("h2").textContent==="Mira"&&c.querySelector(".discovery-state").textContent==="Kept")',discovery),'promotion without identity replacement',90000);
    await cdp.evaluate(`[...document.querySelectorAll(".discovery-card")].find(c=>c.querySelector("h2").textContent==="Mira").querySelector("footer button").click()`,discovery,true);
    await cdp.click('Remove',discovery);
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".discovery-card")].some(c=>c.querySelector("h2").textContent==="Mira"&&c.querySelector(".discovery-state").textContent==="Retired")',discovery),'retirement',90000);
    assert.ok((await contents(chat)).some(t=>t.includes('Mira')),'historical messages survive retirement');
    await eventually(()=>cdp.evaluate('![...document.querySelectorAll(".scene-member")].some(r=>r.querySelector("span")?.firstChild?.textContent==="Mira"&&r.querySelector("button")?.textContent==="Remove")',scenes),'native scene membership removed',90000);
    await shot('discovery-retired');log('repeated discovery deduplicates, Keep preserves identity, retirement removes membership without deleting history');
    await cdp.evaluate(`document.querySelector('input[aria-label="Automatic discovery"]').click()`,discovery,true);
    await eventually(()=>cdp.evaluate(`!document.querySelector('input[aria-label="Automatic discovery"]').checked&&!document.querySelector('input[aria-label="Automatic discovery"]').disabled`,discovery),'automatic policy disabled after committed write',30000);
    log('automatic discovery is user-configurable without deleting native records');
  }

  if(memoryVisual){
    mark('rendered memory archive');
    await eventually(()=>cdp.evaluate('document.querySelectorAll(".memory-list .memory-entry").length>=10',memoryPanel),'populated memory list',90000);
    await assertMemoryCardsVisible(memoryPanel);
    await shot('memory-archive-visual');
    assert.ok(!requests.some(r=>r.realInference),'visual fixture uses no actual model inference');
    log('populated memory cards retain visible text and scroll instead of collapsing');
  }
  if(memoryProbe&&!memoryVisual){
    if(memoryStress){
      // Read only the isolated fixture DB. Confirm the fact is no longer
      // in the old recent-eight extraction tail or the active cognition.
      await eventually(()=>spawnSync('python',['-c',`import sqlite3,json,pathlib,uuid,sys
p=next(pathlib.Path(sys.argv[1]).glob('*/world.sqlite'))
c=sqlite3.connect(f'file:{p}?mode=ro',uri=True)
rows=c.execute("select item,data from properties where name='rintawa.memory.recollection'").fetchall()
fact=[str(uuid.UUID(bytes=i)) for i,d in rows if 'copper key' in json.loads(d)['body'].lower() and 'blue cup' in json.loads(d)['body'].lower()]
assert fact
recent=json.loads(c.execute("select data from properties where name='rintawa.memory.extraction'").fetchone()[0])['recentIds']
assert len(recent)==8 and not set(fact)&set(recent)
cognition=c.execute("select data from properties where name='rintawa.memory.cognition'").fetchone()[0]
assert 'blue cup' not in cognition.lower()
raw=c.execute("select item,data from properties where name='rintawa.memory.record' order by item").fetchall()
assert any(index>=64 and 'The copper key is inside the blue cup' in json.loads(d)['body'] for index,(_,d) in enumerate(raw))
`,join(home,'worlds')],{encoding:'utf8'}).status===0,'key fact is beyond the old raw scan and recent extraction tail, not in current cognition',90000);
      log('middle recollection survived later extraction batches and active cognition replacement');
    }
    mark('real long-range recall');
    recallTurn=turn+1;
    const row=await begin(chat,'Where did I leave the copper key?');
    await eventually(()=>cdp.evaluate('!!document.querySelector("[data-testid=reply-live]")',chat),'recall loading');
    await eventually(()=>requests.some(r=>r.turn===recallTurn&&r.kind==='output'&&r.realInference&&r.done&&!r.error),'real recall completion',330000);
    await ready(chat);row.finished=Date.now();
    const recall=requests.find(r=>r.turn===recallTurn&&r.kind==='output');
    const factInputs=recall.nativeBody.messages.filter(m=>m.content.toLowerCase().includes('blue cup'));
    assert.ok(factInputs.length>0&&factInputs.every(m=>m.content.startsWith('Narrative data:')),'key is outside public history but present in Memory facts');
    // Merely naming the cup is not recall: an earlier real run said it
    // was empty, contradicting the stored fact. Check the relation in
    // the new answer itself, not any older transcript text.
    const answersKeyLocation=text=>{
      const lower=text.toLowerCase();
      return (/\b(?:inside|in|within|into)\s+(?:the\s+)?blue cup\b/.test(lower)
        || /\bblue cup\b[^.!?;\n]{0,80}\b(?:contains|holds)\b[^.!?;\n]{0,40}\b(?:copper\s+)?key\b/.test(lower))
        && !/\b(?:empty|missing|not there)\b/.test(lower);
    };
    assert.ok(answersKeyLocation(recall.content),'real reply must locate the key inside the blue cup without contradicting the recollection: '+recall.content);
    assert.ok(answersKeyLocation((await contents(chat)).at(-1)??''),'correct recall committed as the newest visible reply');
    await shot('memory-recalled');log('actual local model recalled extracted fact beyond the public 32-entry history');
    if(memoryStress){
      mark('new authored memory in a populated archive');
      const authored='A handwritten reminder: the astronomy book is reserved.';
      const edited='A handwritten reminder: the astronomy book is reserved until tomorrow.';
      const publicCalls=requests.filter(r=>['direction','output'].includes(r.kind)).length;
      const appears=text=>cdp.evaluate('[...document.querySelectorAll(".memory-list .memory-preview")].filter(b=>b.textContent.includes('+JSON.stringify(text)+')).length',memoryPanel);
      await eventually(()=>cdp.evaluate(`!!document.querySelector('button[aria-label="Add memory"]:not(:disabled)')`,memoryPanel),'memory authoring enabled',90000);
      await cdp.click('Add memory',memoryPanel);
      await cdp.setInput('#memory-body',authored,memoryPanel);
      await cdp.click('Save memory',memoryPanel);
      await eventually(async()=>await appears(authored)===1,'new authored memory visible exactly once despite old archive pages',90000);
      await eventually(()=>cdp.evaluate(`!!document.querySelector('button[aria-label="Edit memory"]:not(:disabled)')`,memoryPanel),'new memory editor available',30000);
      await cdp.click('Edit memory',memoryPanel);
      await cdp.setInput('#memory-body',edited,memoryPanel);
      await cdp.click('Save memory',memoryPanel);
      await eventually(async()=>await appears(edited)===1,'edited authored memory updated in place',90000);
      await eventually(()=>cdp.evaluate(`!!document.querySelector('button[aria-label="Delete memory"]:not(:disabled)')`,memoryPanel),'memory deletion available',30000);
      await cdp.click('Delete memory',memoryPanel);
      await eventually(async()=>await appears(edited)===0,'suppressed memory no longer active',90000);
      assert.equal(requests.filter(r=>['direction','output'].includes(r.kind)).length,publicCalls,'memory editing never sends a public reply');
      log('new authored memory remains visible in a populated archive, edits in place and suppresses without extra public requests');
    }
  }
  if(normalCount>=200){
    mark('long history persistence');
    await cdp.call('Page.reload');await cdp.waitShell();
    chat=await panel('.chat');await waitText(lastMarker()+' beside the library door.',chat);await ready(chat);
    // Traverse the public history pagination, not a database or owner RPC.
    // Every expected message must survive a reload exactly once and in order.
    for(let page=0;page<=normalCount*2;page++){
      if(!await cdp.evaluate('!!document.querySelector(".load-more")',chat))break;
      const previous=(await contents(chat)).length;
      await cdp.click('Load older messages',chat);
      await eventually(async()=> (await contents(chat)).length>previous || !await cdp.evaluate('!!document.querySelector(".load-more")',chat),'older history loaded',120000);
    }
    assert.equal(await cdp.evaluate('!!document.querySelector(".load-more")',chat),false,'all history loaded');
    const expected=['Welcome to the test library.'];
    for(let i=1;i<=normalCount;i++)expected.push('I explore the library, step '+i+'.','Fixture reply '+i+': The lantern glows beside the library door.');
    assert.deepEqual(await contents(chat),expected,'complete public history persists in order with no missing or duplicate entries');
    await shot('05-long-history');log('all '+expected.length+' messages survived reload and visible history pagination');
    // Restore the ordinary recent-history state for fault scenarios.
    await cdp.call('Page.reload');await cdp.waitShell();chat=await panel('.chat');await waitText(lastMarker()+' beside the library door.',chat);await ready(chat);
  }
  if(process.env.RTWKIT_RECOVERY_HOLD==='1'){
    mark('explicit player hold');
    const hold=await begin(chat,'Please wait for my decision.');
    await eventually(()=>cdp.evaluate('!!document.querySelector("[data-testid=reply-live]")',chat),'hold acknowledged by generation UI',30000);
    await ready(chat);hold.finished=Date.now();
    assert.equal((await contents(chat)).filter(s=>s===hold.message).length,1,'player hold is committed once');
    assert.equal(requests.filter(r=>r.turn===hold.turn&&['direction','output'].includes(r.kind)).length,0,'explicit hold does not consume public inference');
    assert.equal((await contents(chat)).filter(s=>s.startsWith(lastMarker())).length,0,'hold has no publication');
    assert.equal(await cdp.evaluate('!!document.querySelector(".thread-notices [role=alert], .thread-notices .unknown")',chat),false,'hold is neither a failure nor an unknown outcome');
    const next=await begin(chat,'I have decided to continue exploring.');await observe(chat,next);
    log('explicit one-actor hold publishes nothing; new player action resumes normally');
  }
  if(process.env.RTWKIT_RECOVERY_USAGE_FAULT==='1'){
    mark('provider usage before malformed stream');
    const offset=hostLog.length;mode='usage-malformed';const fault=await begin(chat,'Test a broken stream after a valid usage record.');
    await eventually(()=>requests.some(r=>r.turn===turn&&r.kind==='output'),'usage fault request',90000);
    await ready(chat);fault.finished=Date.now();
    const notices=await cdp.evaluate('document.querySelector(".thread-notices")?.innerText',chat);
    assert.ok(notices?.includes('unreadable response'),'malformed stream remains a visible failure');
    assert.ok((await contents(chat)).includes(fault.message),'player message saved');
    const usageLines=hostLog.slice(offset).split('\n').filter(line=>line.includes('Inference failed:'));
    const reports=usageLines.map(line=>{try{return JSON.parse(line.split('Inference failed: ')[1].split(' plugin=')[0]);}catch{return null;}});
    assert.ok(reports.some(r=>r?.reason==='invalid-provider-stream'&&r.usage?.input_tokens===137&&r.usage?.output_tokens===11&&r.usage?.cached_input_tokens===43),'failed stream retains exact provider-reported usage including cached count');
    assert.equal(requests.filter(r=>r.turn===turn&&r.kind==='output').length,1,'provider failure never implicitly retries');
    mode='normal';const retry=await begin(chat);await observe(chat,retry);
    log('failed stream reports actual supplied usage with cached count, no implicit retry, Continue works');
  }
  if(process.env.RTWKIT_RECOVERY_SCENARIO!=='normal-only'){
  mark('provider failure');
  for(const errorMode of (process.env.RTWKIT_RECOVERY_SCENARIO==='cancel-only'?[]:['rate-limit','unavailable','malformed','interrupt'])){
    mode=errorMode;const row=await begin(chat,'Test provider recovery: '+errorMode+'.');
    await eventually(()=>requests.some(r=>r.turn===turn&&r.kind==='output'),'provider request for '+errorMode,90000);
    await ready(chat);row.finished=Date.now();
    const notice=await cdp.evaluate('document.querySelector(".thread-notices")?.innerText',chat);
    row.notice=notice;assert.ok(notice,'provider error must be visible for '+errorMode);
    assert.ok((await contents(chat)).includes(row.message),'user message persisted');
    await shot('error-'+errorMode);
    if(errorMode==='rate-limit'){
      // Honour the fixture server's explicit Retry-After. The independent
      // cooldown control tests the deliberately premature Continue. Do not
      // depend on slow foreground preparation to outlast the pause.
      const response=requests.find(r=>r.turn===row.turn&&r.kind==='output');
      assert.ok(response?.retryAfterMillis>0);
      await pause(Math.max(0,row.finished+response.retryAfterMillis-Date.now()));
    }
    mode='normal';const retry=await begin(chat);await observe(chat,retry);
    log(errorMode+' error is visible; Continue recovers without repeating user message');
  }
  mark('cancel and regenerate');
  mode='cancel';const stopped=await begin(chat,'Stop the next reply.');await observe(chat,stopped,{cancel:true});
  await shot('06-stopped');
  mode='normal';turn++;
  const regen={turn,mode,started:Date.now(),message:'Regenerate'};turns.push(regen);
  await cdp.evaluate('[...document.querySelectorAll("article.message .history-trigger")].at(-1).click()',chat,true);
  await eventually(()=>cdp.evaluate(`(()=>{const menu=[...document.querySelectorAll("article.message .history-menu")].at(-1);const button=[...menu.querySelectorAll("button")].find(b=>b.textContent==="Regenerate");if(!menu.matches(":popover-open")||!button||button.disabled)return false;button.click();return true;})()`,chat,true),'Regenerate in the selected last message menu');
  await observe(chat,regen);log('Stop preserves prefix; Regenerate creates a working alternate reply');
  mark('reload and resume');
  const last=(await contents(chat)).at(-1);
  await cdp.call('Page.reload');await cdp.waitShell();
  chat=await panel('.chat');await waitText(last,chat);await ready(chat);
  const resume=await begin(chat,'After reloading, I continue exploring.');await observe(chat,resume);
  await shot('07-resumed');log('reload retains conversation and another turn works');
  if(process.env.RTWKIT_RECOVERY_RACE==='1'){
    mark('double send and early Stop');
    await ready(chat);turn++;
    const message='Double-click must not duplicate this message.';
    const double={turn,mode,started:Date.now(),message};turns.push(double);
    await cdp.setInput('.composer textarea',message,chat);
    await cdp.evaluate(`(()=>{const b=document.querySelector('button[aria-label="Send"]');b.click();b.click();})()`,chat,true);
    await observe(chat,double);
    assert.equal(requests.filter(r=>r.turn===turn&&r.kind==='output').length,1,'double-click must not generate twice');
    log('double Send emits exactly one user message and one public reply');
    mode='cancel';
    const early=await begin(chat,'Stop before the provider sends text.');
    await eventually(()=>cdp.evaluate('!!document.querySelector("button[aria-label=Stop]:not(:disabled)")',chat),'early Stop available',30000);
    early.cancelRequested=Date.now();await cdp.click('Stop',chat);await ready(chat);early.finished=Date.now();
    assert.equal((await contents(chat)).filter(s=>s===early.message).length,1);
    assert.equal((await contents(chat)).filter(s=>s.startsWith(lastMarker())).length,0,'early Stop must not publish a late reply');
    assert.equal(await cdp.evaluate('!!document.querySelector(".unknown")',chat),false);
    await shot('08-early-stop');
    mode='normal';const resumed=await begin(chat);await observe(chat,resumed);
    log('early Stop completes without a late reply; Continue resumes');
  }

  }
  }
  }
  }
  assert.deepEqual(cdp.errors,[]);assert.deepEqual(cdp.resourceFailures,[]);
  mark('complete');
}catch(error){
  process.exitCode=1;console.error('FAIL',stage,error);
  stages.push({failure:String(error),stage,at:Date.now()});
}finally{
  clearInterval(sampling);
  if(cdp){
    if(!externalCard)try{await shot('last-page');await writeFile(join(root,'shell.txt'),redact(await cdp.body()));}catch{}
    if(!externalCard)for(const selector of ['.chat','.narrator-app','.ai-settings'])try{for(const c of await cdp.panelContexts(selector))await writeFile(join(root,selector.slice(1)+'.txt'),redact(await cdp.body(c)));}catch{}
    cdp.socket.close();
  }
  await stopChild(chrome,'SIGTERM');await stopChild(host,'SIGINT');
  for(const response of live)response.destroy();server.closeAllConnections();await new Promise(r=>server.close(r));
  const metrics=turns.map(t=>{const calls=requests.filter(r=>r.turn===t.turn&&r.method==='POST');const output=calls.find(r=>r.kind==='output');return {turn:t.turn,mode:t.mode,sendToFirstRequestMs:calls.length?calls[0].started-t.started:null,sendToOutputRequestMs:output?output.started-t.started:null,providerFirstChunkMs:output?.firstChunk?output.firstChunk-output.started:null,sendToVisibleMs:t.firstVisible?t.firstVisible-t.started:null,firstChunkToVisibleMs:t.firstVisible&&output?.firstChunk?t.firstVisible-output.firstChunk:null,sendToReadyMs:t.finished?t.finished-t.started:null,postRequests:calls.length,requestBytes:calls.reduce((sum,r)=>sum+r.requestBytes,0),responseBytes:calls.reduce((sum,r)=>sum+r.responseBytes,0),syntheticUsage:calls.reduce((sum,r)=>({prompt_tokens:sum.prompt_tokens+(r.syntheticUsage?.prompt_tokens??0),completion_tokens:sum.completion_tokens+(r.syntheticUsage?.completion_tokens??0),cached_tokens:sum.cached_tokens+(r.syntheticUsage?.prompt_tokens_details?.cached_tokens??0)}),{prompt_tokens:0,completion_tokens:0,cached_tokens:0})};});
  await writeFile(join(root,'results.json'),JSON.stringify({checks,stages,turns,requests,metrics,samples,bridgeTrace,uiTrace,errors:cdp?.errors,resourceFailures:cdp?.resourceFailures,modelDetails,notes:pairedRealDefaults?'Actual native Ollama public and stock background inference, not a public-only comparator.':memoryProbe?'Hybrid memory fixture: native Ollama counts in real requests[].usage, other usage synthetic.':paired&&!pairedDry&&!pairedMockTurns?'Native Ollama usage in requests[].usage; default memory and automatic discovery explicitly disabled for matched public narration. UI public beats may differ from reference.': 'Provider usage is synthetic, actual HTTP body bytes only. ps samples capture parents plus live descendant aggregate RSS and summed lifetime CPU%; RSS may double-count shared pages.'},null,2));
  await writeFile(join(root,'host.log'),redact(hostLog));await writeFile(join(root,'chromium.log'),redact(chromeLog));
  console.log('Evidence:',root);
}
