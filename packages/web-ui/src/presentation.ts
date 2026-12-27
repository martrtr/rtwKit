import {claimsAuthority, indexOffers, selectOffer, compileFacet} from '@rintawa/ui/offers';
import {readTitleImage, sectionIcons} from '@rintawa/ui/contributions';
import { resolveView, type RestoreKey, type StageAction, type StagePanel, type View, type ViewState } from '@rintawa/bridge';

type ExactTarget = { kind: 'view'; key: RestoreKey; activation: string };
export type DialogPresentation = { target: ExactTarget; title: string; state?: ViewState };

export function selectedView(views: View[], scope: string | null, contract: string): View | null {
  const candidates = views.filter(view => view.worldId === scope
    && view.provides.some(provider => provider.id === contract && provider.version === 1 && provider.selected));
  return candidates.length === 1 ? candidates[0] : null;
}

function resolveDialogView(target: ExactTarget, views: View[], selectedWorld: string | null, worldRunning: boolean): View | null {
  const view = resolveView(target.key, views);
  if (!view || view.activation !== target.activation) return null;
  return view.worldId === selectedWorld && (view.worldId === null || worldRunning) ? view : null;
}

export function resolveDialog(
  presentation: DialogPresentation | null,
  views: View[],
  selectedWorld: string | null,
  worldRunning: boolean,
  ready: boolean,
) {
  const target = presentation?.target;
  const view = target ? resolveDialogView(target,views,selectedWorld,worldRunning) : null;
  const canPresent = !!view && view.worldId === selectedWorld && (selectedWorld === null || worldRunning && ready);
  return { view, canPresent };
}

export function exactDialog(view: View, state?: ViewState): DialogPresentation {
  return { target: { kind: 'view', key: view.restoreKey, activation: view.activation }, title: view.title, state };
}

/** A world owns one foreground surface. A retired activation cannot recover its old intent. */
export function worldPresentation(
  views:View[], worldId:string|null, running:boolean,
  entry:{instanceId:string;componentId:string}|null|undefined,
  destination:{key:RestoreKey;activation:string;state?:ViewState}|null
){
  const local=running&&worldId?views.filter(v=>v.worldId===worldId):[];
  const first=entry&&worldId?resolveView({worldId,...entry},local):null;
  const requested=destination?resolveView(destination.key,local):null;
  const live=requested&&requested.activation===destination?.activation?requested:null;
  const sections=local.filter(v=>v.launchable&&v!==first);
  if(first&&(!live||live===first||first.launchable))sections.unshift(first);
  if(live&&!sections.includes(live))sections.push(live);
  const current=live??(entry===undefined?null:sections[0]??null);
  return {sections,current,state:live?destination?.state:undefined};
}

type Navigation={titleImage?:string;icon:typeof sectionIcons[number];presentation:'stage'|'drawer'|'dialog';order:number};
export function worldNavigation(view?:View|null, index?:ReturnType<typeof indexOffers>):Navigation|null {
  if (!view?.worldId || !view.launchable) return null;
  const bind = index ?? indexOffers([view], view.worldId);
  const {items} = bind<Navigation>('rintawa/ui/navigation/v1', data => {
    const icon = sectionIcons.find(name => name === data.icon);
    const {order, presentation} = data;
    if (claimsAuthority(data) || data.scope !== 'world' || typeof data.title !== 'string' || !data.title.trim()
      || typeof order !== 'number' || !Number.isInteger(order) || Math.abs(order) > 1000 || !icon
      || (presentation !== 'stage' && presentation !== 'drawer' && presentation !== 'dialog')) return null;
    const titleImage = readTitleImage(data.titleImage);
    return {icon, presentation, order, ...(titleImage ? {titleImage} : {})};
  });
  return selectOffer(items)?.value ?? null;
}

export function navigationPlan(worldId: string | null) {
  return compileFacet(worldId, 'rintawa/ui/navigation/v1',
    (bind, view) => [view.id, worldNavigation(view, bind)] as const,
    rows => new Map(rows));
}

type PanelRequest={id:string;view?:View};
export type WorldPanel=PanelRequest & {expanded:boolean;state?:ViewState};

export function changePanels(panels:WorldPanel[],request:PanelRequest,action:StageAction,wide:boolean):WorldPanel[]{
  const found=panels.find(p=>p.id===request.id&&!!p.view===!!request.view);
  if(action==='expand')return !found?panels:panels.map(p=>({...p,expanded:p===found&&!p.expanded}));
  const focused=panels.some(p=>p.expanded);
  if(found&&action==='toggle'){
    if(!wide&&panels.at(-1)!==found)return [{...found,expanded:focused}];
    if(focused&&!found.expanded)return panels.map(p=>({...p,expanded:p===found}));
  }
  if(found)return panels.filter(p=>p!==found);
  if(action==='close')return panels;
  const panel={...request,expanded:focused,state:request.view?{editor:'true'}:undefined};
  if(!wide)return [panel];
  const docked=panels.slice(0,2);
  return [...(focused?docked.map(p=>({...p,expanded:false})):docked),panel];
}

export function stagePlacement(panels:WorldPanel[],width:number){
  const wide=width>=1160;
  const compact=width<960;
  // Match .stage-drawer plus the outer margin and the gap to the chat.
  const inset=Math.min(440,Math.max(320,width*.25))+28;
  const focused=panels.find(p=>p.expanded)??(compact?panels.at(-1):undefined);
  const front=focused??(wide?panels[2]:panels.at(-1));
  const placed=panels.map((panel,i)=>{
    const side:StagePanel['side']=!wide||i===0?'right':i===1?'left':'popup';
    // A modal inside the stage iframe cannot cover sibling frames.
    const hidden=!!front&&front!==panel&&(!!focused||!wide||!front.view);
    return {...panel,side,hidden,expanded:panel===focused};
  });
  return {panels:placed,right:!focused&&panels.length?inset:0,left:!focused&&wide&&panels.length>1?inset:0};
}
