import { useId } from 'react';
import { usePopupMenu } from './usePopupMenu';
import type { WorkspaceView } from '@rintawa/bridge';
import { Icon } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import { PanelLabel } from './PanelLabel';

export type PanelCandidate = WorkspaceView & {activation?:string};
export type LauncherItem = PanelCandidate & {alreadyOpen:boolean};

export function PanelLauncher({views, ready, onOpen, onDragStart, onDragEnd, onShown}: {
  views: LauncherItem[];
  ready: boolean;
  onOpen: (view: PanelCandidate) => void;
  onDragStart: (event: React.DragEvent, view: PanelCandidate) => void;
  onDragEnd: () => void;
  onShown?:()=>void;
}) {
  useLocale();
  const id = useId();
  const { close, show, triggerProps, menuProps } = usePopupMenu({ id, enabled: ready, margin: 8, onOpen: onShown });
  return <>
    <button {...triggerProps} type="button" className="workspace-add-tab" title={t('New tab')} aria-label={t('New tab')}
      disabled={!ready} onContextMenu={event=>{
        event.preventDefault();event.stopPropagation();show();
      }}><Icon name="plus" size={18}/></button>
    <div {...menuProps} className="shell-popup-menu workspace-launcher-menu" aria-label={t('Available panels')}>
      {views.map(view=><button type="button" role="menuitem" className="workspace-launcher-item" key={JSON.stringify([view.restoreKey.instanceId,view.restoreKey.componentId])}
        title={t(view.alreadyOpen?'Focus {name}':'Open {name}',{name:t(view.title)})} aria-label={t(view.alreadyOpen?'Focus {name}':'Open {name}',{name:t(view.title)})} disabled={!ready} draggable={ready&&!view.alreadyOpen}
        onDragStart={event=>{onDragStart(event,view);if(!event.defaultPrevented)requestAnimationFrame(() => close());}}
        onDragEnd={()=>{close();onDragEnd();}} onClick={()=>{close();onOpen(view);}}>
        <PanelLabel title={t(view.title)} icon={view.icon} showTitle/>{view.alreadyOpen&&<small className="workspace-launcher-open">{t('Open')}</small>}
      </button>)}
      {!views.length&&<span className="workspace-launcher-empty">{t('No available panels')}</span>}
    </div>
  </>;
}
