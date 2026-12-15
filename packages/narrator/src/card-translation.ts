import type {AssetRef} from '@rintawa/bridge';

export type Section = 'profile' | 'scenario' | 'instructions' | 'openings' | 'lore';
export type Field = { section:Section; label:string; asset:AssetRef; replace:(asset:AssetRef)=>void };
type Card = {
  narrator: Record<'description'|'personality'|'instructions'|'postHistoryInstructions'|'dialogueExamples',AssetRef|null>;
  scenario: AssetRef|null;
  openings: {id:string; text:AssetRef|null}[];
  lore: {name:string; content:AssetRef|null}[];
};

// Bind replacements to the cloned story only. Names, trigger keys and original file stay untouched.
export function cardFields(card:Card): Field[] {
  const fields:Field[]=[];
  function add(section:Section,label:string,asset:AssetRef|null,replace:Field['replace']) {
    if (asset) fields.push({section,label,asset,replace});
  }
  const n=card.narrator;
  add('profile','Description',n.description,a=>n.description=a);
  add('profile','Personality',n.personality,a=>n.personality=a);
  add('scenario','Story premise',card.scenario,a=>card.scenario=a);
  add('instructions','Narrator instructions',n.instructions,a=>n.instructions=a);
  add('instructions','Instructions after the conversation',n.postHistoryInstructions,a=>n.postHistoryInstructions=a);
  add('instructions','Example dialogue',n.dialogueExamples,a=>n.dialogueExamples=a);
  for (const o of card.openings) {
    if (o.id!=='custom') add('openings',o.id,o.text,a=>o.text=a);
  }
  for (const row of card.lore) add('lore',row.name,row.content,a=>row.content=a);
  return fields;
}

export type Passage = {original:string; translated:string};
type Batch = (texts:string[],signal:AbortSignal)=>Promise<string[]>;
const protectedText=/\{\{|\}\}|<\/?[a-zA-Z][^>\n]*>|https?:\/\/[^\s<>]+|⟦\d+⟧|\r\n?|\n/gu;
const prose=(text:string)=>/\p{L}/u.test(text);

// Preserve line structure for the translator. Restore original indentation and line endings locally.
function protect(original:string) {
  const saved:string[]=[], breaks:string[]=[];
  let depth=0, start=0, end=0, masked='';
  for(const match of original.matchAll(protectedText)){
    const value=match[0];
    if(depth){
      if(value==='{{')depth++;
      if(value!=='}}'||--depth)continue;
    }else{
      start=match.index;
      masked+=original.slice(end,start);
      if(value==='{{'){depth=1;continue;}
    }
    end=match.index+value.length;
    if(value==='\n'||value.startsWith('\r')){
      while(original[end]===' '||original[end]==='\t')end++;
      breaks.push(original.slice(start,end));
      masked+='\n';
    }else masked+='⟦'+(saved.push(original.slice(start,end))-1)+'⟧';
  }
  if(depth)masked+='⟦'+(saved.push(original.slice(start))-1)+'⟧';
  else masked+=original.slice(end);
  return {masked,restore:(text:string)=>{
    let line=0;
    return text.replace(/⟦(\d+)⟧|\n/gu,(_,id)=>id===undefined?breaks[line++]:saved[Number(id)]);
  }};
}

// Prefer full paragraphs or sentences. Never cut a placeholder or a surrogate pair.
function* chunks(text:string) {
  while(text.length>1200) {
    const head=text.slice(0,1200);
    const sentence=Array.from(head.matchAll(/[.!?。！？](?=\s|$)/gu)).at(-1);
    const endOfSentence=sentence?sentence.index+1:0;
    const cut=[head.lastIndexOf('\n')+1,endOfSentence,head.lastIndexOf(' ')].find(i=>i>600);
    let end=cut??1200;
    const at=head.lastIndexOf('⟦');
    if(at>0&&at<end&&/^⟦\d*$/u.test(head.slice(at)))end=at;
    if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
    yield text.slice(0,end);
    text=text.slice(end);
  }
  yield text;
}

function checked(key:string,result:string) {
  const value=result.trim().replace(/\r\n?/g,'\n').replace(/\n[ \t]+/g,'\n')
    .replace(/⟦[ \t]*(\d+)[ \t]*⟧/gu,'⟦$1⟧');
  const structure=(text:string)=>Array.from(text.matchAll(protectedText),m=>m[0]).join('\0');
  return prose(value)&&structure(value)===structure(key)?value:null;
}

export function checkpoint(){
  return {results:new Map<string,string>(), split:new Set<string>()};
}

export async function translatePassages(originals:string[],translate:Batch,signal:AbortSignal,
  progress:(completed:number,total:number)=>void, engine:'service'|'ai'='ai',
  cache=checkpoint()):Promise<Passage[]> {
  const plans=originals.map(original=>{
    const {masked,restore}=protect(original);
    return {original,restore,parts:Array.from(chunks(masked))};
  });
  const keys=new Set(plans.flatMap(p=>p.parts.map(part=>part.trim()).filter(prose)));
  const {results,split}=cache;
  const pending=[...keys].filter(key=>!results.has(key));
  let completed=keys.size-pending.length;
  progress(completed,keys.size);
  const render=(part:string)=>{
    const key=part.trim();
    return part.replace(key,()=>results.get(key)??key);
  };
  function record(key:string,value:string){
    results.set(key,value);
    if(keys.has(key))progress(++completed,keys.size);
  }

  // Keep good siblings, even if a later repair is interrupted. Split first by line,
  // then around protected spans. No unverified replacement reaches the preview.
  async function repair(key:string){
    const parts=key.includes('\n')?key.split(/(\n+)/u):key.split(/(⟦\d+⟧)/gu);
    if(parts.length===1)throw Error('invalid-translation');
    split.add(key);
    await run([...new Set(parts.map(p=>p.trim()).filter(prose))]);
    record(key,parts.map(render).join(''));
  }
  async function request(batch:string[]){
    signal.throwIfAborted();
    let reply:string[];
    try{
      reply=await translate(batch,signal);
      signal.throwIfAborted();
      if(!Array.isArray(reply)||reply.length!==batch.length)throw Error('invalid-translation');
    }catch(e){
      signal.throwIfAborted();
      if(!(e instanceof Error)||e.message!=='invalid-translation')throw e;
      if(batch.length===1)return repair(batch[0]);
      const middle=Math.floor(batch.length/2);
      await request(batch.slice(0,middle));
      await request(batch.slice(middle));
      return;
    }
    const failed:string[]=[];
    batch.forEach((key,i)=>{
      const value=typeof reply[i]==='string'&&checked(key,reply[i]);
      if(value)record(key,value);
      else failed.push(key);
    });
    for(const key of failed){
      if(!results.has(key))await repair(key);
    }
  }
  async function run(items:string[]){
    let batch:string[],length=0;
    for(let i=0;i<items.length;){
      signal.throwIfAborted();
      if(results.has(items[i])){i++;continue;}
      if(split.has(items[i])){await repair(items[i++]);continue;}
      batch=[];length=0;
      // Keep each service request independently resumable, including single-text web services.
      do{
        const key=items[i++];
        if(results.has(key))continue;
        batch.push(key);length+=key.length;
      }while(engine==='ai'&&i<items.length&&batch.length<12&&!split.has(items[i])&&length+items[i].length<=1200);
      await request(batch);
    }
  }
  await run(pending);
  signal.throwIfAborted();
  return plans.map(({original,restore,parts})=>({original,translated:restore(parts.map(render).join(''))}));
}
