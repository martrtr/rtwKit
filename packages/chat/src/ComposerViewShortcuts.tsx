import { useState } from 'react';
import type { Client } from '@rintawa/bridge';
import { Notice, Button } from '@rintawa/ui';
import { contributionLabel, type ContextView } from '@rintawa/ui/contributions';
export function ComposerViewShortcuts({client,items}:{client:Client|null;items:ContextView[]}) {
 const [error,setError]=useState('');
 if(!client)return null;
 return <div className="composer-contributions">{items.map(item=><Button key={item.id} title={contributionLabel(item)} onClick={()=>void client.openView(item.view,{state:{action:item.action}}).catch(error=>setError(error.message))}>{contributionLabel(item)}</Button>)}{error&&<Notice level="error" message={error} />}</div>;
}
