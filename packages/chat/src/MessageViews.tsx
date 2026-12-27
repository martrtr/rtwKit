import { t } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import type { Client } from '@rintawa/bridge';
import { Notice, Button } from '@rintawa/ui';
import { contributionLabel, type ContextView } from '@rintawa/ui/contributions';

import type { MessageContext } from '@rintawa/ui/actions';
export type MessageViewContext = MessageContext;
type Expansion = { key: string; item: ContextView; context: MessageViewContext };
const identity = (item: ContextView) => JSON.stringify([item.id, item.view.activation]);
export function useMessageViews(items: ContextView[], conversationId: string | null, revision: string | undefined) {
  const [notice, setNotice] = useState('');
  const [expanded, setExpanded] = useState<Expansion[]>([]);
  const current = useRef(expanded); current.current = expanded;
  const close = (key: string) => { current.current = current.current.filter(value => value.key !== key); setExpanded(current.current); setNotice(''); };
  useEffect(() => {
    current.current = []; setExpanded([]); setNotice('');
  }, [conversationId, revision]);
  useEffect(() => {
    const live = new Set(items.map(identity));
    const remaining = current.current.filter(value => live.has(identity(value.item)));
    if (remaining.length !== current.current.length) {
      current.current = remaining;
      setExpanded(remaining);
    }
  }, [items]);
  const open = (item: ContextView, context: MessageViewContext) => {
    const key = JSON.stringify([context.entryId, identity(item)]);
    if (current.current.some(value => value.key === key)) { close(key); return; }
    if (current.current.length >= 4) { setNotice('Close an open message view before opening another (maximum four).'); return; }
    current.current = [...current.current, { key, item, context }]; setExpanded(current.current); setNotice('');
  };
  return { items, expanded, open, close, notice };
}

export function MessageView({ client, expansion, onClose }: { client: Client; expansion: Expansion; onClose: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const [error, setError] = useState('');
  useEffect(() => {
    const element = container.current!;
    let disposed = false, started = false;
    let binding: { close: () => Promise<void> } | undefined;
    const observer = new IntersectionObserver(entries => {
      if (disposed) return;
      if (!entries.some(entry => entry.isIntersecting)) { closeRef.current(); return; }
      if (started) return;
      started = true;
      void client.mountView(expansion.item.view, element, {...expansion.context, action:expansion.item.action}, () => {
        if (!disposed && binding) closeRef.current();
      }).then(value => {
        if (disposed) { void value.close().catch(() => {}); return; }
        binding = value;
      }).catch(failure => { if (!disposed) setError(failure instanceof Error ? failure.message : 'Message view unavailable.'); });
    }, { root: element.closest('.transcript') });
    observer.observe(element.closest('article.message') ?? element);
    return () => { disposed = true; observer.disconnect(); void binding?.close().catch(() => {}); };
  }, [client, expansion]);
  return <section className="message-view" aria-label={contributionLabel(expansion.item)}>
    <header><span>{contributionLabel(expansion.item)}</span><Button aria-label={`Close ${contributionLabel(expansion.item)}`} onClick={onClose}>{t('Close')}</Button></header>
    {error && <Notice level="error" message={t(error)} />}
    <div className="message-view-slot"><div ref={container} /></div>
  </section>;
}
