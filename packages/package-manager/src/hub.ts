import {contracts,parseContracts,prepare,resolve,type Contracts} from './dependencies.ts';
import type { Artifact } from './inventory';
import type { Selection } from './scope';

type Media = {digest:string;file:string;bytes:number};
type WorldExtension={subject:string;digest:string};
export type HubRelease = {version:string;file:Media;contracts?:Partial<Contracts>};
export type Listing = {
  contracts?:Partial<Contracts>; downloads?:number|null;
  id:string; subject:string|null; platform:string; content:string;
  file:{digest:string;bytes:number}; avatar?:{image:Media;pixelated:boolean}; previews:Media[];
  history?:HubRelease[];
  worldExtensions?:WorldExtension[];
  card:{ name:string; version:string; summary:string; license:string; tags:string[]; changes:string[] };
};
export type Snapshot = { rows:Listing[]; platform:string };
export type Page = Snapshot & { next:string|null };
export type ContractDirection = 'provides'|'requires';

export function matchesPlatform(row:Listing,platform:string) {
  return row.platform==='any'||row.platform===platform;
}

export async function readCatalog(read:(after:string|null)=>Promise<Page>):Promise<Snapshot> {
  const rows:Listing[]=[];
  let after:string|null=null;
  for (;;) {
    const page=await read(after);
    rows.push(...page.rows);
    if (!page.next) return {rows,platform:page.platform};
    if (!page.rows.length || (after && after>=page.next) || rows.length>10_000) throw Error('invalid');
    after=page.next;
  }
}

function previousReleases(row:Listing):HubRelease[] {
  if(!Array.isArray(row.history)||row.history.length>5)return [];
  const seen=new Set([row.file.digest]);
  for(const entry of row.history){
    const file=entry?.file;
    if(typeof entry?.version!=='string'||!entry.version.trim()||entry.version.length>128||!file||
      typeof file.digest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(file.digest)||seen.has(file.digest)||
      file.file!==file.digest.slice(7)+'.rtw'||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>256*1024*1024)
      return [];
    seen.add(file.digest);
  }
  return row.history;
}

export function hubTarget(subject:string|null,selections:Selection[]) {
  const copies=subject ? selections.filter(s=>s.subject===subject) : [];
  const installed=copies.find(s=>s.slot===null) ?? (copies.length===1?copies[0]:undefined);
  return {installed,ambiguous:copies.length>1 && !installed};
}

export function entries(snapshot:Snapshot,library:Map<string,Artifact>,selections:Selection[]) {
  // A package ID can be shared by several listings. Never pick one by order.
  const listings=new Map<string,Listing|null>(),byDigest=new Map<string,Listing|null>();
  for(const row of snapshot.rows)if(row.subject&&row.content==='rintawa.extension@1'){
    listings.set(row.subject,listings.has(row.subject)?null:row);
    byDigest.set(row.file.digest,byDigest.has(row.file.digest)?null:row);
  }
  const byListing=new Map<string,Artifact[]>();
  const bySubject=new Map<string,Artifact[]>();
  for (const item of library.values()) {
    if(item.error)continue;
    const extension=item.content==='rintawa.extension@1';
    const key=extension?item.subject:item.hubId;
    if(!key)continue;
    const versions=extension?bySubject:byListing;
    const builds=versions.get(key)??[];
    builds.push(item);
    versions.set(key,builds);
  }
  return snapshot.rows.map(row=>{
    const {subject,content,file,platform}=row;
    const compatible=matchesPlatform(row,snapshot.platform);
    const platformMismatch=compatible?null:{required:platform,current:snapshot.platform};
    const cachedBuild=(digest:string,version:string)=>{
      const local=library.get(digest);
      return local && !local.error && local.content===content && (!subject ||
        (local.subject===subject && local.version===version)) ? local : null;
    };
    const cached=cachedBuild(file.digest,row.card.version);
    const history=compatible?previousReleases(row).map(release=>({...release,cached:cachedBuild(release.file.digest,release.version)})):[];
    const {installed,ambiguous}=hubTarget(subject,selections);
    const active=!!installed && installed.digest===file.digest;
    // Templates and other data have no extension ID. Only link local files
    // from the same listing and content type, never by title or version.
    const builds=content==='rintawa.extension@1'
      ? subject && bySubject.get(subject) || []
      : (byListing.get(row.id)??[]).filter(b=>b.content===content);
    // Only a verified download establishes an update relationship.
    const update=compatible && (subject ? !!installed && !installed.local && !active && !library.get(installed.digest)?.error && library.get(installed.digest)?.hubId===row.id
      : builds.length>0 && !cached);
    const declared=subject && content==='rintawa.extension@1' ? parseContracts(row.contracts) : null;
    const members=worldMembers(row,listings,byDigest);
    return {row,compatible,platformMismatch,cached,installed,active,update,ambiguous,builds,declared,history,members};
  });
}
export type Entry=ReturnType<typeof entries>[number];

