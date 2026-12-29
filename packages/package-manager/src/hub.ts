import {parseContracts,type Contracts} from './dependencies.ts';
import type { Artifact } from './inventory';
import type { Selection } from './scope';

type Media = {digest:string;file:string;bytes:number};
export type HubRelease = {version:string;file:Media};
export type Listing = {
  contracts?:Partial<Contracts>; downloads?:number|null;
  id:string; subject:string|null; platform:string; content:string;
  file:{digest:string;bytes:number}; avatar?:{image:Media;pixelated:boolean}; previews:Media[];
  history?:HubRelease[];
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

export function entries(snapshot:Snapshot,library:Map<string,Artifact>,selections:Selection[]) {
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
    const copies=subject ? selections.filter(s=>s.subject===subject) : [];
    const installed=copies.find(s=>s.slot===null) ?? (copies.length===1?copies[0]:undefined);
    const ambiguous=copies.length>1 && !installed;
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
    return {row,compatible,platformMismatch,cached,installed,active,update,ambiguous,builds,declared,history};
  });
}
export type Entry=ReturnType<typeof entries>[number];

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
