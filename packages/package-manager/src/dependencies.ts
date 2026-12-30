import type {Artifact} from './inventory';
import type {Listing} from './hub';
import type {Selection} from './scope';

export type Contracts={provides:string[];requires:string[]};
export type Choice={artifact:Artifact;replacing?:Selection;declared?:Partial<Contracts>};
export type Provider={artifact:Artifact;contracts:Contracts;listing?:Listing;cached:boolean};
type Read=(digest:string)=>Promise<Contracts>;
type Mode='install'|'separate'|'preview';
type Requirements={provided:Set<string>;missing:Map<string,Set<string>>};
export type Plan=Requirements & {roots:Choice[];providers:Provider[];occupied:Map<string,string>;offline:boolean;separate:boolean;preferCached?:boolean;automatic?:Provider[]};
type Step={contract:string;options:Provider[];selected?:Provider;problem?:'missing'|'offline'|'conflict'|'size'|'limit'};

export function parseContracts(input?:Partial<Contracts>):Contracts|null {
  if(!input||typeof input!=='object'||Array.isArray(input))return null;
  const {provides=[],requires=[]}=input;
  if(!Array.isArray(provides)||!Array.isArray(requires))return null;
  const all=[...provides,...requires];
  if(all.length>64||new Set(all).size!==all.length||
    all.some(id=>typeof id!=='string'||!/^[A-Za-z0-9._-]{1,128}@[1-9][0-9]{0,9}$/.test(id)||Number(id.split('@')[1])>4294967295))
    return null;
  return {provides,requires};
}

export function contracts(input:Partial<Contracts>):Contracts {
  const parsed=parseContracts(input);
  if(!parsed)throw Error('invalid-contracts');
  return parsed;
}

export function currentSelection(previous:Selection,installed:Selection[]){
  return installed.find(s=>s.scopeId===previous.scopeId && s.instanceId===previous.instanceId &&
    s.subject===previous.subject && s.slot===previous.slot && s.digest===previous.digest && s.enabled===previous.enabled);
}

export function resolve(plan:Plan,picks:Map<string,string>):Step[] {
  const ranked=[...plan.providers].sort((a,b)=>{
    const cached=Number(b.cached)-Number(a.cached);
    const popular=(b.listing?.downloads??-1)-(a.listing?.downloads??-1);
    return (plan.preferCached?cached||popular:popular||cached)||
      (a.listing?.id??a.artifact.digest).localeCompare(b.listing?.id??b.artifact.digest,'en');
  });
  const offers=new Map<string,Provider[]>();
  for(const provider of ranked)for(const id of provider.contracts.provides){
    const rows=offers.get(id)??[];
    rows.push(provider);
    offers.set(id,rows);
  }

  // Two implicit installs cannot occupy the same subject's default slot.
  // Bound the search even for a hostile catalog.
  const reserved=new Set<string>(),path:Step[]=[];
  let budget=4096;
  function search(needs:Set<string>,provided:Set<string>):Step[] {
    const contract=[...needs].find(id=>!offers.has(id))??needs.values().next().value;
    if(!contract)return path.slice();
    const options=offers.get(contract)??[],pick=picks.get(contract);
    const blocked=(problem:Step['problem'])=>[...path,{contract,options,problem}];
    if(path.length+(plan.separate?0:plan.roots.length)>=64)return blocked('size');
    if(!options.length)return blocked(plan.offline?'offline':plan.occupied.has(contract)?'conflict':'missing');
    let failure:Step[]|undefined;
    for(const selected of options){
      if(pick!==undefined && pick!==selected.artifact.digest)continue;
      if(--budget<0){
        // Keep the attempted choices editable so the user can narrow the search.
        if(!failure)return blocked('limit');
        failure.at(-1)!.problem='limit';
        return failure;
      }
      const subject=selected.artifact.subject!;
      if(reserved.has(subject))continue;
      const available=new Set([...provided,...selected.contracts.provides]);
      const pending=new Set([...needs,...selected.contracts.requires].filter(id=>!available.has(id)));
      reserved.add(subject);
      path.push({contract,options,selected});
      const result=search(pending,available);
      path.pop();
      reserved.delete(subject);
      if(!result.at(-1)?.problem||budget<0)return result;
      failure??=result;
    }
    return failure??blocked(plan.offline?'offline':'conflict');
  }
  return search(new Set(plan.missing.keys()),plan.provided);
}

// An invalid, unrelated archive is never a provider and cannot veto an install.
async function candidate(read:Read,digest:string){
  try{return await read(digest);}
  catch(error){
    if(error instanceof Error && error.message==='invalid-contracts')return null;
    throw error;
  }
}

export async function hasDeclaredProvider(installed:Selection[],read:Read,contract:string){
  for(const selection of installed){
    if(!selection.enabled)continue;
    const info=await candidate(read,selection.digest);
    if(info?.provides.includes(contract))return true;
  }
  return false;
}

