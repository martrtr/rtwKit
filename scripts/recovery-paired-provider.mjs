import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
export const model='qwen3.5:4b-q4_K_M',digest='d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04';
export const options={num_ctx:8192,num_predict:2048,temperature:0,seed:42};
export function loadPairedFixture(){
 const script=fileURLToPath(new URL('./recovery-sow-benchmark.py',import.meta.url));
 const r=spawnSync('python',['-c','import json,runpy,sys; f=runpy.run_path(sys.argv[1]); print(json.dumps({k:f[k] for k in ("PLAYER","OPENING","SETTING","CARDS","SCENES")}))',script],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
export function nativeBody(body){
 assert.equal(body.model,model);assert.equal(body.temperature,0);
 const ceiling=body.max_completion_tokens;
 assert.ok(Number.isSafeInteger(ceiling)&&ceiling>0&&ceiling<=2048,'provider ceiling must be bounded by match');
 const result={model,messages:body.messages,stream:true,think:false,options:{...options,num_predict:ceiling}};
 if(body.response_format?.type==='json_schema')result.format=body.response_format.json_schema.schema;
 if(body.stop)result.options.stop=body.stop;
 return result;
}
export function nativePacket(row){
 if(row.error)throw Error(row.error);
 const text=row.message?.content??'';
 assert.equal(typeof text,'string');
 const events=[];
 if(text)events.push({model,choices:[{index:0,delta:{content:text},finish_reason:null}]});
 if(row.done){
  assert.equal(typeof row.done_reason,'string','missing finish reason');
  events.push({model,choices:[{index:0,delta:{},finish_reason:row.done_reason}]});
  if(Number.isSafeInteger(row.prompt_eval_count)&&Number.isSafeInteger(row.eval_count)){
   events.push({choices:[],usage:{prompt_tokens:row.prompt_eval_count,completion_tokens:row.eval_count,total_tokens:row.prompt_eval_count+row.eval_count}});
  }
 }
 return events;
}
export function validateFixture(){
 const fixture=loadPairedFixture();
 assert.equal(fixture.SCENES.group[0].length,2);assert.equal(fixture.SCENES.group[1].length,2);
 const schema={type:'object'};
 const request=nativeBody({model,temperature:0,max_completion_tokens:2048,messages:[],response_format:{type:'json_schema',json_schema:{schema}}});
 assert.deepEqual(request.options,options);assert.equal(request.think,false);assert.deepEqual(request.format,schema);
 const events=nativePacket({model,message:{content:'тест'},done:true,done_reason:'stop',prompt_eval_count:15,eval_count:2});
 assert.equal(events[0].choices[0].delta.content,'тест');assert.equal(events[1].choices[0].finish_reason,'stop');assert.deepEqual(events[2].usage,{prompt_tokens:15,completion_tokens:2,total_tokens:17});
 assert.equal(nativePacket({done:true,done_reason:'stop'}).length,1,'missing counts remain unknown');
 assert.throws(()=>nativePacket({error:'fixture'}));
 console.log('PASS paired fixture and native-to-SSE conversion (synthetic only)',JSON.stringify(fixture.SCENES.group));

}

export async function pairedStream(body,response,record){
 const outgoing=nativeBody(body),start=performance.now();
 const stream=record;Object.assign(stream,{nativeBody:outgoing,firstContentDeltaMillis:null,content:'',usage:null,done:false});
 const controller=new AbortController();response.on('close',()=>{if(!response.writableEnded)controller.abort();});
 const write=text=>{stream.responseBytes+=Buffer.byteLength(text);response.write(text);};
 const emit=value=>write('data: '+JSON.stringify(value)+'\n\n');
 const handle=line=>{
  if(!line.trim())return;
  const row=JSON.parse(line),events=nativePacket(row);
  if(row.message?.content&&stream.firstContentDeltaMillis===null){stream.firstContentDeltaMillis=performance.now()-start;stream.firstChunk=Date.now();}
  stream.content+=row.message?.content??'';
  for(const event of events)emit(event);
  if(row.done){
   stream.done=true;stream.usage=Object.fromEntries(['prompt_eval_count','eval_count','total_duration','load_duration','prompt_eval_duration','eval_duration','done_reason'].map(key=>[key,row[key]]));
  }
 };
 try{
  const upstream=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(outgoing),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(900000)])});
  stream.status=upstream.status;assert.equal(upstream.status,200,'Ollama status');
  response.writeHead(200,{'content-type':'text/event-stream'});
  let pending='';const decoder=new TextDecoder();
  for await(const chunk of upstream.body){
   pending+=decoder.decode(chunk,{stream:true});
   const lines=pending.split('\n');pending=lines.pop();
   for(const line of lines)handle(line);
  }
  pending+=decoder.decode();handle(pending);
  assert.equal(stream.done,true,'incomplete native stream');
  write('data: [DONE]\n\n');response.end();
 }catch(error){stream.error=String(error);response.destroy();throw error;}
 finally{
  stream.totalMillis=performance.now()-start;
  console.log('REAL_STREAM',JSON.stringify({...stream,body:undefined}));

 }
}

export async function verifyModel(){
 const tags=await fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(10000)});
 assert.equal(tags.status,200);const details=(await tags.json()).models.find(m=>m.name===model);
 assert.equal(details?.digest,digest,'local model digest must equal reference run');return details;
}
