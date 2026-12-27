import { useId, useRef, type ReactNode } from 'react';
import {Icon} from '@rintawa/ui';
import { t } from './i18n';

export function MessageRow({ role, index, actions, children }: {
  role:string; index: number;
  actions: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function show(x: number, below: number, above: number, alignRight = false) {
    const menu = popup.current!;
    menu.showPopover();
    const { width, height } = menu.getBoundingClientRect();
    const left = alignRight ? x - width : x;
    const top = below + height + 6 <= innerHeight ? below : above - height;
    menu.style.left = Math.max(6, Math.min(left, innerWidth - width - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(top, innerHeight - height - 6)) + 'px';
    menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }

  return <article data-rtw-part={`message message.${role}`} className="message" data-role={role} onContextMenu={event => {
    if (event.shiftKey || window.getSelection()?.toString() ||
        (event.target as Element).closest('a, img, button, input, textarea, select, [contenteditable], [popover]')) return;
    event.preventDefault();
    const { clientX, clientY, buttons } = event;
    const open = () => {
      if (popup.current?.isConnected) show(clientX, clientY, clientY);
    };
    // Some browsers dispatch contextmenu on press. The matching release
    // would immediately light-dismiss a newly opened native popover.
    if (!(buttons & 2)) return open();
    const pending = new AbortController();
    const options = { once: true, capture: true, signal: pending.signal };
    const cancel = () => pending.abort();
    window.addEventListener('pointercancel', cancel, options);
    window.addEventListener('pointerdown', cancel, options);
    window.addEventListener('blur', cancel, options);
    window.addEventListener('pointerup', event => {
      cancel();
      if (event.button === 2) queueMicrotask(open);
    }, options);
  }}>
    {children}
    <button type="button" className="history-trigger" ref={trigger} popoverTarget={id}
      aria-label={t('Actions for message {index}', { index: index + 1 })}
      onClick={event => {
        event.preventDefault();
        if (popup.current?.matches(':popover-open')) return popup.current.hidePopover();
        const rect = event.currentTarget.getBoundingClientRect();
        show(rect.right, rect.bottom + 4, rect.top - 4, true);
      }}><Icon name="ellipsis" size={18}/></button>
    <div className="history-menu" id={id} ref={popup} popover="auto" role="group"
      aria-label={t('History actions')}
      onClick={event => {
        if ((event.target as Element).closest('button:enabled')) event.currentTarget.hidePopover();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.currentTarget.hidePopover();
          trigger.current?.focus({ preventScroll: true });
        }
      }}>
      {actions}
    </div>
  </article>;
}
