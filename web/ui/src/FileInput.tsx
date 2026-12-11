import { useState, type ChangeEvent, type InputHTMLAttributes } from 'react';
import { t, useLocale } from './i18n.ts';

export function FileInput({ onChange, disabled, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue'>) {
  useLocale();
  const [names, setNames] = useState('');
  function change(event: ChangeEvent<HTMLInputElement>) {
    onChange?.(event);
    setNames(Array.from(event.currentTarget.files ?? [], file => file.name).join(', '));
  }
  return <span className="rtw-file-input" data-disabled={disabled || undefined}>
    <span className="rtw-button" aria-hidden="true">{t('Choose file…')}</span>
    <span className="rtw-file-name" aria-hidden="true" title={names}>{names || t('No file selected')}</span>
    <input {...props} type="file" disabled={disabled} onChange={change}/>
  </span>;
}
