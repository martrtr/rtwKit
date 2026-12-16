import { t, useLocale } from './i18n.ts';
import { useEffect, useMemo, useState } from 'react';
import type { Caller, Client } from '@rintawa/bridge';
import { DomainClient, observeResource } from '@rintawa/domain';
import { Dialog, Icon } from '@rintawa/ui';
import { messageEstimate, validLimits, type Limits, type ReplyUsage } from './context-usage';

export function ContextMeter({ client, entries, draft, older, last, running, hasContent, disabled, onSend }: {
  client: Client | null; entries: { entryId: string; messageId: string; attribution: { name: string } | null; message: { role: string; text: string } }[]; draft: string; older: boolean;
  last: { messageId: string | null; usage: ReplyUsage } | null; running: boolean; hasContent: boolean; disabled: boolean; onSend: () => void;
}) {
  const locale = useLocale();
  const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const compact = useMemo(() => new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }), [locale]);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!client) return;
    const watch = observeResource({ client, points: ['rintawa/ai/connections-changed/v1'],
      read: async signal => {
        const owners = await client.request('runtime-context.selected-providers', { id: 'rintawa.inference.text', version: 2 }) as Caller[];
        if (owners.length !== 1) return null;
        const domain = new DomainClient({ query: (point, payload, abort) => client.queryPeer(point, payload, owners[0], abort) }, 'rintawa/inference/context/v1');
        const value = await domain.request('context-meter', {}, signal);
        return validLimits(value) ? value : null;
      }, apply: setLimits, failed: () => setLimits(null) });
    return () => watch.close();
  }, [client]);
  const history = useMemo(() => entries.reduce((sum, entry) => sum + messageEstimate(entry.message.text), 0), [entries]);
  const pending = draft ? messageEstimate(draft) : 0;
  const previous = last?.usage;
  const projected = useMemo(() => {
    if (!last?.messageId || !limits || last.usage.context?.model !== limits.model ||
        last.usage.context?.contextTokens !== limits.contextTokens || last.usage.context?.responseTokens !== limits.responseTokens) return null;
    const input = last.usage.input ?? last.usage.context.inputEstimate;
    const anchor = entries.findIndex(entry => entry.messageId === last.messageId);
    if (anchor < 0) return null;
    return entries.slice(anchor).reduce((total, entry) => total + messageEstimate(entry.message.text), input);
  }, [last, limits, entries]);
  const used = (projected ?? history) + pending;
  const fill = limits?.contextTokens ? Math.min(100, 100 * (used + limits.responseTokens) / limits.contextTokens) : 0;
  return <>
    <div className="composer-send">
      <button type="button" className="context-ring" onClick={() => setOpen(true)}
        aria-label={t('Inspect context usage')} aria-haspopup="dialog">
        <svg viewBox="0 0 46 46" aria-hidden="true">
          <circle className="context-ring-hit" cx="23" cy="23" r="19.5"/>
          <circle className="context-ring-track" cx="23" cy="23" r="19.5"/>
          {fill > 0 && <circle className="context-ring-fill" cx="23" cy="23" r="19.5"
            pathLength={100} strokeDasharray={`${fill} 100`} transform="rotate(-90 23 23)"/>}
        </svg>
        <span className="context-readout" aria-hidden="true">≈{compact.format(used)}</span>
      </button>
      <button type="button" className={`send-button${running || hasContent ? ' emphasized' : ''}`}
        onClick={onSend} disabled={disabled} aria-label={running ? t('Stop') : t('Send')}
        title={running ? t('Stop') : t('Send')}>
        {running ? '■' : <Icon name="send" size={18}/>}
      </button>
    </div>
    <Dialog open={open} title={t('Context usage')} onClose={() => setOpen(false)}>
      <dl className="context-totals">
        <dt>{t('Loaded conversation · estimate')}</dt><dd>{number.format(history)}</dd>
        {projected !== null && <><dt>{t('Conversation with prior model context · estimate')}</dt><dd>{number.format(projected)}</dd></>}
        <dt>{t('Draft · estimate')}</dt><dd>{number.format(pending)}</dd>
        <dt>{t('Response reserve · world default')}</dt><dd>{limits ? number.format(limits.responseTokens) : t('Unavailable')}</dd>
        <dt>{t('Context window · world default')}</dt><dd>{limits ? (limits.contextTokens ? number.format(limits.contextTokens) : t('Unspecified')) : t('Unavailable')}</dd>
      </dl>
      <p className="dialog-description">{projected === null ? t('The ring includes loaded chat text, your draft and the response reserve') : t('The ring estimates the next request from the previous model input, subsequent messages, your draft and the response reserve')}{limits?.model ? t(' for {model}', { model: limits.model }) : ''}{t('. Estimates use text and message framing. Speaker instructions and world context are assembled when you send.')}{older ? t(' Older messages are outside this preview.') : ''}</p>
      <details className="context-history"><summary>{t('Preview chat text ({count} messages)', { count: entries.length })}</summary>
        {open && entries.map(entry => <div key={entry.entryId}><strong>{entry.attribution?.name || entry.message.role}</strong><p>{entry.message.text}</p></div>)}
        {draft && <div><strong>{t('Draft')}</strong><p>{draft}</p></div>}
      </details>
      {previous && <><h3>{t('Last reply request')}</h3><dl className="context-totals">
        {previous.context && <><dt>{t('Submitted input · estimate')}</dt><dd>{number.format(previous.context.inputEstimate)}</dd>
          <dt>{t('Applied window / reserve')}</dt><dd>{previous.context.contextTokens ? number.format(previous.context.contextTokens) : t('Unspecified')} / {number.format(previous.context.responseTokens)}</dd></>}
        <dt>{t('Provider input')}</dt><dd>{previous.input === null ? t('Unreported') : number.format(previous.input)}</dd>
        <dt>{t('Provider output')}</dt><dd>{previous.output === null ? t('Unreported') : number.format(previous.output)}</dd>
        {previous.cached !== null && <><dt>{t('Cached input')}</dt><dd>{number.format(previous.cached)}</dd></>}
      </dl></>}
    </Dialog>
  </>;
}
