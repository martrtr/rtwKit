import {Notice} from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';

export function MediaStatus({ text, label, error }: { text: string; label?: string; error?:boolean }) {
  useLocale();
  return <span className="attachment-status" role="status">
    {error&&<Notice level="error" message={t(text)}/>}
    {label && <span className="attachment-status-label">{label}</span>}<span>{t(text)}</span>
  </span>;
}