// Only compare enabled copies inside one scope. Protect satisfied requirements
// of retained consumers without imposing repairs for unrelated existing gaps.
export async function requirements(changes:(Choice|{replacing:Selection;artifact?:never})[],
  installed:Selection[],read:Read,mode:Mode='install'):Promise<Requirements>{
  const provided=new Set<string>(),added=new Set<string>(),removed=new Set<string>(),replaced=new Set<string>();
  const missing=new Map<string,Set<string>>();
  const preview=mode==='preview';
  const inspect=preview?read:(digest:string)=>candidate(read,digest);
  function require(id:string,name:string){
    const names=missing.get(id)??new Set<string>();
    names.add(name);
    missing.set(id,names);
  }
  for(const {artifact,replacing} of changes){
    // Preview asks whether the build could be enabled in this exact slot.
    // Actual changes preserve the existing enabled state.
    if(!preview && artifact && replacing?.digest===artifact.digest)continue;
    if(!preview && replacing?.enabled===false){
      if(artifact)await read(artifact.digest);
      continue;
    }
    if(replacing?.enabled){
      replaced.add(replacing.instanceId);
      (await inspect(replacing.digest))?.provides.forEach(id=>removed.add(id));
    }
    if(artifact){
      const row=await read(artifact.digest);
      row.provides.forEach(id=>added.add(id));
      row.requires.forEach(id=>require(id,artifact.name));
    }
  }
  if([...removed,...missing.keys()].some(id=>!added.has(id))){
    for(const s of installed){
      if(!s.enabled||replaced.has(s.instanceId))continue;
      const row=await inspect(s.digest);
      row?.provides.forEach(id=>provided.add(id));
      for(const id of row?.requires??[])if(removed.has(id))require(id,s.slot?s.name+' · '+s.slot:s.name);
    }
  }
  for(const id of added){
    missing.delete(id);
    // Separately installed providers must work both before and after the update.
    if(mode!=='separate'||removed.has(id))provided.add(id);
  }
  for(const id of provided)missing.delete(id);
  return {provided,missing};
}

export async function prepare(roots:Choice[],installed:Selection[],library:Map<string,Artifact>,
  read:Read,catalog:()=>Promise<Listing[]|null>,mode:Mode|'local'='install'):Promise<Plan|null>{
  const scope=await requirements(roots,installed,read,mode==='local'?'install':mode);
  if(!scope.missing.size)return null;
  const reserved=new Set([...installed.filter(s=>s.slot===null).map(s=>s.subject),
    ...roots.filter(c=>!c.replacing || c.replacing.slot===null).map(c=>c.artifact.subject)]);
  // A blocked build can explain a conflict, never authorize a replacement.
  const occupied=new Map<string,string>();
  const skipped:Artifact[]=[];
  const providers=new Map<string,Provider>();
  for(const artifact of library.values()){
    if(artifact.content!=='rintawa.extension@1' || !artifact.subject || artifact.error)continue;
    if(reserved.has(artifact.subject)){skipped.push(artifact);continue;}
    const info=await candidate(read,artifact.digest);
    if(info?.provides.length)providers.set(artifact.digest,{artifact,contracts:info,cached:true});
  }
  // A library install only needs the Hub if the local dependency chain is incomplete.
  const plan:Plan={...scope,roots,separate:mode==='separate',preferCached:mode==='local',
    offline:false,providers:[...providers.values()],occupied};
  if(mode==='local'){
    const steps=resolve(plan,new Map());
    if(steps.every(step=>step.selected)){
      if(steps.every(step=>step.options.length===1))plan.automatic=steps.map(step=>step.selected!);
      return plan;
    }
  }
  // A failed or superseded catalog read cannot invalidate a complete local plan.
  const listings=await catalog().catch(()=>null);
  for(const listing of listings??[]){
    const {file:{digest},card:{name,version},content,subject}=listing;
    if(content!=='rintawa.extension@1' || !subject || !listing.contracts)continue;
    const info=parseContracts(listing.contracts);
    if(!info?.provides.length)continue;
    if(reserved.has(subject)){
      for(const id of info.provides)occupied.set(id,subject);
      continue;
    }
    const local=providers.get(digest);
    if(local){local.listing=listing;continue;}
    if(library.has(digest))continue;
    providers.set(digest,{artifact:{digest,content,subject,name,version},contracts:info,listing,cached:false});
  }
  // Read at most one inventory page of excluded builds for diagnostics, and
  // only while some direct or transitive need has no offer or explanation.
  const unexplained=new Set(scope.missing.keys());
  for(const p of providers.values())for(const id of p.contracts.requires)unexplained.add(id);
  for(const p of providers.values())for(const id of p.contracts.provides)unexplained.delete(id);
  for(const id of scope.provided)unexplained.delete(id);
  for(const id of occupied.keys())unexplained.delete(id);
  for(const item of skipped.slice(0,32)){
    if(!unexplained.size)break;
    const info=await read(item.digest).catch(()=>null);
    for(const id of info?.provides??[])if(unexplained.delete(id))occupied.set(id,item.subject!);
  }
  return {...plan,offline:listings===null,providers:[...providers.values()]};
}
