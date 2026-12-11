import { t, useLocale } from './i18n.ts';

export function MediaStatus({ text, label }: { text: string; label?: string }) {
  useLocale();
  return <span className="attachment-status" role="status">
    {label && <span className="attachment-status-label">{label}</span>}<span>{t(text)}</span>
  </span>;
}
