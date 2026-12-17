import { usePresentationTranslator } from './Notifications';
import { t, useLocale } from './i18n.ts';
import { formatError } from './errors';
import { useEffect, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
export function Button({ className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} type={type} className={`rtw-button ${className}`} />;
}
const paths = {
  settings: 'M10 3h4l.6 2.5 1.5.9 2.5-.7 2 3.5-1.9 1.8v2l1.9 1.8-2 3.5-2.5-.7-1.5.9L14 21h-4l-.6-2.5-1.5-.9-2.5.7-2-3.5 1.9-1.8v-2L3.4 9.2l2-3.5 2.5.7 1.5-.9L10 3Zm5 9a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  plus: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  check: 'm5 12 4 4L19 6',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  upgrade: 'M12 16V4m-5 5 5-5 5 5M6 20h12',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5m0-9v.5',
  branch: 'M6 4a2 2 0 1 0 .01 0M18 4a2 2 0 1 0 .01 0M18 16a2 2 0 1 0 .01 0M6 8v2q0 2 2 2h8q2 0 2 2v2m0-8v7',
  notes: 'M6 3h8l5 5v13H5V3h1M14 3v6h5M9 13h6m-6 4h4',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  edit: 'm15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 16v4Z',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  chevron: 'm8 10 4 4 4-4',
  chat: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  hash: 'm10 3-4 18M18 3l-4 18M3 9h18M2 15h18',
  search: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  refresh: 'M20 7v5h-5M4 17v-5h5M5.1 7a8 8 0 0 1 13.2-2L20 7M4 17l1.7 2A8 8 0 0 0 18.9 17',
  power: 'M12 2v10M6 5a9 9 0 1 0 12 0',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  logout: 'M9 4H4v16h5M9 12h12m-5-5 5 5-5 5',
  send: 'm3 3 18 9-18 9 4-9-4-9Zm4 9h14',
  paperclip: 'm21 10-9.2 9.2a5.5 5.5 0 0 1-7.8-7.8L14.5 1.9a3.7 3.7 0 0 1 5.2 5.2L9.2 17.6a1.9 1.9 0 0 1-2.7-2.7l9.2-9.2',
  pin: 'M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  book: 'M4 4h6a2 2 0 0 1 2 2v15a2 2 0 0 0-2-2H4V4Zm16 0h-6a2 2 0 0 0-2 2v15a2 2 0 0 1 2-2h6V4Z',
  world: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 8 0 0 1 16 0v2',
  split: 'M3 4h18v16H3zM12 4v16',
  minus: 'M5 12h14',
  bolt: 'm13 2-9 12h7l-1 8 10-12h-7l1-8Z',
  moon: 'M20 15.5A9 9 0 0 1 8.5 4a9 9 0 1 0 11.5 11.5Z',
  smile: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 10h.01M16 10h.01M8 14q4 5 8 0',
  frown: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 10h.01M16 10h.01M8 16q4-5 8 0',
  heart: 'M12 20 4.7 13C-1 7 7 1 12 7c5-6 13 0 7.3 6L12 20Z',
  heartBroken: 'M12 20 4.7 13C-1 7 7 1 12 7c5-6 13 0 7.3 6L12 20ZM12 7l-3 4 5 2-3 4',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2',
  unlock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 7.7-1.5M12 15v2',
  diamond: 'M12 3 21 12 12 21 3 12Z',
};
export function Icon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
export function Dialog({ open, title, onClose, children, headerActions }: { open: boolean; title: string; onClose: () => void; children: ReactNode; headerActions?: ReactNode }) {
  useLocale();
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  function onBackdrop(event: React.MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return false;
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX >= rect.right ||
      event.clientY < rect.top || event.clientY >= rect.bottom;
  }
  useEffect(() => { if (open && !ref.current?.open) ref.current?.showModal(); else if (!open) ref.current?.close(); }, [open]);
  return <dialog className="rtw-dialog" ref={ref} onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}
    onPointerDownCapture={event => { backdropPress.current = event.button === 0 && onBackdrop(event); }}
    onPointerCancel={() => { backdropPress.current = false; }}
    onClick={event => {
      const dismiss = backdropPress.current && onBackdrop(event);
      backdropPress.current = false;
      if (dismiss) onClose();
    }}><header><h2>{title}</h2>{headerActions}<button className="icon-button" aria-label={t('Close dialog')} onClick={onClose}><Icon name="close" /></button></header>{children}</dialog>;
}
export function Input(props: InputHTMLAttributes<HTMLInputElement>) { return <input {...props} className="rtw-input" />; }
export function Status({ children, error = false }: { children: ReactNode; error?: boolean }) {
  const locale = useLocale();
  const translate = usePresentationTranslator();
  return <p className={`rtw-status${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>{error && typeof children === 'string' ? formatError(children, locale, translate) : children}</p>;
}

export { SplitPane } from './SplitPane';
export { AssetImage, uploadImage, uploadAsset } from './AssetImage';

export { formatError, userError } from './errors';

export { MAX_ASSET_BYTES, MAX_PREVIEW_BYTES } from "./asset-image-cache";
export { previewImageProps, rasterIcon } from './image-preview';

export { FileInput } from "./FileInput";
export { useFileDrop } from './useFileDrop';

export { Notice, NotificationProvider } from "./Notifications";

export { readTextAsset } from './text-asset';
export { PromptAction } from './PromptAction';
export { generateDraft } from './generate';

export {ModelField} from './ModelField';
export type {ModelChoice} from './model-search';
export {InferencePicker, inferenceOptions, type InferenceChoice} from './InferencePicker';
