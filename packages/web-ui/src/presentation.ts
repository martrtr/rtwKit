import { resolveView, type RestoreKey, type View, type ViewState } from '@rintawa/bridge';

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

export const worldRenderer = 'rintawa.ui.world.renderer';

/** Select a surface, never the contents of a compositor or an arbitrary first tab. */
export function worldRoot(views:View[], id:string|null, active:boolean,
  entry:Pick<RestoreKey,'componentId'|'instanceId'>|null|undefined,
  destination:{key:RestoreKey;activation:string;state?:ViewState}|null){
  if(!id||!active||entry===undefined)return null;
  const local=views.filter(view=>view.worldId===id&&view.restoreKey.worldId===id);
  const renderer=selectedView(local,id,worldRenderer);
  if(renderer)return {view:renderer,compose:true};
  if(local.some(v=>v.provides.some(p=>p.id===worldRenderer&&p.version===1)))return null;
  const requested=destination&&resolveView(destination.key,local);
  if(requested&&requested.activation===destination?.activation)return {view:requested,compose:false,state:destination.state};
  const standalone=local.filter(view=>view.launchable);
  const view=entry?resolveView({...entry,worldId:id},local):standalone.length===1?standalone[0]:null;
  return view?{view,compose:false}:null;
}
