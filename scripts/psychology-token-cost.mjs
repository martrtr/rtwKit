// Run against a real Psychology smoke capture:
// node scripts/psychology-token-cost.mjs /tmp/psychology-roleplay-.../execution.json [request-index]
// Replays a selected actor output, removing the actual private Memory facts and
// any speaker identity anchors no longer referenced by the remaining prompt.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const [capture,index]=process.argv.slice(2);
assert.ok(capture,'Supply the full-stack Psychology smoke execution.json');
const {requests}=JSON.parse(await readFile(capture,'utf8'));
const dataPrefix='Narrative data: ';
const factsPrefix="Selected observer's subjective memory and psychology (not shared knowledge or objective truth):\n";
function dataOf(body){
 const message=body.messages.find(m=>m.role==='user'&&m.content.startsWith(dataPrefix));
 if(!message)return null;
 return {message,data:JSON.parse(message.content.slice(dataPrefix.length))};
}
const isMemory=row=>row.schema==='rintawa.context.facts@1'&&row.value?.text?.startsWith(factsPrefix);
function findFacts(request){
 if(request.kind!=='output'||!request.body)return [];
 return dataOf(request.body)?.data.context.filter(isMemory)??[];
}
const selected=index===undefined?requests.findIndex(request=>findFacts(request).some(row=>{
 const payload=JSON.parse(row.value.text.slice(factsPrefix.length));
 return payload.cognition?.relationships?.length>0;
})):Number(index);
const captured=requests[selected];
assert.equal(findFacts(captured??{}).length,1,'Select an output with exactly one populated Psychology contribution');
const original=captured.body;
const common={...original,model:process.env.RTWKIT_OLLAMA_MODEL??original.model,stream:false};
delete common.stream_options;
const withPsychology=structuredClone(common),withoutPsychology=structuredClone(common);
const {message,data}=dataOf(withoutPsychology);
const [removed]=data.context.filter(isMemory);
data.context=data.context.filter(row=>!isMemory(row));
// The output policy adds canonical subject anchors only if referenced elsewhere.
// Preserve any that remain referenced by other data or direction; strip the
// ones whose sole reference occurred in the removed private contribution.
const removedText=removed.value.text;
const remainingText=JSON.stringify(data.context)+'\n'+withoutPsychology.messages.filter(m=>m!==message).map(m=>{
 try{
  const value=JSON.parse(m.content);
  if(value.currentResponse)delete value.currentResponse.subject;
  return JSON.stringify(value);
 }catch{return m.content;}
}).join('\n');
for(const speaker of data.otherSpeakers??[]){
 if(speaker.subject&&removedText.includes(speaker.subject)&&!remainingText.includes(speaker.subject))delete speaker.subject;
}
message.content=dataPrefix+JSON.stringify(data);
for(const entry of withoutPsychology.messages){
 if(entry.role!=='user'||!entry.content.startsWith('{"currentResponse"'))continue;
 const selection=JSON.parse(entry.content);
 const id=selection.currentResponse?.subject;
 if(id&&removedText.includes(id)&&!remainingText.includes(id)){
  delete selection.currentResponse.subject;entry.content=JSON.stringify(selection);
 }
}
const root=await mkdtemp(join(process.env.RTWKIT_EVIDENCE_ROOT??tmpdir(),'psychology-token-cost-'));
console.log('EVIDENCE',root);
const endpoint='http://127.0.0.1:11434/v1/chat/completions';
const results=[];
for(const [label,body] of [['without',withoutPsychology],['with',withPsychology]]){
 await writeFile(join(root,label+'-request.json'),JSON.stringify(body,null,2));
 const start=Date.now();
 const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(305000)});
 const raw=await response.text();
 await writeFile(join(root,label+'-response.json'),raw);
 assert.equal(response.status,200,raw);
 const result=JSON.parse(raw);
 assert.ok(Number.isInteger(result.usage?.prompt_tokens)&&result.usage.prompt_tokens>0,'provider usage required');
 assert.ok(Number.isInteger(result.usage?.completion_tokens)&&result.usage.completion_tokens>0,'actual generation required');
 assert.ok(result.choices[0].message.content.trim(),'nonempty visible RP generation required');
 results.push({label,usage:result.usage,finishReason:result.choices[0].finish_reason,content:result.choices[0].message.content,elapsedMillis:Date.now()-start});
 console.log(label,JSON.stringify(results.at(-1)));
}
const baseline=results[0].usage.prompt_tokens,added=results[1].usage.prompt_tokens-baseline;
assert.ok(added>0);
const summary={capture,requestIndex:selected,model:common.model,endpoint,
 scope:'Marginal selected actor output prompt, excluding direction and automatic analysis calls.',
 baselinePromptTokens:baseline,withPsychologyPromptTokens:results[1].usage.prompt_tokens,addedPromptTokens:added,percentIncrease:100*added/baseline,results};
await writeFile(join(root,'summary.json'),JSON.stringify(summary,null,2));
console.log('SUMMARY',JSON.stringify(summary));
