import type {World, Selection} from './scope';
import type {ExecutionRequirement} from './extension-updates';

export type Artifact = { hubId?: string | null; digest: string; content: string | null; name: string; version: string | null; subject: string | null; error?: string | null };
type Page = { items: Artifact[]; next: string | null };

// Core imports a template's embedded archives into the library. Several targets
// may use the same archive, but each needs exactly one enabled General copy.
export function templateSetup(required:ExecutionRequirement[],host:Selection[],library:Map<string,Artifact>){
  const pending=[];
  const install:Artifact[]=[];
  const subjects=new Set(host.map(item=>item.subject));
  for(const digest of new Set(required.map(r=>r.artifact))){
    const copies=host.filter(item=>item.digest===digest);
    const enabled=copies.filter(item=>item.enabled);
    if(enabled.length===1)continue;
    const local=library.get(digest);
    const artifact=local?.content==='rintawa.extension@1' && local.subject && !local.error?local:null;
    pending.push({digest,artifact,copies:enabled.length?enabled:copies});
    // Never use a template to choose an instance to replace or enable.
    if(artifact?.subject && !subjects.has(artifact.subject)){
      subjects.add(artifact.subject);
      install.push(artifact);
    }
  }
  return {pending,install:install.length===pending.length?install:[]};
}

/** Follow the Host's opaque newest-first cursor, retaining exact builds in order. */
export async function readInventory(read: (after: string | null) => Promise<Page>, signal?: AbortSignal): Promise<Artifact[]> {
  const items = new Map<string, Artifact>(), cursors = new Set<string>();
  let after: string | null = null;
  do {
    signal?.throwIfAborted();
    const page = await read(after);
    signal?.throwIfAborted();
    for (const item of page.items) if (!items.has(item.digest)) items.set(item.digest, item);
    after = page.next;
    if (after) {
      if (cursors.has(after)) throw Error('Invalid inventory cursor');
      cursors.add(after);
    }
  } while (after);
  return [...items.values()];
}

// Count each scope once per build, including disabled selections. A World can
// require a Host build without selecting it in either composition.
export async function readUsage(worlds:World[], general:string,
  read:<T>(method:string,args:{scopeId:string})=>Promise<T>) {
  const used=new Map<string,{selected:string[];required:string[]}>();
  function record(digests:string[],title:string,kind:'selected'|'required'){
    for(const digest of new Set(digests)){
      const entry=used.get(digest)??{selected:[],required:[]};
      entry[kind].push(title);
      used.set(digest,entry);
    }
  }
  const scopes=[['host',general],...worlds.map(w=>['world:'+w.worldId,w.title])];
  const counts=new Map<string,number>();
  for(const [,name] of scopes)counts.set(name,(counts.get(name)??0)+1);
  for(const [scopeId,name] of scopes){
    const title=scopeId==='host' || counts.get(name)===1 ? name : name+' · '+scopeId.slice(-6);
    const selections=await read<Selection[]>('selections',{scopeId});
    record(selections.map(s=>s.digest),title,'selected');
    if(scopeId==='host')continue;
    const requirements=await read<ExecutionRequirement[]>('execution-requirements',{scopeId});
    record(requirements.map(r=>r.artifact),title,'required');
  }
  return used;
}

type TemplateDescriptor={
  name:string;
  components:{artifact:string}[];
  hostRequirements:{artifact:string}[];
  artifacts:{digest:string}[];
};

// Match HostHome::delete_artifact, including disabled slots and embedded builds.
export async function readTemplateUsage(items:Artifact[],read:(digest:string)=>Promise<TemplateDescriptor>,signal?:AbortSignal){
  const templates=[];
  const counts=new Map<string,number>();
  for(const item of items){
    signal?.throwIfAborted();
    if(!item.content && item.error)throw Error(item.error);
    if(item.content!=='rintawa.world-template@1')continue;
    const {name,components,hostRequirements,artifacts}=await read(item.digest);
    signal?.throwIfAborted();
    const builds=new Set([...components,...hostRequirements].map(c=>c.artifact));
    for(const {digest} of artifacts)builds.add(digest);
    templates.push({name,builds,digest:item.digest});
    counts.set(name,(counts.get(name)??0)+1);
  }
  const used=new Map<string,string[]>();
  for(const {name,builds,digest} of templates){
    const title=counts.get(name)===1 ? name : name+' · '+digest.slice(7,15);
    for(const build of builds){
      const names=used.get(build)??[];
      names.push(title);
      used.set(build,names);
    }
  }
  return used;
}

// Same retention groups as cleanup_step. A template or an invalid row is never a candidate.
export function olderBuilds(items: Artifact[], used: Set<string>) {
  const newest = new Set<string>();
  return items.filter(item => {
    if (item.error || item.content !== 'rintawa.extension@1' || !item.subject ||
        !/^sha256:[a-f0-9]{64}$/.test(item.digest)) return false;
    const group = JSON.stringify([item.subject, item.hubId ?? null]);
    if (newest.has(group)) return !used.has(item.digest);
    newest.add(group);
    return false;
  });
}
