import { useEffect, useId, useRef, useState } from 'react';
import type { WorkspaceView } from '@rintawa/bridge';
import { Icon } from '@rintawa/ui';
import { t, useLocale } from '@rintawa/ui/i18n';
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
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const position = () => {
    const anchor = trigger.current?.getBoundingClientRect(), popup = menu.current;
    if (!anchor || !popup) return;
    const width = Math.min(240, innerWidth - 16);
    const top = anchor.bottom + 4;
    Object.assign(popup.style, {
      left: `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`,
      top: `${top}px`, maxHeight: `${Math.max(0, innerHeight - top - 8)}px`,
    });
    if (innerHeight - top < 120 && anchor.top > innerHeight - top) {
      popup.style.top = 'auto';
      popup.style.bottom = `${innerHeight - anchor.top + 4}px`;
      popup.style.maxHeight = `${anchor.top - 12}px`;
    } else popup.style.bottom = 'auto';
  };
  const close = () => menu.current?.hidePopover();
  useEffect(()=>{
    if(!expanded)return;
    if(!ready){close();return;}
    window.addEventListener('resize',position);
    return()=>window.removeEventListener('resize',position);
  },[expanded,ready]);
  return <>
    <button ref={trigger} type="button" className="workspace-add-tab" title={t('New tab')} aria-label={t('New tab')}
      aria-haspopup="menu" aria-expanded={expanded} aria-controls={id} disabled={!ready}
      popoverTarget={id} onClick={position} onContextMenu={event=>{
        event.preventDefault();event.stopPropagation();position();menu.current?.showPopover();
      }}><Icon name="plus" size={18}/></button>
    <div ref={menu} id={id} className="shell-popup-menu workspace-launcher-menu" popover="auto" role="menu" aria-label={t('Available panels')}
      onToggle={event=>{
        const shown=(event.nativeEvent as ToggleEvent).newState==='open';setExpanded(shown);
        if(shown){position();onShown?.();menu.current?.querySelector<HTMLButtonElement>('button')?.focus();}
      }} onKeyDown={event=>{
        const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
        const index=items.indexOf(document.activeElement as HTMLButtonElement);
        if(items.length&&['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
          event.preventDefault();items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
        }else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();trigger.current?.focus();}
      }}>
      {views.map(view=><button type="button" role="menuitem" className="workspace-launcher-item" key={JSON.stringify([view.restoreKey.instanceId,view.restoreKey.componentId])}
        title={t(view.alreadyOpen?'Focus {name}':'Open {name}',{name:t(view.title)})} aria-label={t(view.alreadyOpen?'Focus {name}':'Open {name}',{name:t(view.title)})} disabled={!ready} draggable={ready&&!view.alreadyOpen}
        onDragStart={event=>{onDragStart(event,view);if(!event.defaultPrevented)requestAnimationFrame(close);}}
        onDragEnd={()=>{close();onDragEnd();}} onClick={()=>{close();onOpen(view);}}>
        <PanelLabel title={t(view.title)} icon={view.icon} showTitle/>{view.alreadyOpen&&<small className="workspace-launcher-open">{t('Open')}</small>}
      </button>)}
      {!views.length&&<span className="workspace-launcher-empty">{t('No available panels')}</span>}
    </div>
  </>;
}
