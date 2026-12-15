import type {AssetRef} from '@rintawa/bridge';

export type Lore = {
  id:string; name:string; content:AssetRef|null; enabled:boolean;
  keys:string[]; secondaryKeys:string[]; constant:boolean; selective:boolean; caseSensitive:boolean;
};

export type LoreRecord = Lore & {
  priority:number; order:number; position:'before-character'|'after-character';
  scanDepth:number; tokenBudget:number;
};

export function newLore(id:string):LoreRecord {
  return {id,name:'',content:null,keys:[],secondaryKeys:[],enabled:false,constant:false,
    selective:false,caseSensitive:false,priority:0,order:0,position:'after-character',scanDepth:4,tokenBudget:8192};
}

export type LoreSummary = Omit<Lore,'content'>;

export const groups = ['All entries','Always active','By keyword','No keywords','Missing required keywords','Disabled'] as const;
export type Group = typeof groups[number];

export function loreError(row:Lore, text?:string) {
  const size = text===undefined ? Number(row.content?.size??0) : new TextEncoder().encode(text).length;
  if (size>65536) return 'Lore text exceeds 64 KiB.';
  if (row.enabled && !size) return 'Add text or disable this entry.';
  return '';
}

export function activation(row:LoreSummary): Group {
  if (!row.enabled) return 'Disabled';
  if (row.constant) return 'Always active';
  if (!row.keys.length && !row.secondaryKeys.length) return 'No keywords';
  if (!row.keys.length || (row.selective && !row.secondaryKeys.length)) return 'Missing required keywords';
  return 'By keyword';
}

export function filterLore(rows:LoreSummary[], query:string, group:Group) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return rows.flatMap((row,index)=>{
    if (group !== 'All entries' && group !== activation(row)) return [];
    if (!terms[0]) return [index];
    const haystack = [index+1, row.name, ...row.keys, ...row.secondaryKeys].join(' ').toLowerCase();
    return terms.every(term=>haystack.includes(term)) ? [index] : [];
  });
}

export const modes={disabled:'Disabled',keyword:'By keyword',always:'Always active'} as const;
export type LoreMode=keyof typeof modes;
export function modeOf(row:Pick<Lore,'enabled'|'constant'>):LoreMode {
  return !row.enabled?'disabled':row.constant?'always':'keyword';
}
export function nextMode(row:LoreSummary):LoreMode {
  return !row.enabled?'keyword':row.constant?'disabled':'always';
}
export function modePatch(mode:LoreMode) {
  return {enabled:mode!=='disabled',constant:mode==='always'};
}

export function toggleRange(selected:ReadonlySet<string>, matches:string[], id:string, anchor?:string) {
  const next=new Set(selected);
  const a=anchor?matches.indexOf(anchor):-1, b=matches.indexOf(id);
  const range=a<0||b<0?[id]:matches.slice(Math.min(a,b),Math.max(a,b)+1);
  for(const target of range) {
    if(selected.has(id))next.delete(target);
    else next.add(target);
  }
  return next;
}


export type KeyField='keys'|'secondaryKeys';
export type KeywordEdit={field:KeyField;action:'add'|'remove'|'replace';values:string[]};
export type LoreEdit=KeywordEdit|{mode:LoreMode}|'delete';

export function keywordPatch(row:LoreSummary,{field,action,values}:KeywordEdit):Partial<Pick<Lore,KeyField>>|null {
  const unique=[...new Set(values)];
  const old=row[field];
  const keys=action==='replace'?unique:action==='remove'?old.filter(key=>!unique.includes(key)):
    [...old,...unique.filter(key=>!old.includes(key))];
  if(keys.length>32)throw Error('A note can have up to 32 keywords per list.');
  if(keys.length===old.length&&keys.every((key,index)=>key===old[index]))return null;
  return {[field]:keys};
}
