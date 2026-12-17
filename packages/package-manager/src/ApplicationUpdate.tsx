import { useEffect, useState } from 'react';
import type { DomainClient } from '@rintawa/domain';
import { Button, Dialog, Status } from '@rintawa/ui';
import type { Artifact } from './inventory';
import { t } from './i18n';

type Props = { domain: DomainClient; artifact: Artifact; disabled: boolean };
const errors: Record<string, string> = {
  signature: 'Invalid signature', version: 'Not a newer build', platform: 'Incompatible platform',
  identity: 'Mismatched build', busy: 'Installation busy', invalid: 'Invalid release',
};

export function ApplicationUpdate({ domain, artifact, disabled }: Props) {
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [ticket, setTicket] = useState<string>();
  const [failure, setFailure] = useState('');
  const unknown = t('Update not confirmed. Check the installed build before retrying.');

  useEffect(() => {
    if (!ticket) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await domain.request<{error?: string; build?: number} | null>('poll-application-update', { ticket });
        if (!current) return;
        if (!result) { timer = setTimeout(poll, 250); return; }
        if (result.build) return;
        setFailure(result.error && errors[result.error] ? t(errors[result.error]) : unknown);
      } catch { if (current) setFailure(unknown); }
      if (current) { setPending(false); setTicket(undefined); }
    };
    void poll();
    return () => { current = false; clearTimeout(timer); };
  }, [domain, ticket, unknown]);

  const update = async () => {
    setPending(true);
    setFailure('');
    try { setTicket(await domain.request<string>('update-application', { digest: artifact.digest })); }
    catch { setFailure(unknown); setPending(false); }
  };
  return <>
    <Button className="primary" disabled={disabled || pending} onClick={() => setConfirm(true)}>{t('Update Rintawa')}</Button>
    <Dialog title={t('Update Rintawa')} open={confirm} onClose={() => { if (!pending) setConfirm(false); }}>
      <p>{t('Verify and update Core and the launcher, then restart Rintawa? All running worlds will stop.')}</p>
      <p>{artifact.name} · {artifact.version}</p>
      <code>{artifact.digest}</code>
      {ticket && <p role="status">{t('Verifying build…')}</p>}
      {failure && <Status error>{failure}</Status>}
      <footer>
        <Button disabled={pending} onClick={() => setConfirm(false)}>{t('Cancel')}</Button>
        <Button className="primary" disabled={pending || disabled} onClick={() => void update()}>{t(pending ? 'Working…' : 'Verify and restart')}</Button>
      </footer>
    </Dialog>
  </>;
}
