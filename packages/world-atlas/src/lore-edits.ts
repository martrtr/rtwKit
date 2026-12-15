import {keywordPatch,modePatch,type LoreMode,type LoreSummary,type KeyField,type LoreEdit as Edit} from '@rintawa/ui/lore-index';

export type Summary=LoreSummary & {revision:string;hasContent:boolean};
type Patch={mode:LoreMode}|Partial<Record<KeyField,string[]>>;
export type {Edit};
type Planned={entry:{itemId:string;expectedRevision:string;patch?:Patch};next:Summary|null};

function plan(row:Summary,edit:Edit):Planned|null {
  const target={itemId:row.id,expectedRevision:row.revision};
  if(edit==='delete')return {entry:target,next:null};
  const next={...row,revision:String(BigInt(row.revision)+1n)};
  let patch:Patch;
  if('mode' in edit) {
    Object.assign(next,modePatch(edit.mode));
    if(next.enabled&&!row.hasContent)throw Error('Add text before enabling empty notes.');
    if(next.enabled===row.enabled&&next.constant===row.constant)return null;
    patch=edit;
  } else {
    const keys=keywordPatch(row,edit);
    if(!keys)return null;
    Object.assign(next,keys);
    patch=keys;
  }
  return {entry:{...target,patch},next};
}

// Preflight the entire selection. Leave room for command and property metadata
// in both the request and the owner's 64 KiB transaction.
export function planEdits(rows:Summary[],edit:Edit) {
  const batches:Planned[][]=[];
  let size=0;
  const encoder=new TextEncoder();
  for(const row of rows) {
    const change=plan(row,edit);
    if(!change)continue;
    const bytes=encoder.encode(JSON.stringify(change.next??change.entry)).length+512;
    if(bytes>64000)throw Error('message-too-large');
    if(!batches.length||batches.at(-1)!.length===64||size+bytes>64000) {
      batches.push([]);
      size=0;
    }
    batches.at(-1)!.push(change);
    size+=bytes;
  }
  return batches;
}
