import type { Selection, World } from './scope';
import type { Artifact } from './inventory';

type Build = { digest:string; version:string; bytes:number; recommended:boolean };
export type Kit = { commit:string; packages:Record<string,Build> };

export function hasInstallation(previous:Selection[] | undefined, installed:Selection[]) {
  if (!previous) return false;
  const before = new Map(previous.map(item=>[item.instanceId,item.digest]));
  return installed.some(item=>before.get(item.instanceId)!==item.digest);
}

function cachedBuild(library:Map<string,Artifact>,subject:string,build:Build){
  const item=library.get(build.digest);
  return item && !item.error && item.content==='rintawa.extension@1' &&
    item.digest===build.digest && item.subject===subject && item.version===build.version ? item : null;
}

export function recommendedExtensions(kit:Kit|null,scope:string,installed:Selection[],library:Map<string,Artifact>){
  if(!kit || scope!=='host')return [];
  const present=new Set(installed.map(selection=>selection.subject));
  return Object.entries(kit.packages).flatMap(([subject,build])=>
    build.recommended && !present.has(subject) ? [{subject,build,cached:cachedBuild(library,subject,build)}] : []);
}

export function extensionChanges(kit:Kit | null, installed:Selection[], library:Map<string,Artifact>) {
  const rows = installed.flatMap(selection => {
    if (selection.local || !kit || !Object.hasOwn(kit.packages,selection.subject)) return [];
    const build = kit.packages[selection.subject];
    if (build.digest === selection.digest) return [];
    return [{ selection, build, cached:cachedBuild(library,selection.subject,build) }];
  });
  const missing = new Map(rows.filter(row => !row.cached).map(row => [row.build.digest,row.build.bytes]));
  return { rows, digests:[...missing.keys()], bytes:[...missing.values()].reduce((a,b) => a+b,0) };
}

type Permissions = {components:{requested:string[]}[]};
export function readsSharedSettings(info:Permissions) {
  return info.components.some(c=>c.requested.includes('published-preference-read') || c.requested.includes('shared-credential-read'));
}

export type ExecutionRequirement = {artifact:string;target:string;componentId:string};
export type WorldImpact = Pick<World,'worldId'|'title'|'active'|'pendingActive'> & {
  copies:Pick<Selection,'instanceId'|'slot'>[] | null;
  requirements:ExecutionRequirement[] | null;
};

// A saved execution target pins its Host build independently of any local
// copies. Shared settings depend on a matching World copy.
export async function affectedWorlds(owner:Selection, general:Selection[], worlds:World[],
  inspect:(digest:string)=>Promise<Permissions>, read:(scopeId:string)=>Promise<Selection[]>,
  readRequirements:(scopeId:string)=>Promise<ExecutionRequirement[]>):Promise<WorldImpact[]> {
  if(owner.scopeId!=='host' || !owner.enabled || !worlds.length ||
    general.some(s=>s.enabled && s.digest===owner.digest && s.instanceId!==owner.instanceId))return [];
  // If manifest inspection fails, conservatively check for matching copies.
  const info=await inspect(owner.digest).catch(()=>null);
  const shared=!info || readsSharedSettings(info) || info.components.some(c=>c.requested.includes('published-preference-write'));
  const affected:WorldImpact[]=[];
  for(const {worldId,title,active,pendingActive} of worlds){
    const scopeId='world:'+worldId;
    // Report an incomplete check without making manual recovery unavailable.
    const saved=await readRequirements(scopeId).catch(()=>null);
    const requirements=saved?.filter(r=>r.artifact===owner.digest)??null;
    const installed=shared?await read(scopeId).catch(()=>null):[];
    const copies=installed?.filter(s=>s.scopeId===scopeId && s.enabled && s.subject===owner.subject && s.digest===owner.digest)
      .map(({instanceId,slot})=>({instanceId,slot}))??null;
    if(!copies || copies.length || !requirements || requirements.length)
      affected.push({worldId,title,active,pendingActive,copies,requirements});
  }
  return affected;
}

// Only one enabled General provider can own shared settings. Keep each World
// instance (including disabled slots) and never replace a Studio build here.
export function sharedReplacements(general:Selection[], world:Selection[], targets:Artifact[], local:Record<string,string>) {
  return world.flatMap(replacing=>{
    if(replacing.local || local[replacing.digest]===replacing.subject)return [];
    const owners=general.filter(s=>s.enabled && s.subject===replacing.subject);
    if(owners.length!==1 || owners[0].local || local[owners[0].digest]===replacing.subject)return [];
    const matches=targets.filter(item=>item.subject===replacing.subject && !item.error);
    if(matches.length!==1 || matches[0].digest===replacing.digest)return [];
    return [{artifact:matches[0],replacing}];
  });
}
