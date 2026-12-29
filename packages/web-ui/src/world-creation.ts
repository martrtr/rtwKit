import { BridgeError } from '@rintawa/bridge';

export type CreatedWorldIdentity = { worldId: string };

/** Reconcile only the caller-assigned identity; names are never evidence. */
export async function findCreatedWorld<T extends CreatedWorldIdentity>(worldId: string, read: () => Promise<T[]>): Promise<T | null> {
  const matches = (await read()).filter(world => world.worldId === worldId);
  if (matches.length > 1) throw new Error('Duplicate World identity in catalog.');
  return matches[0] ?? null;
}

/** One mutation at most. An uncertain response becomes a read obligation. */
export async function createWorldOnce<T extends CreatedWorldIdentity>(worldId: string, invoke: () => Promise<T>, read: () => Promise<T[]>): Promise<T | null> {
  try {
    const world = await invoke();
    if (world.worldId === worldId) return world;
  } catch (error) {
    if (error instanceof BridgeError && error.outcome === 'not-started') throw error;
  }
  try { return await findCreatedWorld(worldId, read); }
  catch { return null; } // Unknown outcome remains explicitly pending in the shell.
}

export type Template={digest:string;name:string;description:string;invalidReason:string|null};
type Choice=Template & {download?:()=>void};
export type TemplateDownload={source:string;digest:string;reading:boolean};

export function claimTemplateOutcome(request:TemplateDownload|null,source:string,digest:unknown,event:unknown){
  if(!request||request.reading||source!==request.source||digest!==request.digest||
    (event!=='installed'&&event!=='failed'))return false;
  request.reading=true;
  return true;
}

export function templateCatalogReader(read:(signal:AbortSignal)=>Promise<Template[]>){
  let controller:AbortController|undefined;
  const cancel=()=>controller?.abort();
  return {cancel,async refresh(apply:(catalog:Template[])=>void,fail:(error:unknown)=>void){
    cancel();
    const active=new AbortController();
    controller=active;
    try{
      const catalog=await read(active.signal);
      if(!active.signal.aborted)apply(catalog);
    }catch(error){
      if(!active.signal.aborted)fail(error);
    }
  }};
}

/** Prefer the local copy of a digest. Never hide a working build by title. */
export function templateChoices(templates:Template[],offers:Choice[],blockedDigest?:string){
  const options=new Map<string,Choice>();
  const local=new Set(templates.map(row=>row.digest));
  for(const row of templates)if(!row.invalidReason)options.set(row.digest,row);
  for(const offer of offers){
    if(!local.has(offer.digest)&&!options.has(offer.digest))options.set(offer.digest,offer);
  }
  const names=new Set<string>(),duplicates=new Set<string>();
  for(const row of options.values()){
    if(names.has(row.name))duplicates.add(row.name);
    names.add(row.name);
  }
  const blocked=templates.find(row=>row.digest===blockedDigest&&row.invalidReason);
  for(const row of templates)if(row.invalidReason&&(row===blocked||(row.name!==blocked?.name&&!names.has(row.name)))){
    if(names.has(row.name))duplicates.add(row.name);
    names.add(row.name);options.set(row.digest,row);
  }
  return {options:[...options.values()],duplicates};
}
