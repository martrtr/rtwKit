import { Button } from '@rintawa/ui';
import { t } from './i18n';
import type { Alternative } from './versions';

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
