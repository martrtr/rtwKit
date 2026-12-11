import { resolveView, type RestoreKey, type View, type ViewState } from '@rintawa/bridge';

type ExactTarget = { kind: 'view' | 'host-tool'; key: RestoreKey; activation: string };
type ProviderTarget = { kind: 'provider'; contract: string; scope: string | null };
export type DialogPresentation = { target: ExactTarget | ProviderTarget; title: string; state?: ViewState };

export function selectedView(views: View[], scope: string | null, contract: string): View | null {
  const candidates = views.filter(view => view.worldId === scope
    && view.provides.some(provider => provider.id === contract && provider.version === 1 && provider.selected));
  return candidates.length === 1 ? candidates[0] : null;
}

function resolveDialogView(target: ExactTarget, views: View[], selectedWorld: string | null, worldRunning: boolean): View | null {
  const view = resolveView(target.key, views);
  if (!view || view.activation !== target.activation) return null;
  if (target.kind === 'host-tool') return view.worldId === null && view.launchable ? view : null;
  return view.worldId === selectedWorld && (view.worldId === null || worldRunning) ? view : null;
}

export function resolveDialog(
  presentation: DialogPresentation | null,
  views: View[],
  selectedWorld: string | null,
  worldRunning: boolean,
  dockReady: boolean,
) {
  const target = presentation?.target;
  const providerTarget = target?.kind === 'provider' ? target : null;
  const settingsScope = worldRunning && providerTarget?.scope === selectedWorld ? selectedWorld : null;
  const view = !target ? null : target.kind === 'provider'
    ? selectedView(views, settingsScope, target.contract)
    : resolveDialogView(target, views, selectedWorld, worldRunning);
  const canDock = !!view && view.worldId === selectedWorld && (selectedWorld === null || worldRunning && dockReady);
  return { view, canDock, providerTarget, settingsScope };
}

export function exactDialog(view: View, state?: ViewState): DialogPresentation {
  return { target: { kind: 'view', key: view.restoreKey, activation: view.activation }, title: view.title, state };
}
