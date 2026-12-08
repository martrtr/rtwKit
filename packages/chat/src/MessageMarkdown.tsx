import { createContext, memo, useContext, useEffect, useId, useMemo, useState } from 'react';
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { previewImageProps } from '@rintawa/ui';
import type { Client } from '@rintawa/bridge';
import { AttachmentImage, AttachmentList, useNearViewport, type Attachment } from './Attachments';

import { attachmentUrl, inlineAttachmentIds, markdownPlugins } from './markdown';
import { rehypeRoleplay } from './roleplay';
import { acquireRemoteMedia } from './remote-media-cache';
import { MediaStatus } from './MediaStatus';
const roleplayPlugins = [rehypeRoleplay];
function RemoteMedia({ client, url, originalUrl, alt }: { client: Client; url: string; originalUrl: string; alt: string }) {
  const { slot, visible } = useNearViewport();
  const [result,setLoaded] = useState<{client:Client;url:string;media:Awaited<ReturnType<typeof acquireRemoteMedia>['media']>}>();
  const loaded=result?.client===client&&result.url===url?result.media:undefined;
  const [ready,setReady]=useState(false);
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    if(!visible)return;
    let active=true;
    setLoaded(undefined);setReady(false);setFailure('');
    const lease=acquireRemoteMedia(client,url);
    void lease.media.then(value=>{if(active)setLoaded({client,url,media:value});},error=>{if(active)setFailure(error instanceof Error?error.message:'media-unavailable');});
    return()=>{active=false;lease.release();};
  },[client,url,visible]);
  const status=failure==='media-too-large'?'Media too large to preview':failure==='unsupported-media'?'Unsupported media format':failure?'Media unavailable':'Loading media…';
  const video=loaded?.reference.mediaType.startsWith('video/');
  return <span ref={slot} className="attachment-image">
    {(!ready||failure) && <MediaStatus text={status} label={alt||undefined}/>}
    {loaded&&!failure&&(video
      ? <video controls preload="metadata" src={loaded.url} aria-label={alt||'Video'} style={{display:ready?undefined:'none'}} onLoadedMetadata={()=>setReady(true)} onError={()=>setFailure('media-unavailable')}/>
      : <img {...previewImageProps(client,{blob:loaded.blob,reference:loaded.reference,url:originalUrl,name:alt||undefined})} src={loaded.url} alt={alt} style={{display:ready?undefined:'none'}} onLoad={e=>{if(e.currentTarget.naturalWidth*e.currentTarget.naturalHeight>64*1024*1024)setFailure('media-too-large');else setReady(true);}} onError={()=>setFailure('media-unavailable')}/>)}
  </span>;
}
const urlTransform = (url: string) => attachmentUrl.test(url) ? url : defaultUrlTransform(url);
const webUrl = (value: string) => {
  try { const url = new URL(value); return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
};
const emptyAttachments: Attachment[] = [];
type RenderContext = { client?: Client; attachments: Attachment[]; streaming: boolean };
const RenderContext = createContext<RenderContext>({ attachments: emptyAttachments, streaming: false });
const components: Components = {
  img({ src, alt }) {
    const { client, attachments, streaming } = useContext(RenderContext);
    const local = typeof src === 'string' && attachmentUrl.exec(src);
    const attachment = local && attachments.find(item => item.id === local[1]);
    if (attachment && client) return <AttachmentImage client={client} attachment={attachment} alt={alt ?? attachment.name}/>;
    const remote = typeof src === 'string' && webUrl(src);
    const mediaUrl = remote ? remote.split('#',1)[0] : undefined;
    // Don't fetch a provisional URL from an unfinished inference response.
    return mediaUrl && client && !streaming ? <RemoteMedia key={mediaUrl} client={client} url={mediaUrl} originalUrl={remote || mediaUrl} alt={alt ?? ''}/> : <MediaStatus text={streaming ? "Waiting for media…" : "Media unavailable"} label={alt||undefined}/>;
  },
  a({ href, children }) {
    const { client } = useContext(RenderContext);
    if (href?.startsWith('#')) return <a href={href}>{children}</a>;
    const url = typeof href === 'string' && webUrl(href);
    return url && client ? <a href={url} onClick={event => { event.preventDefault(); void client.request('ui.open-link', { url }).catch(() => {}); }}>{children}</a> : <span>{children}</span>;
  },
};
export const MessageMarkdown = memo(function MessageMarkdown({ text, streaming = false, client, attachments = emptyAttachments }: { text: string; streaming?: boolean; client?: Client; attachments?: Attachment[] }) {
  const prefix = useId();
  const context = useMemo(() => ({ client, attachments, streaming }), [client, attachments, streaming]);
  const inline = useMemo(() => attachments.length ? inlineAttachmentIds(text) : new Set<string>(), [text, attachments]);
  return <RenderContext.Provider value={context}><div className="message-markdown">
    <Markdown remarkPlugins={markdownPlugins} rehypePlugins={roleplayPlugins} remarkRehypeOptions={{ clobberPrefix: `rtw-${prefix}-` }} skipHtml urlTransform={urlTransform} components={components}>{text}</Markdown>
    {streaming && <span className="reply-cursor" aria-hidden="true"/>}
    {client && attachments.length > 0 && <AttachmentList client={client} attachments={attachments} inlineIds={inline}/>}
  </div></RenderContext.Provider>;
});
