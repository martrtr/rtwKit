import { t } from './i18n.ts';
import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Markdown, markdownWebUrl, defaultUrlTransform, type Components } from '@rintawa/ui/markdown';
import { previewImageProps } from '@rintawa/ui';
import type { Client } from '@rintawa/bridge';
import { AttachmentImage, AttachmentList, useNearViewport, type Attachment } from './Attachments';

import { attachmentUrl, inlineAttachmentIds } from './markdown';
import { rehypeRoleplay } from './roleplay';
import { acquireRemoteMedia } from './remote-media-cache';
import { MediaStatus } from './MediaStatus';
const roleplayPlugins: NonNullable<Parameters<typeof Markdown>[0]['rehypePlugins']> = [[rehypeRoleplay,{openQuotes:true}]];
function RemoteMedia({ client, url, originalUrl, alt, streaming }: { client: Client; url: string; originalUrl: string; alt: string; streaming: boolean }) {
  const { slot, visible } = useNearViewport();
  const [result,setLoaded] = useState<{client:Client;url:string;media:Awaited<ReturnType<typeof acquireRemoteMedia>['media']>}>();
  const loaded=result?.client===client&&result.url===url?result.media:undefined;
  const [ready,setReady]=useState(false);
  const [failure,setFailure]=useState('');
  useLayoutEffect(()=>{
    if(!visible)return;
    let active=true;
    setFailure('');
    const lease=acquireRemoteMedia(client,url,!streaming);
    if(lease.loaded){
      if(loaded?.url!==lease.loaded.url)setReady(false);
      setLoaded({client,url,media:lease.loaded});
    }else{setLoaded(undefined);setReady(false);}
    void lease.media.then(value=>{if(active)setLoaded({client,url,media:value});},error=>{
      if(active&&!(streaming&&error instanceof Error&&error.message==='media-not-cached'))setFailure(error instanceof Error?error.message:'media-unavailable');
    });
    return()=>{active=false;lease.release();};
  },[client,url,visible,streaming]);
  const status=failure==='media-too-large'?'Media too large to preview':failure==='unsupported-media'?'Unsupported media format':failure?'Media unavailable':streaming&&!loaded? t('Waiting for media…') : t('Loading media…');
  const video=loaded?.reference.mediaType.startsWith('video/');
  return <span ref={slot} className="attachment-image">
    {(!ready||failure) && <MediaStatus text={status} label={alt||undefined}/>}
    {loaded&&!failure&&(video
      ? <video controls preload="metadata" src={loaded.url} aria-label={alt||t('Video')} style={{display:ready?undefined:'none'}} onLoadedMetadata={()=>setReady(true)} onError={()=>setFailure('media-unavailable')}/>
      : <img {...previewImageProps(client,{blob:loaded.blob,reference:loaded.reference,url:originalUrl,name:alt||undefined})} src={loaded.url} alt={alt} style={{display:ready?undefined:'none'}} onLoad={e=>{if(e.currentTarget.naturalWidth*e.currentTarget.naturalHeight>64*1024*1024)setFailure('media-too-large');else setReady(true);}} onError={()=>setFailure('media-unavailable')}/>)}
  </span>;
}
const urlTransform = (url: string) => attachmentUrl.test(url) ? url : defaultUrlTransform(url);
const emptyAttachments: Attachment[] = [];
type RenderContext = { client?: Client; attachments: Attachment[]; streaming: boolean };
const RenderContext = createContext<RenderContext>({ attachments: emptyAttachments, streaming: false });
const components: Components = {
  img({ src, alt }) {
    const { client, attachments, streaming } = useContext(RenderContext);
    const local = typeof src === 'string' && attachmentUrl.exec(src);
    const attachment = local && attachments.find(item => item.id === local[1]);
    if (attachment && client) return <AttachmentImage client={client} attachment={attachment} alt={alt ?? attachment.name}/>;
    const remote = typeof src === 'string' && markdownWebUrl(src);
    const mediaUrl = remote ? remote.split('#',1)[0] : undefined;
    // Complete parsed image nodes can reuse local cache bytes during generation.
    // A cache miss waits until the message is committed before accessing HTTP.
    return mediaUrl && client ? <RemoteMedia key={mediaUrl} client={client} url={mediaUrl} originalUrl={remote || mediaUrl} alt={alt ?? ''} streaming={streaming}/> : <MediaStatus text={streaming ? "Waiting for media…" : "Media unavailable"} label={alt||undefined}/>;
  },

};
// Highlight only the newly arrived tail. A Range leaves the Markdown tree,
// selection and accessible text untouched, including concurrent replies.
function StreamCursor({text}:{text:string}) {
  const cursor=useRef<HTMLSpanElement>(null);
  const previous=useRef('');
  useLayoutEffect(()=>{
    const before=previous.current;
    previous.current=text;
    const root=cursor.current?.parentElement;
    if(!root || !CSS.highlights || !text.startsWith(before) ||
      matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    walker.currentNode=cursor.current!;
    const node=walker.previousNode();
    if(!node?.nodeValue?.trim())return;
    const range=new Range();
    const length=node.nodeValue.length;
    let start=Math.max(0,length-Math.min(42,text.length-before.length));
    if(start && /[\uDC00-\uDFFF]/.test(node.nodeValue[start]))start--;
    range.setStart(node,start);
    range.setEnd(node,length);
    const highlight=CSS.highlights.get('incoming')??new Highlight();
    highlight.add(range);
    CSS.highlights.set('incoming',highlight);
    const clear=()=>highlight.delete(range);
    const timer=setTimeout(clear,230);
    return ()=>{clearTimeout(timer);clear();};
  },[text]);
  return <span ref={cursor} className="reply-cursor" aria-hidden="true"/>;
}

export const MessageMarkdown = memo(function MessageMarkdown({ text, streaming = false, client, attachments = emptyAttachments }: { text: string; streaming?: boolean; client?: Client; attachments?: Attachment[] }) {
  const context = useMemo(() => ({ client, attachments, streaming }), [client, attachments, streaming]);
  const inline = useMemo(() => attachments.length ? inlineAttachmentIds(text) : new Set<string>(), [text, attachments]);
  return <RenderContext.Provider value={context}><Markdown className="message-markdown" text={text} completeOpenDelimiters client={client} rehypePlugins={roleplayPlugins} urlTransform={urlTransform} components={components}>
    {streaming && <StreamCursor text={text}/>}
    {client && attachments.length > 0 && <AttachmentList client={client} attachments={attachments} inlineIds={inline}/>}
  </Markdown></RenderContext.Provider>;
});
