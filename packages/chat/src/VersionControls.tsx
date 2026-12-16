import { Button } from '@rintawa/ui';
import { t } from './i18n';
import type { Alternative, ConversationRow, VersionAction } from './versions';

const label: Record<VersionAction, string> = {
  edit: 'Edit', regenerate: 'Regenerate', resume: 'Continue',
  delete: 'Delete', truncate: 'Delete from here',
};

export function VersionHistory({ rows, selected, disabled, onSelect }: {
  rows: ConversationRow[]; selected: string; disabled: boolean; onSelect: (id: string) => void;
}) {
  if (rows.length < 2) return null;
  return <select className="version-history" aria-label={t('Version history')} title={t('Version history')}
    value={selected} disabled={disabled} onChange={event => onSelect(event.target.value)}>
    {rows.map(({ id, conversation: { version } }, index) =>
      <option key={id} value={id}>{index + 1} · {t(version ? label[version.action] : 'Original')}</option>)}
  </select>;
}

export function VersionControls({ options, message, disabled, onSelect }: {
  options?: Alternative[]; message: string; disabled: boolean; onSelect: (option: Alternative) => void;
}) {
  if (!options || options.length < 2) return null;
  const index = options.findIndex(option => option.message === message);
  const move = (delta: number) => onSelect(options[(index + delta + options.length) % options.length]);
  return <div className="version-controls" role="group" aria-label={t('Version history')}>
    <Button disabled={disabled} aria-label={t('Previous version')} onClick={() => move(-1)}>‹</Button>
    <span>{index + 1} / {options.length}</span>
    <Button disabled={disabled} aria-label={t('Next version')} onClick={() => move(1)}>›</Button>
  </div>;
}
