import { useEffect, useRef, useState } from 'react';
import { Icon } from '@rintawa/ui';
import { t, useLocale } from '@rintawa/ui/i18n';

type Scope = { worldId: string; title: string };

export function SettingsScopePicker({world, scope, onChange}:{
  world: Scope | null; scope: string | null; onChange: (scope: string | null) => void;
}) {
  useLocale();
  const trigger=useRef<HTMLButtonElement>(null);
  const menu=useRef<HTMLDivElement>(null);
  const [open,setOpen]=useState(false);
  const label=world&&scope===world.worldId?world.title:t('General');
  const position=()=>{
    const anchor=trigger.current?.getBoundingClientRect(),popup=menu.current;
    if(!anchor||!popup)return;
    const width=Math.min(285,innerWidth-28);
    Object.assign(popup.style,{top:`${anchor.bottom+6}px`,left:`${Math.max(14,Math.min(anchor.left,innerWidth-width-14))}px`});
  };
  useEffect(()=>{if(!world)setOpen(false);},[world?.worldId]);
  useEffect(()=>{
    if(!open||!world)return;
    window.addEventListener('resize',position);
    return()=>window.removeEventListener('resize',position);
  },[open,world?.worldId]);
  const select=(value:string|null)=>{
    menu.current?.hidePopover();
    trigger.current?.focus();
    onChange(value);
  };
  return <nav className="settings-scope-picker" aria-label={t('Settings path')} data-scope={scope??''}>
    <span className="settings-path-separator" aria-hidden="true">/</span>
    {world ? <>
      <button ref={trigger} type="button" className="settings-scope-trigger" aria-label={t('Settings scope')} aria-haspopup="menu" aria-controls="settings-scope-menu" aria-expanded={open} popoverTarget="settings-scope-menu" onClick={position}><span>{label}</span><Icon name="chevron" size={17}/></button>
      <div ref={menu} id="settings-scope-menu" className="shell-popup-menu settings-scope-menu" popover="auto" role="menu" aria-label={t('Settings scope options')} onToggle={event=>{
        const shown=(event.nativeEvent as ToggleEvent).newState==='open';setOpen(shown);
        if(shown){position();menu.current?.querySelector<HTMLButtonElement>('button[aria-checked=true]')?.focus();}
      }} onKeyDown={event=>{
        const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')],index=items.indexOf(document.activeElement as HTMLButtonElement);
        if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
          event.preventDefault();items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
        }else if(event.key==='Escape'){
          event.preventDefault();event.stopPropagation();menu.current?.hidePopover();trigger.current?.focus();
        }
      }}>
        <button type="button" role="menuitemradio" aria-label={t('General settings')} aria-checked={scope===null} data-scope="" onClick={()=>select(null)}><span>{t('General')}</span>{scope===null&&<Icon name="check" size={16}/>}</button>
        <button type="button" role="menuitemradio" aria-label={t('World settings')} aria-checked={scope===world.worldId} data-scope={world.worldId} title={world.title} onClick={()=>select(world.worldId)}><span>{world.title}</span>{scope===world.worldId&&<Icon name="check" size={16}/>}</button>
      </div>
    </>:<span className="settings-scope-label">{t('General')}</span>}
  </nav>;
}
