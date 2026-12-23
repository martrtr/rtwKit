import type { AssetRef } from '@rintawa/bridge';

export type Selection = { local?:boolean; subject:string; slot:string|null; name:string; version:string|null; digest:string; enabled:boolean; instanceId:string; scopeId:string; important?:string[] };
export type World = { worldId:string; title:string; cover?:AssetRef|null; active:boolean; pendingActive:boolean|null };
export type BaselineStatus = {message:string;restartToken:string|null};
type Read = <T>(method:string,args?:Record<string,unknown>) => Promise<T>;

/** Scope changes do not enumerate the global archive catalog. */
export async function readScope(read:Read,target:string) {
 const {worlds,baselineStatus,applicationUpdate,channel,ownScope}=await read<{worlds:World[];baselineStatus:BaselineStatus|null;applicationUpdate?:boolean;channel?:string;ownScope?:string}>('describe');
 const resolved=ownScope??(target.startsWith('world:')&&!worlds.some(world=>'world:'+world.worldId===target)?'host':target);
 const installed=await read<Selection[]>('selections',{scopeId:resolved});
 return {target,resolved,worlds,installed,baselineStatus,channel:channel??'dev',applicationUpdate:applicationUpdate===true,worldCopy:!!ownScope};
}
