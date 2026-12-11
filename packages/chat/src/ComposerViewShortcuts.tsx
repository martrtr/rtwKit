import { t, useLocale } from './i18n.ts';
import { useEffect, useState } from 'react';
import { observeResource } from '@rintawa/domain';
import type { Client } from '@rintawa/bridge';
import { Notice, Button } from '@rintawa/ui';
import { contributionLabel, viewContributions, type ViewContribution } from '@rintawa/ui/contributions';
export function ComposerViewShortcuts({client}:{client:Client|null}) {
 useLocale();
 const [items,setItems]=useState<ViewContribution[]>([]),[error,setError]=useState('');
 useEffect(()=>{
  if(!client)return;
  const watch=observeResource({client,read:signal=>viewContributions(client,'rintawa/chat/composer-actions/v1','label',signal),
   apply:next=>{setItems(next.items);setError(next.rejected?'Some actions are invalid or ambiguous.':'');},
   failed:error=>setError(error instanceof Error?error.message:'Actions unavailable.')});
  return ()=>watch.close();
 },[client]);
 return <div className="composer-contributions">{items.map(item=><Button key={item.id} title={contributionLabel(item)} onClick={()=>void client?.openView(item.view).catch(error=>setError(error.message))}>{contributionLabel(item)}</Button>)}{error&&<Notice level="error" message={t(error)} />}</div>;
}
