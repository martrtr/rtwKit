import type { Selection } from './scope';
import type { Artifact } from './inventory';

type Build = { digest:string; version:string; bytes:number };
export type Kit = { commit:string; packages:Record<string,Build> };

export function hasInstallation(previous:Selection[] | undefined, installed:Selection[]) {
  if (!previous) return false;
  const before = new Map(previous.map(item=>[item.instanceId,item.digest]));
  return installed.some(item=>before.get(item.instanceId)!==item.digest);
}

export function extensionChanges(kit:Kit | null, installed:Selection[], library:Map<string,Artifact>) {
  const rows = installed.flatMap(selection => {
    if (selection.local || !kit || !Object.hasOwn(kit.packages,selection.subject)) return [];
    const build = kit.packages[selection.subject];
    if (build.digest === selection.digest) return [];
    const item = library.get(build.digest);
    const cached = item && !item.error && item.content === 'rintawa.extension@1'
      && item.subject === selection.subject && item.version === build.version ? item : null;
    return [{ selection, build, cached }];
  });
  const missing = new Map(rows.filter(row => !row.cached).map(row => [row.build.digest,row.build.bytes]));
  return { rows, digests:[...missing.keys()], bytes:[...missing.values()].reduce((a,b) => a+b,0) };
}
