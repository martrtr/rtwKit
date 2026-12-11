import { t } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import type { Client } from '@rintawa/bridge';
import { Notice, Button, formatError } from '@rintawa/ui';
import { observeResource } from '@rintawa/domain';
import { composerActions, composerApplicability, invokeComposerAction, type DraftAction } from '@rintawa/ui/actions';
import { Draft, type DraftContext, type DraftProposal, type Selection } from '@rintawa/ui/drafts';

type Saved = { id: string; action: DraftAction; context: DraftContext; proposal: DraftProposal; expires: number };
export function DraftActions({ client, draft, revision, textarea, onApply, disabled }: {
  client: Client | null; draft: Draft; revision: string; textarea: React.RefObject<HTMLTextAreaElement | null>; onApply: (text: string) => void; disabled: boolean;
}) {
  const [items, setItems] = useState<DraftAction[]>([]), [enabled, setEnabled] = useState<Map<string, boolean>>(new Map());
  const [consent, setConsent] = useState<DraftAction | null>(null), [saved, setSaved] = useState<Saved[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const current = useRef({ draftId: draft.id, alive: true }), active = useRef<AbortController | null>(null);
  current.current.draftId = draft.id;
  useEffect(() => {
    if (!client) return;
    const watch = observeResource({ client, read: signal => composerActions(client, signal), apply: value => { setItems(value.items); setError(value.rejected ? 'Some draft actions are invalid or ambiguous.' : ''); }, failed: e => setError(String(e)) });
    return () => watch.close();
  }, [client]);
  useEffect(() => {
    current.current.alive = true; setSaved([]); setConsent(null); setBusy(false); active.current?.abort();
    return () => { current.current.alive = false; active.current?.abort(); };
  }, [client, draft.id]);
  useEffect(() => {
    if (!client || !draft.conversationId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      let context: Omit<DraftContext, 'text'>;
      try { const { text: _text, ...captured } = draft.capture(revision); context = captured; }
      catch (e) { setEnabled(new Map()); setError(String(e)); return; }
      void composerApplicability(client, items, context, controller.signal, (_provider, error) => { if (!controller.signal.aborted) setError(t('A draft action is unavailable: {error}', {error:formatError(error, undefined, t)})); }).then(value => { if (!controller.signal.aborted) setEnabled(value); }).catch(e => { if (!controller.signal.aborted) { setEnabled(new Map()); setError(String(e)); } });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, draft.id, draft.revision.toString(), revision, items]);
  useEffect(() => { const timer = setInterval(() => setSaved(rows => rows.filter(r => r.expires > performance.now())), 1000); return () => clearInterval(timer); }, []);
  const range = (): Selection => ({ start: textarea.current?.selectionStart ?? draft.text.length, end: textarea.current?.selectionEnd ?? draft.text.length });
  const openView = async (action: DraftAction, proposal: DraftProposal, captured: DraftContext) => {
    if (!client || proposal.kind !== 'open-view') return;
    const views = (await client.views()).filter(view => view.restoreKey.instanceId === action.provider.instanceId && view.restoreKey.componentId === action.provider.componentId && view.activation === action.provider.activation);
    if (!current.current.alive || current.current.draftId !== captured.draftId || draft.revision.toString() !== captured.draftRevision) throw Error('draft-changed');
    if (views.length !== 1) throw Error('view-unavailable');
    await client.openView(views[0], {state:proposal.state});
  };
  const invoke = async (action: DraftAction, shared: boolean) => {
    if (!client || busy || disabled || saved.length >= 8) return;
    let context: DraftContext;
    try { context = draft.capture(revision); } catch (e) { setError(String(e)); return; }
    const offsets = range(), controller = new AbortController();
    active.current = controller; setConsent(null); setBusy(true); setError('');
    try {
      const proposal = await invokeComposerAction(client, action, context, offsets, shared, controller.signal);
      if (!current.current.alive || controller.signal.aborted || current.current.draftId !== context.draftId) return;
      if (draft.revision.toString() !== context.draftRevision) {
        setSaved(rows => [...rows, { id: crypto.randomUUID(), action, context, proposal, expires: performance.now() + 120000 }].slice(-8));
      } else if (proposal.kind === 'open-view') {
        await openView(action, proposal, context);
      } else {
        const status = draft.apply(context, proposal, offsets);
        if (status === 'applied') onApply(draft.text);
        else if (status === 'stale') setSaved(rows => [...rows, { id: crypto.randomUUID(), action, context, proposal, expires: performance.now() + 120000 }].slice(-8));
      }
    } catch (e) { if (!controller.signal.aborted && current.current.draftId === context.draftId) setError(`${String(e)}. Check its state before trying again.`); }
    finally { if (current.current.alive && current.current.draftId === context.draftId) { active.current = null; setBusy(false); } }
  };
  return <div className="composer-context-actions">
    {items.map(action => <Button key={action.key} disabled={disabled || busy || saved.length >= 8 || !enabled.get(action.key)} onClick={() => { if (action.shareText) setConsent(action); else void invoke(action, false); }}>{action.label}</Button>)}
    {consent && <div role="dialog" aria-label={t('Share draft')}><p>{t('Share this draft with {name} for this action?', {name:consent.label})}</p><Button onClick={() => void invoke(consent, true)}>{t('Share draft and continue')}</Button><Button onClick={() => setConsent(null)}>{t('Cancel')}</Button></div>}
    {saved.map(row => <div key={row.id}><p>{t('The draft changed. Review this proposal before applying it.')}</p>{row.proposal.kind !== 'open-view' && <pre>{row.proposal.text}</pre>}<Button disabled={disabled || busy} onClick={() => { void (async () => { try { if (row.expires <= performance.now()) throw Error('proposal-expired'); if (row.context.draftId !== draft.id) throw Error('draft-changed'); if (row.proposal.kind === 'open-view') await openView(row.action, row.proposal, draft.capture(revision)); else if (draft.apply(row.context, row.proposal, range(), true) === 'applied') onApply(draft.text); setSaved(rows => rows.filter(r => r.id !== row.id)); } catch (e) { setError(String(e)); } })(); }}>{t('Apply to current draft')}</Button><Button onClick={() => setSaved(rows => rows.filter(r => r.id !== row.id))}>{t('Discard')}</Button></div>)}
    {error && <Notice level="error" message={t(error)} />}
  </div>;
}
