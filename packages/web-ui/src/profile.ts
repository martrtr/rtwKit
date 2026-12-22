import { BridgeError, parseUniqueJson, type View, type Client } from '@rintawa/bridge';

export type LocalProfile = { name: string; avatar: string | null };
const key = 'rintawa.ui.profile';
const valid = (profile: LocalProfile) => typeof profile?.name === 'string' && !!profile.name.trim() &&
  profile.name.length <= 80 && (profile.avatar === null ||
    (typeof profile.avatar === 'string' && profile.avatar.length <= 400000 && /^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(profile.avatar)));

export function loadProfile(): LocalProfile | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (valid(value)) return { name: value.name, avatar: value.avatar };
  } catch { /* Storage can be disabled. */ }
  return null;
}

export function saveProfile(value: LocalProfile | null) {
  if (!value) {
    localStorage.removeItem(grantKey);
    localStorage.removeItem(key);
    return;
  }
  if (!valid(value)) throw new Error('Invalid profile');
  localStorage.setItem(key, JSON.stringify(value));
}

type Reader = Pick<Client,'request'>;
type Target = {scopeId:string;instanceId:string;componentId:string;artifact:string};
export type ProfileGrant = Target & {label:string};
const grantKey = 'rintawa.ui.profile-access';
const same = (a:Target,b:Target) => a.instanceId===b.instanceId && a.scopeId===b.scopeId &&
 a.componentId===b.componentId && a.artifact===b.artifact;
export function grants():ProfileGrant[] {
  try {
    const list = JSON.parse(localStorage.getItem(grantKey)??'[]');
    return Array.isArray(list)?list.filter(g=>g&&['scopeId','instanceId','componentId','artifact','label'].every(k=>typeof g[k]==='string')):[];
  }catch{return [];}
}
export function setGrant(grant:ProfileGrant,enabled:boolean) {
  const list = grants().filter(g=>!same(g,grant));
  if(enabled)list.push(grant);
  localStorage.setItem(grantKey,JSON.stringify(list));
}
export async function profileRequests(client:Reader,artifact:string,scopeId?:string) {
  const {requests,instances}=await client.request('ui.web-access',{digest:artifact,...(scopeId?{scopeId}:{})}) as {
    requests:{componentId:string;payload:string}[];instances:{instanceId:string;slot:string|null}[]
  };
  const components = requests.filter(r=>{
    try {
      const data=parseUniqueJson(r.payload) as {permissions?:unknown};
      return Array.isArray(data?.permissions) && data.permissions.includes('profile-read');
    }catch{return false;}
  }).map(r=>r.componentId);
  return {components,instances};
}
export async function grantInstalled(client:Reader,scopeId:string,item:{artifact:string;subject:string;slot:string|null;previous:{instanceId:string}|null},choices:{componentId:string;enabled:boolean}[]) {
  if(!choices.length)return;
  const {components,instances}=await profileRequests(client,item.artifact,scopeId);
  const targets=instances.filter(i=>i.slot===item.slot&&(!item.previous||item.previous.instanceId===i.instanceId));
  if(targets.length!==1)throw Error('Cannot resolve installed component');
  for(const {componentId,enabled} of choices) {
    if(!components.includes(componentId))throw Error('Undeclared access');
    setGrant({scopeId,instanceId:targets[0].instanceId,componentId,artifact:item.artifact,label:item.subject},enabled);
  }
}
export async function liveTarget(client:Reader,source:View):Promise<ProfileGrant> {
  const { instanceId, componentId } = source.restoreKey;
  const scopeId = source.worldId === null ? 'host' : 'world:' + source.worldId;
  const {target} = await client.request('runtime-policy.live-component', {scopeId, instanceId, componentId}) as {target:Target & {activation:string}};
  if(target.scopeId!==scopeId||target.componentId!==componentId||target.instanceId!==instanceId||target.activation!==source.activation)
    throw new BridgeError('permission-denied','not-started');
  return {scopeId,instanceId,componentId,artifact:target.artifact,label:source.title};
}
// Never accept a frame-supplied target. The Host only supplies identity, not this grant.
export async function readProfile(client:Reader,source:View,args:Record<string,unknown>) {
  if(Object.keys(args).length) throw new BridgeError('invalid-request','not-started');
  const target = await liveTarget(client,source);
  if(!grants().some(g=>same(g,target)))throw new BridgeError('permission-denied','not-started');
  return loadProfile();
}
