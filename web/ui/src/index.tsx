import { syncDialogState } from '@rintawa/bridge';
import { Notice, useNotify } from './Notifications';
import { t, useLocale } from './i18n.ts';
import { formatError } from './errors';
import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
export function Button({ className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} type={type} className={`rtw-button ${className}`} />;
}
// Orbit glyphs from Lucide. See Lucide-LICENSE.txt.
const paths = {
  globe: <><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20Z"/></>,
  compass: <><circle cx="12" cy="12" r="10"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5z"/></>,
  hash: <path d="m10 3-4 18M18 3l-4 18M3 9h18M2 15h18"/>,
  power: <path d="M12 2v10M6 5a9 9 0 1 0 12 0"/>,
  logout: <path d="M9 4H4v16h5M9 12h12m-5-5 5 5-5 5"/>,
  frown: <path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 10h.01M16 10h.01M8 16q4-5 8 0"/>,
  heartBroken: <path d="M12 20 4.7 13C-1 7 7 1 12 7c5-6 13 0 7.3 6L12 20ZM12 7l-3 4 5 2-3 4"/>,
  settings: <><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/></>,
  plus: <><path d="M5 12h14"/><path d="M12 5v14"/></>,
  close: <><path d="M18 6 6 18"/><path d="m6 6 12 12"/></>,
  check: <><path d="M20 6 9 17l-5-5"/></>,
  trash: <><path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></>,
  upgrade: <><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></>,
  info: <><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></>,
  branch: <><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/></>,
  notes: <><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></>,
  download: <><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></>,
  edit: <><path d="M13 21h8"/><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></>,
  arrow: <><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></>,
  chevron: <><path d="m6 9 6 6 6-6"/></>,
  chat: <><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/></>,
  search: <><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></>,
  refresh: <><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></>,
  grid: <><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></>,
  menu: <><path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/></>,
  send: <><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></>,
  paperclip: <><path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/></>,
  pin: <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></>,
  book: <><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></>,
  world: <><path d="M20.341 6.484A10 10 0 0 1 10.266 21.85"/><path d="M3.659 17.516A10 10 0 0 1 13.74 2.152"/><circle cx="12" cy="12" r="3"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="19" r="2"/></>,
  user: <><circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/></>,
  split: <><path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/></>,
  minus: <><path d="M5 12h14"/></>,
  bolt: <><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></>,
  moon: <><path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/></>,
  smile: <><path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/></>,
  heart: <><path d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"/></>,
  lock: <><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></>,
  unlock: <><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></>,
  diamond: <><circle cx="12" cy="12" r="10"/><path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"/></>,
  network: <><rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/></>,
  list: <><path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/></>,
  slidersHorizontal: <><path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/></>,
  palette: <><path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"/><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/></>,
  package: <><path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><polyline points="3.29 7 12 12 20.71 7"/><path d="m7.5 4.27 9 5.15"/></>,
  database: <><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/></>,
  bot: <><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></>,
  chevronRight: <><path d="m9 18 6-6-6-6"/></>,
  arrowLeft: <><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></>,
  upload: <><path d="M12 3v12"/><path d="m17 8-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/></>,
  hand: <><path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></>,
  circleCheck: <><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></>,
  circleUserRound: <><path d="M17.925 20.056a6 6 0 0 0-11.851.001"/><circle cx="12" cy="11" r="4"/><circle cx="12" cy="12" r="10"/></>,
  terminal: <><path d="M12 19h8"/><path d="m4 17 6-6-6-6"/></>,
  shieldCheck: <><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></>,
  shrink: <path d="M4 14h6v6m10-10h-6V4m0 6 6-6M4 20l6-6"/>,
  arrowUpRight: <><path d="M7 7h10v10"/><path d="M7 17 17 7"/></>,
  usersRound: <><path d="M18 21a8 8 0 0 0-16 0"/><circle cx="10" cy="8" r="5"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/></>,
  drama: <><path d="M10 11h.01"/><path d="M14 6h.01"/><path d="M18 6h.01"/><path d="M6.5 13.1h.01"/><path d="M22 5c0 9-4 12-6 12s-6-3-6-12c0-2 2-3 6-3s6 1 6 3"/><path d="M17.4 9.9c-.8.8-2 .8-2.8 0"/><path d="M10.1 7.1C9 7.2 7.7 7.7 6 8.6c-3.5 2-4.7 3.9-3.7 5.6 4.5 7.8 9.5 8.4 11.2 7.4.9-.5 1.9-2.1 1.9-4.7"/><path d="M9.1 16.5c.3-1.1 1.4-1.7 2.4-1.4"/></>,
  feather: <><path d="M12.67 19a2 2 0 0 0 1.416-.588l6.154-6.172a6 6 0 0 0-8.49-8.49L5.586 9.914A2 2 0 0 0 5 11.328V18a1 1 0 0 0 1 1z"/><path d="M16 8 2 22"/><path d="M17.5 15H9"/></>,
  archive: <><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></>,
  ellipsis: <><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></>,
  bookOpenText: <><path d="M12 7v14"/><path d="M16 12h2"/><path d="M16 8h2"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/><path d="M6 12h2"/><path d="M6 8h2"/></>,
  image: <><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></>,
};
export function Icon({ name, size = 21 }: { name: keyof typeof paths; size?: number }) {
  return <svg data-rtw-part={`icon icon.${name}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}<path data-glyph=""/></svg>;
}
/** Docking and expanding keep the embedded editor and its channel mounted. */
type HeadingProps = { title: string; titleContent?: ReactNode };

function PanelHeading({title, titleContent}: HeadingProps) {
  return <h2 aria-label={titleContent != null ? title : undefined}>{titleContent ?? title}</h2>;
}

export function TitleImage({src, label}: {src: string; label: string}) {
  const [failed, setFailed] = useState<string>();
  if (failed === src) return <>{label}</>;
  return <img className="rtw-title-image" src={src} alt={label} onError={() => setFailed(src)} />;
}

export function StageDrawer({panel,title,titleContent,children,className='',close,expand}:HeadingProps & {
  panel:import('@rintawa/bridge').StagePanel;children:ReactNode;className?:string;close:()=>void;expand:()=>void;
}){
  useLocale();
  const ref=useRef<HTMLDialogElement>(null);
  const {side,expanded,hidden}=panel;
  const modal=!expanded&&side==='popup';
  useLayoutEffect(()=>{
    const element=ref.current!;
    if(!hidden){
      if(modal)element.showModal();
      else element.show();
    }
    return ()=>element.close();
  },[modal,hidden]);
  const label=t(expanded?'Restore panel':'Expand panel');
  return <dialog ref={ref} className={`stage-drawer ${className} ${side}${expanded?' expanded':''}`} aria-label={title}
    onCancel={event=>{event.preventDefault();expanded?expand():close()}}
    onClick={event=>{
      if(!modal||event.target!==event.currentTarget)return;
      const r=event.currentTarget.getBoundingClientRect();
      if(event.clientX<r.left||event.clientX>=r.right||event.clientY<r.top||event.clientY>=r.bottom)close();
    }}>
    <header><PanelHeading title={title} titleContent={titleContent}/>
      <button className="icon-button stage-expand" title={label} aria-label={label} onClick={expand}><Icon name={expanded?'shrink':'arrowUpRight'}/></button>
      <button className="icon-button" aria-label={t('Close')} onClick={close}><Icon name="close"/></button>
    </header>
    {children}
  </dialog>;
}
export function Dialog({ open, title, titleContent, onClose, children, headerActions }: HeadingProps & { open: boolean; onClose: () => void; children: ReactNode; headerActions?: ReactNode }) {
  useLocale();
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  function onBackdrop(event: React.MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return false;
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX >= rect.right ||
      event.clientY < rect.top || event.clientY >= rect.bottom;
  }
  useEffect(() => {
    const dialog=ref.current;
    if(!dialog||!open)return;
    dialog.showModal();
    syncDialogState();
    return ()=>{dialog.close();syncDialogState();};
  }, [open]);
  return <dialog className="rtw-dialog" aria-label={title} data-embedded={window !== window.top || undefined} ref={ref} onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}
    onPointerDownCapture={event => { backdropPress.current = event.button === 0 && onBackdrop(event); }}
    onPointerCancel={() => { backdropPress.current = false; }}
    onClick={event => {
      const dismiss = backdropPress.current && onBackdrop(event);
      backdropPress.current = false;
      if (dismiss) onClose();
    }}><header><PanelHeading title={title} titleContent={titleContent}/>{headerActions}<button className="icon-button" aria-label={t('Close dialog')} onClick={onClose}><Icon name="close" /></button></header>{children}</dialog>;
}
export function Input(props: InputHTMLAttributes<HTMLInputElement>) { return <input {...props} className="rtw-input" />; }
export function Status({ children, error = false }: { children: ReactNode; error?: boolean }) {
  const publish=useNotify();
  if(error && (publish||window.parent!==window) && typeof children==='string')return <Notice level="error" message={children}/>;
  return <p className={error?'rtw-status error':'rtw-status'} role={error?'alert':'status'}>{children}</p>;
}

export { bindPinch } from './pinch';
export { Slider } from './Slider';
export { SplitPane } from './SplitPane';
export { AssetImage, uploadImage, uploadAsset } from './AssetImage';

export { formatError, userError } from './errors';

export { IMAGE_TYPES, MAX_ASSET_BYTES, MAX_PREVIEW_BYTES } from "./asset-image-cache";
export { previewImageProps, rasterIcon } from './image-preview';

export { FileInput } from "./FileInput";
export { useFileDrop } from './useFileDrop';

export { Notice, NotificationProvider, useNotify } from "./Notifications";

export { readTextAsset } from './text-asset';
export { PromptAction } from './PromptAction';
export { generateDraft } from './generate';

export {ModelField} from './ModelField';
export type {ModelChoice} from './model-search';
export {InferencePicker, inferenceOptions, type InferenceChoice} from './InferencePicker';

export function useTabGestures(){
  // Keep swipes on the tab bar. Content gestures belong to each view (maps, carousels, sliders).
  const swipe=useRef<React.Touch|null>(null);
  const tabGestures={
    onTouchStart(event:React.TouchEvent<HTMLElement>){
      const bar=event.currentTarget;
      swipe.current=event.touches.length===1&&bar.scrollWidth<=bar.clientWidth?event.touches[0]:null;
    },
    onTouchCancel(){swipe.current=null},
    onTouchEnd(event:React.TouchEvent<HTMLElement>){
      const start=swipe.current,end=event.changedTouches[0];
      swipe.current=null;
      if(!start||!end||start.identifier!==end.identifier)return;
      const dx=end.clientX-start.clientX;
      if(Math.abs(dx)<42||Math.abs(dx)<2*Math.abs(end.clientY-start.clientY))return;
      const tabs=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const active=tabs.findIndex(button=>button.getAttribute('aria-current')==='page');
      if(active>=0)tabs[active+(dx<0?1:-1)]?.click();
    }
  };
  return tabGestures;
}
