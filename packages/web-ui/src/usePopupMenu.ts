import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ToggleEvent } from 'react';

type Options = {
  id: string;
  enabled?: boolean;
  align?: 'start' | 'end';
  margin?: number;
  onOpen?: () => void;
};

export function usePopupMenu({ id, enabled = true, align = 'start', margin = 14, onOpen }: Options) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const close = useCallback((restoreFocus = false) => {
    menu.current?.hidePopover();
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }, []);
  const position = useCallback(() => {
    const anchor = trigger.current?.getBoundingClientRect(), popup = menu.current;
    if (!anchor || !popup) return;

    const width = popup.getBoundingClientRect().width;
    const left = align === 'end' ? anchor.right - width : anchor.left;
    const below = window.innerHeight - anchor.bottom - margin - 4;
    const above = anchor.top - margin - 4;
    const flip = below < 120 && above > below;
    popup.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;
    popup.style.top = flip ? 'auto' : `${anchor.bottom + 4}px`;
    popup.style.bottom = flip ? `${window.innerHeight - anchor.top + 4}px` : 'auto';
    popup.style.maxHeight = `${Math.max(0, flip ? above : below)}px`;
  }, [align, margin]);

  useEffect(() => {
    if (!open) return;
    if (!enabled) { close(); return; }
    window.addEventListener('resize', position);
    function onScroll(event: Event) {
      if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) position();
    }
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [close, enabled, open, position]);

  const menuItems = (element: HTMLDivElement) =>
    Array.from(element.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)'));

  function onToggle(event: ToggleEvent<HTMLDivElement>) {
    const shown = event.newState === 'open';
    setOpen(shown);
    if (!shown) return;
    position();
    onOpen?.();
    const items = menuItems(event.currentTarget);
    (items.find(item => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    const items = menuItems(event.currentTarget);
    if (!items.length) return;
    event.preventDefault();
    const current = items.findIndex(item => item === document.activeElement);
    const last = items.length - 1;
    const next = key === 'Home' ? 0 : key === 'End' ? last
      : key === 'ArrowDown' ? (current + 1) % items.length
      : current <= 0 ? last : current - 1;
    items[next].focus();
  }

  return {
    close,
    show: () => { if (enabled) menu.current?.showPopover(); },
    triggerProps: { ref: trigger, popoverTarget: id, 'aria-haspopup': 'menu' as const, 'aria-controls': id, 'aria-expanded': open },
    menuProps: { ref: menu, id, popover: 'auto' as const, role: 'menu', onToggle, onKeyDown },
  };
}
