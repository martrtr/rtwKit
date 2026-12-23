import { t } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient } from '@rintawa/domain';
import { Button, readTextAsset } from '@rintawa/ui';

type Option = { id: string; text: AssetRef | null; groupOnly: boolean };
type Marker = { id:string; entryId:string; messageId:string };
async function readOptions(client: Client, reference: AssetRef, signal: AbortSignal): Promise<Option[]> {
  const parsed: unknown = JSON.parse(await readTextAsset(client, reference, {
    mediaTypes: ['application/json'], maximumBytes: 4 * 1024 * 1024, signal,
  }));
  if(!Array.isArray(parsed)||parsed.length>1024)throw Error('Invalid greeting list');
  return (parsed as Option[]).filter(o=>typeof o.id==='string'&&!o.groupOnly&&o.text?.mediaType==='text/plain'&&Number(o.text.size)>0&&Number(o.text.size)<=16384);
}
export function OpeningControls({client, conversationId, revision, entryId, messageId, disabled, onSelect}: {
 client:Client;conversationId:string;revision:string;entryId:string;messageId:string;disabled:boolean;onSelect:(id:string)=>void;
}) {
  const [selection,setSelection]=useState<{marker:Marker;options:Option[]}|null>(null);
  const cache=useRef<{client:Client;digest:string;options:Option[]} | undefined>(undefined);
  useEffect(()=>{
    const stop = new AbortController();
    setSelection(null);
    void (async()=>{
      const chat=new DomainClient(client,'rintawa/chat/v1');
      const {opening}=await chat.request<{opening:Marker|null}>('get-opening',{conversationId},stop.signal);
      if(!opening||opening.entryId!==entryId||opening.messageId!==messageId)return;
      const workflow=new DomainClient(client,'rintawa/roleplay/v2');
      const {profile}=await workflow.request<{profile:{openingsRef:AssetRef|null}}>('get-narrator', {}, stop.signal);
      const ref=profile.openingsRef;
      if(!ref)return;
      const options=cache.current?.client===client&&cache.current.digest===ref.digest?cache.current.options:await readOptions(client,ref,stop.signal);
      cache.current={client,digest:ref.digest,options};
      if(!stop.signal.aborted&&options.length>1&&options.some(o=>o.id===opening.id))setSelection({marker:opening,options});
    })().catch(()=>{});
    return()=>stop.abort();
  },[client,conversationId,revision,entryId,messageId]);
  if(!selection)return null;
  const index=selection.options.findIndex(o=>o.id===selection.marker.id);
  const select=(delta:number)=>onSelect(selection.options[(index+delta+selection.options.length)%selection.options.length].id);
  return <div className="opening-controls version-controls" aria-label={t('Choose first greeting')}>
    <Button aria-label={t('Previous greeting')} title={t('Previous greeting')} disabled={disabled} onClick={()=>select(-1)}>‹</Button>
    <span>{t('Greeting {index} / {count}', {index:index+1, count:selection.options.length})}</span>
    <Button aria-label={t('Next greeting')} title={t('Next greeting')} disabled={disabled} onClick={()=>select(1)}>›</Button>
  </div>;
}