// Count current listings, including other platforms. History and possible
// providers do not establish what the current build declares.
export function contractIndex(items:Entry[],direction:ContractDirection){
  const counts=new Map<string,number>();
  for(const {declared} of items){
    for(const id of declared?.[direction]??[])counts.set(id,(counts.get(id)??0)+1);
  }
  const order=new Intl.Collator('en',{numeric:true});
  return [...counts].sort(([a],[b])=>order.compare(a,b));
}

type Members=NonNullable<Entry['members']>;
type Examples={worlds:Map<Entry,Members>;providers:Set<Listing>};

// A template shows a published combination, never which provider ran.
// Resolve declarations only through exact current builds, never by name.
export function contractExamples(items:Entry[],worlds=items){
  const declarations=new Map(items.map(item=>[item.row,item.declared]));
  const examples=new Map<string,Examples>();
  for(const world of worlds){
    if(!world.members?.length)continue;
    const pairs=new Map<string,Record<ContractDirection,Members>>();
    for(const member of world.members){
      if(!member.exact||!member.listing)continue;
      const declaration=declarations.get(member.listing);
      if(!declaration)continue;
      for(const role of ['provides','requires'] as const){
        for(const id of declaration[role]){
          const pair=pairs.get(id)??{provides:[],requires:[]};
          pair[role].push(member);
          pairs.set(id,pair);
        }
      }
    }
    for(const [id,{requires:needs,provides}] of pairs){
      const offers=provides.filter(p=>needs.some(c=>p.subject!==c.subject));
      if(!offers.length)continue;
      const example=examples.get(id)??{worlds:new Map<Entry,Members>(),providers:new Set<Listing>()};
      example.worlds.set(world,[...offers,...needs.filter(c=>offers.some(p=>p.subject!==c.subject))]);
      for(const provider of offers)example.providers.add(provider.listing!);
      examples.set(id,example);
    }
  }
  return examples;
}

// Namespaces describe publishing breadth, not verified people or conformance.
export function standardCandidate({worlds,providers}:Examples){
  if(worlds.size<2||providers.size<2)return false;
  const templates=[...worlds.keys()].map(item=>item.row);
  const publishers=(rows:Listing[])=>new Set(rows.map(row=>row.id.split('/')[0])).size;
  return publishers(templates)>1 && new Set(templates.map(row=>row.file.digest)).size>1 &&
    publishers([...providers])>1 && new Set([...providers].map(row=>row.subject)).size>1;
}

function worldMembers(row:Listing,listings:Map<string,Listing|null>,byDigest:Map<string,Listing|null>){
  const builds=row.worldExtensions;
  if(row.content!=='rintawa.world-template@1'||!Array.isArray(builds)||builds.length>128)return;
  const seen=new Set<string>();
  const members=[];
  for(const build of builds){
    if(typeof build?.subject!=='string'||!build.subject.trim()||build.subject.length>128||
      typeof build.digest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(build.digest)||seen.has(build.digest))return;
    const {subject,digest}=build;
    seen.add(digest);
    const exact=byDigest.get(digest);
    const listing=exact?.subject===subject?exact:listings.get(subject);
    members.push({subject,digest,listing,exact:listing?.file.digest===digest});
  }
  return members;
}

// Compare extension sets, not slots or package titles. Prefer the greatest
// overlap relative to both templates, then the most identical builds.
export function similarTemplates(source:Entry,items:Entry[]){
  const builds=new Map<string,string>();
  for(const {subject,digest} of source.members??[])builds.set(digest,subject);
  const subjects=new Set(builds.values());
  if(!subjects.size)return [];
  const matches=[];
  for(const item of items){
    if(!item.compatible||!item.members?.length||item.row.file.digest===source.row.file.digest)continue;
    const ids=new Set(item.members.map(member=>member.subject));
    const shared=[...ids].filter(id=>subjects.has(id)).length;
    if(!shared)continue;
    const exact=new Set(item.members.filter(m=>builds.get(m.digest)===m.subject).map(m=>m.subject)).size;
    matches.push({row:item.row,shared,exact,score:shared/(subjects.size+ids.size-shared)});
  }
  return matches.sort((a,b)=>b.score-a.score||b.exact-a.exact||a.row.id.localeCompare(b.row.id,'en'));
}

