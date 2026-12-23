import type {Artifact} from './inventory';
import type {Listing} from './hub';
import type {Selection} from './scope';

export type Contracts={provides:string[];requires:string[]};
export type Choice={artifact:Artifact;replacing?:Selection};
export type Provider={artifact:Artifact;contracts:Contracts;listing?:Listing;cached:boolean};
export type Plan={roots:Choice[];reserved:Set<string>;provided:Set<string>;needs:string[];providers:Provider[]};
type Step={contract:string;options:Provider[];selected?:Provider};

export function contracts(input:Partial<Contracts>):Contracts {
  const {provides=[],requires=[]}=input;
  if(!Array.isArray(provides)||!Array.isArray(requires))throw Error('invalid-contracts');
  const all=[...provides,...requires];
  if(all.length>64||new Set(all).size!==all.length||
    all.some(id=>typeof id!=='string'||!/^[A-Za-z0-9._-]{1,128}@[1-9][0-9]{0,9}$/.test(id)||Number(id.split('@')[1])>4294967295))
    throw Error('invalid-contracts');
  return {provides,requires};
}

export function resolve(plan:Plan,picks:Map<string,string>) {
  const provided=new Set(plan.provided),reserved=new Set(plan.reserved);
  const needs=new Set(plan.needs),steps:Step[]=[];
  // Remove providers with impossible prerequisites before comparing popularity.
  // Repeat for transitives. Mutually dependent providers may be installed together.
  let ranked=plan.providers;
  for(;;){
    const available=new Set([...provided,...ranked.flatMap(p=>p.contracts.provides)]);
    const viable=ranked.filter(p=>p.contracts.requires.every(id=>available.has(id)));
    if(viable.length===ranked.length)break;
    ranked=viable;
  }
  ranked=[...ranked].sort((a,b)=>
    (b.listing?.downloads??-1)-(a.listing?.downloads??-1)||Number(b.cached)-Number(a.cached)||
    (a.listing?.id??a.artifact.digest).localeCompare(b.listing?.id??b.artifact.digest,'en'));
  for(const contract of needs){
    if(provided.has(contract))continue;
    const options=ranked.filter(p=>!reserved.has(p.artifact.subject!) && p.contracts.provides.includes(contract));
    const selected=options.find(p=>p.artifact.digest===picks.get(contract))??options[0];
    steps.push({contract,options,selected});
    if(!selected)continue;
    reserved.add(selected.artifact.subject!);
    selected.contracts.provides.forEach(id=>provided.add(id));
    selected.contracts.requires.forEach(id=>needs.add(id));
    if(steps.length+plan.roots.length>64)break;
  }
  return steps;
}

export async function prepare(roots:Choice[],installed:Selection[],library:Map<string,Artifact>,
  read:(digest:string)=>Promise<Contracts>,catalog:()=>Promise<Listing[]>):Promise<Plan|null>{
  const provided=new Set<string>(),needs:string[]=[];
  const reserved=new Set(installed.map(s=>s.subject));
  for(const {artifact,replacing} of roots){
    reserved.add(artifact.subject!);
    if(replacing?.enabled===false || replacing?.digest===artifact.digest)continue;
    const row=await read(artifact.digest);
    row.provides.forEach(id=>provided.add(id));
    needs.push(...row.requires);
  }
  if(needs.every(id=>provided.has(id)))return null;
  // A malformed unrelated archive cannot veto a valid installation.
  async function candidate(digest:string){
    try{return await read(digest);}
    catch(error){
      if(error instanceof Error && error.message==='invalid-contracts')return null;
      throw error;
    }
  }
  for(const s of installed){
    if(!s.enabled || roots.some(c=>c.replacing?.instanceId===s.instanceId))continue;
    (await candidate(s.digest))?.provides.forEach(id=>provided.add(id));
    if(needs.every(id=>provided.has(id)))return null;
  }
  const providers=new Map<string,Provider>();
  for(const artifact of library.values()){
    if(!artifact.subject || artifact.error || reserved.has(artifact.subject))continue;
    const info=await candidate(artifact.digest);
    if(info?.provides.length)providers.set(artifact.digest,{artifact,contracts:info,cached:true});
  }
  for(const listing of await catalog()){
    const {file:{digest},card:{name,version},content,subject}=listing;
    if(!subject || reserved.has(subject) || !listing.contracts?.provides?.length)continue;
    const local=providers.get(digest);
    if(local){local.listing=listing;continue;}
    if(library.has(digest))continue;
    providers.set(digest,{artifact:{digest,content,subject,name,version},contracts:contracts(listing.contracts),listing,cached:false});
  }
  return {roots,provided,needs,reserved,providers:[...providers.values()]};
}
