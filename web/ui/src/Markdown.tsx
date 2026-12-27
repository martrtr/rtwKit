import { useId, useMemo, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Options, type Components } from 'react-markdown';
import type { Client } from '@rintawa/bridge';
import { markdownPlugins, remarkOpenDelimiters } from './markdown-syntax';
export { defaultUrlTransform, type Components } from 'react-markdown';

export function markdownWebUrl(value:string) {
  try {const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:undefined;} catch{return undefined;}
}

/** Shared syntax, safe links and styling. Owners supply authorized media and optional text mechanics. */
export function Markdown({text, completeOpenDelimiters=false, className='', remarkPlugins=[], rehypePlugins=[], children, client, components, urlTransform=defaultUrlTransform}: {
 text:string; completeOpenDelimiters?:boolean; className?:string; children?:ReactNode; client?:Pick<Client,'request'>|null;
 components?:Components; urlTransform?:Options['urlTransform']; remarkPlugins?:Options['remarkPlugins']; rehypePlugins?:Options['rehypePlugins'];
}) {
 const prefix=useId();
 const renderers=useMemo<Components>(()=>({
  img:({alt})=><span>{alt||'Image unavailable'}</span>,
  a:({href,children})=>{
   if(href?.startsWith('#'))return <a href={href}>{children}</a>;
   const url=href&&markdownWebUrl(href);
   return url&&client?<a href={url} onClick={event=>{event.preventDefault();void client.request('ui.open-link',{url}).catch(()=>{});}}>{children}</a>:<span>{children}</span>;
  },
  ...components,
 }),[client,components]);
 return <div data-rtw-part="text" className={`rtw-markdown ${className}`}><ReactMarkdown remarkPlugins={[...(completeOpenDelimiters?[remarkOpenDelimiters]:[]),...markdownPlugins,...(remarkPlugins??[])]} rehypePlugins={rehypePlugins} remarkRehypeOptions={{clobberPrefix:`rtw-${prefix}-`}} skipHtml urlTransform={urlTransform} components={renderers}>{text}</ReactMarkdown>{children}</div>;
}