// Use exact identifiers for links. A display name is only a search hint.
export function matchingWorlds(items:Entry[],search:string){
  const result=new Map<Entry,NonNullable<Entry['members']>>();
  const query=search.trim();
  const exact=items.some(item=>item.row.subject===query||item.members?.some(build=>build.subject===query));
  const name=query.toLowerCase();
  for(const item of items){
    const matches=item.members?.filter(build=>!query || (exact ? build.subject===query :
      build.digest===query||build.subject.toLowerCase().includes(name)||build.listing?.card.name.toLowerCase().includes(name)));
    if(matches?.length)result.set(item,matches);
  }
  return result;
}

export type ReleaseCheck={
  digest:string;version:string;
  status:'ready'|'available'|'missing'|'conflict'|'unknown'|'ambiguous';
  contract?:string;providers?:string[];
};

// Preview the enabled dependency graph only. Activation, execution targets and
// permission review still require the selected archive and the ordinary installer.
export async function compareReleases(entry:Entry,installed:Selection[],library:Map<string,Artifact>,
  read:(digest:string)=>Promise<Partial<Contracts>>,providers:Listing[]):Promise<ReleaseCheck[]>{
  const {row}=entry;
  if(!entry.compatible || !row.subject || row.content!=='rintawa.extension@1')return [];
  const target=hubTarget(row.subject,installed);
  const local=new Map<string,Contracts|null>();
  async function metadata(digest:string){
    if(!local.has(digest)){
      const raw=await read(digest);
      // An explicit empty declaration has both arrays. An absent archive
      // or member returns {}, which proves nothing about the build.
      local.set(digest,'provides' in raw || 'requires' in raw?contracts(raw):null);
    }
    return local.get(digest)??null;
  }
  const checks:ReleaseCheck[]=[];
  // Publication order distinguishes rebuilds with identical versions.
  const current={version:row.card.version,file:row.file,cached:entry.cached,contracts:row.contracts};
  for(const release of [current,...entry.history]){
    const {version,file:{digest},cached,contracts:published}=release;
    const result:ReleaseCheck={digest,version,status:'unknown'};
    checks.push(result);
    if(target.ambiguous){result.status='ambiguous';continue;}
    if(library.has(digest)&&!cached)continue;
    try{
      const signed=published===undefined?null:contracts(published);
      const declared=cached?await metadata(digest):signed;
      if(!declared || (signed && JSON.stringify(declared)!==JSON.stringify(signed)))continue;
      const artifact={digest,version,subject:row.subject,name:row.card.name,content:row.content};
      const replacing=target.installed;
      if(replacing?.enabled && replacing.digest!==digest && !await metadata(replacing.digest))continue;
      const plan=await prepare([{artifact,replacing}],installed,library,
        async id=>id===digest?declared:(await metadata(id)??contracts({})),async()=>providers,'preview');
      if(!plan){result.status='ready';continue;}
      const steps=resolve(plan,new Map());
      const last=steps.at(-1);
      if(last?.problem){
        result.contract=last.contract;
        if(last.problem==='missing'||last.problem==='conflict')result.status=last.problem;
      }else{
        result.status='available';
        result.providers=steps.map(step=>step.selected!.artifact.name);
      }
    }catch(error){
      if(!(error instanceof Error && error.message==='invalid-contracts'))throw error;
    }
  }
  return checks;
}

export function alternativeContracts(entry:Entry,items:Entry[]) {
  const remaining=new Set(entry.declared?.provides);
  const alternatives=new Set<string>();
  for(const item of items){
    if(!remaining.size)break;
    if(item.row.subject===entry.row.subject)continue;
    for(const id of item.declared?.provides??[])if(remaining.delete(id))alternatives.add(id);
  }
  return alternatives;
}

export function matches({row,declared}:Entry,search:string,direction:ContractDirection|''='') {
  const query=search.trim();
  if(direction){
    const ids=declared?.[direction];
    return query?ids?.includes(query)===true:!!ids?.length;
  }
  const haystack=[row.id,row.subject??'',row.card.name,row.card.summary,row.card.version,row.content,...row.card.tags]
    .join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).every(word=>haystack.includes(word));
}
