import { t } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { type AssetRef, type Client } from '@rintawa/bridge';
import { Notice, AssetImage, Button, MAX_PREVIEW_BYTES, uploadAsset } from '@rintawa/ui';
import { MediaStatus } from './MediaStatus';

export type Attachment = { id: string; name: string; reference: AssetRef };
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
export const isImage = (a: Attachment) => IMAGE_TYPES.has(a.reference.mediaType);

export async function uploadAttachment(client: Client, file: File, progress: (value: number) => void): Promise<Attachment> {
  if (!file.size || file.size > 512 * 1024 * 1024) throw Error('Choose a non-empty attachment up to 512 MiB.');
  const encoder = new TextEncoder();
  let name = file.name.replace(/\p{Cc}/gu, '');
  while (encoder.encode(name).length > 255) name = Array.from(name).slice(0, -1).join('');
  if (!name.trim()) throw Error('Invalid filename.');
  const reference = await uploadAsset(client, file, progress);
  return { id: crypto.randomUUID(), name, reference };
}

export function useNearViewport() {
  const slot = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = slot.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '200px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { slot, visible };
}

export async function downloadAsset(client:Client,reference:AssetRef,name:string){
      await client.request('ui.asset-download',{reference,name});
      for (;;) {
        const result=await client.request('ui.asset-download-status') as {status:string};
        if(result.status==='failed')throw Error('Download failed.');
        if(result.status!=='pending')break;
        await new Promise(resolve=>setTimeout(resolve,250));
      }
}

function AttachmentDownload({ client, attachment }: { client: Client; attachment: Attachment }) {
  const [error,setError]=useState('');
  const [downloading,setDownloading]=useState(false);
  const download=async()=>{
    setError('');setDownloading(true);
    try {
      await downloadAsset(client,attachment.reference,attachment.name);
    } catch(error) { setError(error instanceof Error?error.message:'Download failed.'); }
    finally { setDownloading(false); }
  };
  return <><Button disabled={downloading} onClick={()=>void download()}>{t('Download')}</Button>{error&&<Notice level="error" message={t(error)} />}</>;
}

export function AttachmentImage({ client, attachment, alt, showLabel = true, downloadable = true }: { client: Client; attachment: Attachment; alt: string; showLabel?: boolean; downloadable?: boolean }) {
  const { slot, visible } = useNearViewport();
  const label = showLabel ? alt || attachment.name : null;
  const unavailable=(text:string)=><span className="attachment-info"><MediaStatus error text={text} label={alt||attachment.name}/>{downloadable&&<AttachmentDownload client={client} attachment={attachment}/>}</span>;
  const fallback = unavailable('Image unavailable');
  const loading = <MediaStatus text="Loading image…" label={label??undefined}/>;
  if (!isImage(attachment)) return fallback;
  if (Number(attachment.reference.size) > MAX_PREVIEW_BYTES) return unavailable('Image too large to preview');
  return <span ref={slot} className="attachment-image">{visible ? <AssetImage client={client} reference={attachment.reference} alt={alt} downloadName={attachment.name} fallback={fallback} loading={loading} fit="contain"/> : loading}</span>;
}

export function AttachmentList({ client, attachments, onRemove, onInsert, disabled = false, inlineIds = new Set<string>() }: { client: Client; attachments: Attachment[]; onRemove?: (id: string) => void; onInsert?: (attachment: Attachment) => void; disabled?: boolean; inlineIds?: Set<string> }) {
  const editing = !!onRemove || !!onInsert;
  return <div className="attachments">
    {attachments.map(a => {
      // Published images are the content itself, not file cards. Inline images
      // already appear at their Markdown position and need no second entry.
      if (isImage(a) && !editing) return inlineIds.has(a.id) ? null : <AttachmentImage key={a.id} client={client} attachment={a} alt={a.name} showLabel={false}/>;
      return <div className="attachment" key={a.id}>
      {isImage(a) && !inlineIds.has(a.id) && <AttachmentImage client={client} attachment={a} alt={a.name} downloadable={false}/>}
      <div className="attachment-info"><span>{a.name}</span><small>{(Number(a.reference.size)/1024/1024).toFixed(2)} {t('MiB')}</small>
      {onInsert && isImage(a) && <Button disabled={disabled} onClick={() => onInsert(a)}>{t('Insert image')}</Button>}
      {onRemove ? <Button disabled={disabled} aria-label={`Remove ${a.name}`} onClick={() => onRemove(a.id)}>{t('Remove')}</Button> : <AttachmentDownload client={client} attachment={a}/>}</div>
    </div>;
    })}
  </div>;
}
