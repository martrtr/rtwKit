import {notifyShell} from '@rintawa/bridge';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { formatError } from './errors';
import { t, useLocale } from './i18n.ts';

type NotificationInput = {
  message: string;
  level: 'info' | 'success' | 'warning' | 'error';
};
type Item = NotificationInput & { id: number };

function useNotifications() {
  const [items, setItems] = useState<Item[]>([]);
  const nextId = useRef(0);

  const publish = useCallback((notice: NotificationInput) => {
    const message = notice.message.trim();
    if (!message) return;
    const item = { ...notice, message, id: ++nextId.current };
    setItems(previous => {
      if (previous.some(current => current.level === item.level && current.message === item.message)) return previous;
      return [...previous.slice(-3), item];
    });
  }, []);
  const dismiss = useCallback((id: number) => {
    setItems(previous => previous.filter(item => item.id !== id));
  }, []);
  return { items, publish, dismiss };
}

function Notification({ item, dismiss }: { item: Item; dismiss: (id: number) => void }) {
  const [focused, setFocused] = useState(false);
  const { id, level, message } = item;
  const text=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const node=text.current;
    if(!node)return;
    const observer=new ResizeObserver(()=>{
      node.dataset.scrollable=String(node.scrollHeight>node.clientHeight);
    });
    observer.observe(node);
    return ()=>observer.disconnect();
  },[]);
  useEffect(() => {
    if (focused) return;
    const timer = setTimeout(() => dismiss(id), level === 'error' || level === 'warning' ? 10000 : 5000);
    return () => clearTimeout(timer);
  }, [dismiss, focused, id, level]);

  return <div className="rtw-notification" data-level={level}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    <div ref={text} role={level === 'error' ? 'alert' : 'status'} className="rtw-notification-text" dir="auto">
      <span>{message}</span>
    </div>
    <button className="icon-button" type="button" aria-label={t('Dismiss notification')} onClick={() => dismiss(id)}>
      ×
    </button>
  </div>;
}

function Notifications({ items, dismiss }: { items: Item[]; dismiss: (id: number) => void }) {
  useLocale();
  const layer = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<HTMLElement>(() => document.body);
  const visible = items.length > 0;
  const opened = useRef(new WeakMap<HTMLDialogElement, number>());
  useLayoutEffect(() => {
    let order = 0;
    function opening(event: Event) {
      if (event.target instanceof HTMLDialogElement && (event as ToggleEvent).newState === 'open') {
        opened.current.set(event.target, ++order);
      }
    }
    document.addEventListener('beforetoggle', opening, true);
    return () => document.removeEventListener('beforetoggle', opening, true);
  }, []);
  useLayoutEffect(() => {
    if (!visible) return;
    function update() {
      let current: HTMLDialogElement | undefined;
      let newest = -1;
      for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog:modal')) {
        const order = opened.current.get(dialog) ?? 0;
        if (order >= newest) { current = dialog; newest = order; }
      }
      setTarget(current ?? document.body);
    }
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    update();
    return () => observer.disconnect();
  }, [visible]);
  useLayoutEffect(() => {
    const element = layer.current;
    if (visible && element?.isConnected && !element.matches(':popover-open')) element.showPopover();
    if (!visible && element?.matches(':popover-open')) element.hidePopover();
  }, [visible, target]);

  return createPortal(<div className="rtw-notifications" popover="manual" ref={layer}>
    {items.map(item => <Notification key={item.id} item={item} dismiss={dismiss}/>)}
  </div>, target);
}

const NotificationContext = createContext<((notice: NotificationInput) => void) | null>(null);
export function useNotify(){return useContext(NotificationContext)}
const TranslationContext = createContext(t);
export const usePresentationTranslator = () => useContext(TranslationContext);

export function NotificationProvider({ children, translate = t }: { children: ReactNode; translate?: typeof t }) {
  const { items, publish, dismiss } = useNotifications();
  return <TranslationContext.Provider value={translate}><NotificationContext.Provider value={publish}>
    {children}
    <Notifications items={items} dismiss={dismiss}/>
  </NotificationContext.Provider></TranslationContext.Provider>;
}

export function Notice({ message, level = 'info' }: { message: string; level?: NotificationInput['level'] }) {
  const publish = useContext(NotificationContext);
  const translate = usePresentationTranslator();
  const locale = useLocale();
  const last = useRef('');
  const text = message.trim() && (level === 'error' ? formatError(message, locale, translate) : message);
  useEffect(() => {
    if(last.current===message)return;
    last.current = message;
    if(!text)return;
    if(window.parent===window)publish?.({message:text,level});
    else void notifyShell(level,text).then(sent=>{if(!sent)publish?.({message:text,level})});
  }, [level, message, publish, text]);
  return null;
}
