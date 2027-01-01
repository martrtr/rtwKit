import type { RootBridge } from '@rintawa/bridge';
export type CreationPermission = {slot:string;componentId:string;artifact:string;httpOrigins:string[];secretRead:string[];label:string};
type TemplateComponent={enabled:boolean;defaultSlot:boolean;slot:string;artifact:string;packageId:string|null;version:string|null};
type SharedBuild={slot:string;name:string;artifact:string|null};
export type TemplateAccess={
 components:TemplateComponent[];
 requestedGrants:{slot:string;componentId:string;permission:string}[];
 sharedBuilds?:SharedBuild[];
};

// Keep the immutable template intact. Every consent lookup must use the same
// exact artifact Core will materialize for the approved slot.
function reviewBuilds(info:TemplateAccess){
 const replacements:Pick<SharedBuild,'slot'|'name'>[]=[];
 const unavailable=new Set<string>();
 const components=info.components.map(component=>{
  if(!component.enabled)return component;
  const build=info.sharedBuilds?.find(b=>b.slot===component.slot);
  if(!build)return component;
  if(!build.artifact)unavailable.add(build.name);
  else if(build.artifact!==component.artifact){
   replacements.push({slot:build.slot,name:build.name});
   return {...component,artifact:build.artifact};
  }
  return component;
 });
 return {components,replacements,unavailable:[...unavailable]};
}

const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export async function creationAccess(bridge:RootBridge,info:TemplateAccess) {
 const review=reviewBuilds(info);
 const providers=new Set<string>();
 const replies=await bridge.client.querySourced('rintawa/world-creation/permissions/v1',new TextEncoder().encode('{"method":"describe"}'));
 const permissions:CreationPermission[]=[];const seen=new Set<string>();
 for(const reply of replies){
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(reply.payload));
  if(!object(value)||Object.keys(value).sort().join(',')!=='componentId,httpOrigins,label,secretRead'||typeof value.componentId!=='string'||!value.componentId||value.componentId.length>128||typeof value.label!=='string'||!value.label.trim()||new TextEncoder().encode(value.label).length>128)throw Error('Invalid creation access request.');
  const lists=[value.httpOrigins,value.secretRead];for(const list of lists)if(!Array.isArray(list)||list.length>64||list.some(v=>typeof v!=='string'||!v||v.length>2048)||new Set(list).size!==list.length)throw Error('Invalid creation access request.');
  const source=await bridge.client.request('runtime-policy.live-component',{scopeId:'host',instanceId:reply.provider.instanceId,componentId:reply.provider.componentId}) as {target:{artifact:string;activation:string};reusable:{httpOrigins:string[]}};
  if(source.target.activation!==reply.provider.activation)throw Error('Creation access provider changed. Reopen creation.');
  providers.add(`${source.target.artifact}/${reply.provider.componentId}`);
  // Do not mint a second, World-local grant for an origin already covered by
  // this exact component's reusable consent. Revocation then takes effect here too.
  const reusableOrigins = value.componentId === reply.provider.componentId ? source.reusable.httpOrigins : [];
  const httpOrigins = (value.httpOrigins as string[]).filter(origin => !reusableOrigins.includes(origin));
  if(!httpOrigins.length&&!(value.secretRead as string[]).length)continue;
  for(const component of review.components.filter(c=>c.enabled&&c.artifact===source.target.artifact)){
   const key=`${component.slot}/${value.componentId}`;if(seen.has(key))throw Error('Ambiguous creation access request.');seen.add(key);
   permissions.push({slot:component.slot,componentId:value.componentId,artifact:component.artifact,httpOrigins,secretRead:value.secretRead as string[],label:value.label});
  }
 }
 if(permissions.reduce((n,p)=>n+p.httpOrigins.length+p.secretRead.length,0)>64)throw Error('Too many creation permissions.');
 // Without composition access the shell can only confirm live contributors.
 if(!info.sharedBuilds){
  for(const component of review.components){
   if(!component.enabled)continue;
   const grants=info.requestedGrants.filter(g=>g.slot===component.slot);
   const missing=grants.some(({componentId,permission})=>{
    if(providers.has(`${component.artifact}/${componentId}`))return false;
    if(permission==='shared-credential-read')return true;
    return permission==='published-preference-read' &&
     !grants.some(g=>g.componentId===componentId && g.permission==='world-session-read');
   });
   if(missing){
    review.unavailable.push(component.slot);
   }
  }
 }
 return {review,permissions};
}
