import type {World, Selection} from './scope';
import type {ExecutionRequirement} from './extension-updates';

export type Artifact = { hubId?: string | null; digest: string; content: string | null; name: string; version: string | null; subject: string | null; error?: string | null };
type Page = { items: Artifact[]; next: string | null };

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
