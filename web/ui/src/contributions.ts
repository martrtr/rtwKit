import { getLocale, parseUniqueJson, type Client, type View } from '@rintawa/bridge';
export const sectionIcons=['globe','grid','settings','bolt','world','diamond','notes','download','book','branch','chat','user','pin','heart','smile','lock','package','database','bot','palette','circleUserRound','terminal','usersRound','feather','slidersHorizontal'] as const;
type Localized={label:string;translations?:Record<string,string>};
export type Preset = Localized & {mode:'light'|'dark';accent:string;background:string;text:string;tint:string};
type Summary={keywords?:string[];profileLink?:boolean;summary?:Localized;featured?:boolean;presets?:Preset[]};
export type ViewContribution = Summary & { tabId?: string; worldSource?:boolean; icon?: typeof sectionIcons[number]; id: string; label: string; translations?: Record<string, string>; order: number; view: View; characterRoles?: string[]; theme?:unknown };
const characterViews = 'rintawa/character/detail-views/v1';
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const encoder = new TextEncoder();
const validLabel = (label: unknown): label is string => typeof label === 'string' && !!label.trim() && encoder.encode(label).length <= 128;
export function isCustomCharacterRole(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 96
    && /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(value);
}
function readCharacterRoles(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 32 || new Set(value).size !== value.length
    || !value.every(role => role === 'player' || role === 'narrator' || role === 'npc' || isCustomCharacterRole(role))) {
    throw new TypeError('Invalid character roles');
  }
  return value;
}
function readTranslations(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!object(value) || Object.keys(value).length > 32) throw new TypeError('Invalid label translations');
  const entries = new Map<string, string>();
  for (const [locale, label] of Object.entries(value)) {
    const canonical = locale.length <= 35 ? Intl.getCanonicalLocales(locale)[0] : undefined;
    if (!canonical || entries.has(canonical) || !validLabel(label)) throw new TypeError('Invalid label translation');
    entries.set(canonical, label);
  }
  return Object.fromEntries(entries);
}
function localized(value:unknown):Localized {
  if(!object(value)||!validLabel(value.label)) throw new TypeError('Invalid label');
  return {label:value.label,translations:readTranslations(value.translations)};
}
function detailTabs(value:unknown) {
  if(!Array.isArray(value)||!value.length)throw new TypeError('Invalid detail tabs');
  const ids=new Set<string>();
  return value.map(tab=>{
    if(!object(tab)||Object.keys(tab).some(key=>!['id','order','label','translations','characterRoles'].includes(key))
      ||typeof tab.id!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(tab.id)||ids.has(tab.id)
      ||typeof tab.order!=='number'||!Number.isInteger(tab.order)||Math.abs(tab.order)>1000)throw new TypeError('Invalid detail tab');
    ids.add(tab.id);
    return {...localized(tab),tabId:tab.id,order:tab.order,characterRoles:readCharacterRoles(tab.characterRoles)};
  });
}
function overview(data:Record<string,unknown>):Summary{
  const result:Summary={};
  if(data.keywords!==undefined){
    if(!Array.isArray(data.keywords)||data.keywords.length>128||!data.keywords.every(validLabel))
      throw new TypeError('Invalid settings keywords');
    result.keywords=data.keywords;
  }
  if(data.profileLink!==undefined){
    if(typeof data.profileLink!=='boolean')throw new TypeError('Invalid profile link');
    result.profileLink=data.profileLink;
  }
  if(data.summary!==undefined)result.summary=localized(data.summary);
  if(data.featured!==undefined){
    if(typeof data.featured!=='boolean')throw new TypeError('Invalid featured flag');
    result.featured=data.featured;
  }
  if(data.presets!==undefined){
    if(!Array.isArray(data.presets)||data.presets.length>8)throw new TypeError('Invalid preset count');
    result.presets=data.presets.map(value=>{
      if(!object(value)||(value.mode!=='light'&&value.mode!=='dark'))throw new TypeError('Invalid preset');
      const color=(key:string)=>{
        const hex=value[key];
        if(typeof hex!=='string'||!/^#[a-fA-F0-9]{6}$/.test(hex))throw new TypeError('Invalid color');
        return hex;
      };
      return {...localized(value),mode:value.mode,background:color('background'),text:color('text'),accent:color('accent'),tint:color('tint')};
    });
  }
  return result;
}
export function contributionLabel(item: Localized, locale: string = getLocale()): string {
  const translations = item.translations;
  if (!translations) return item.label;
  const language = locale.split('-')[0];
  if (Object.hasOwn(translations, locale)) return translations[locale];
  return Object.hasOwn(translations, language) ? translations[language] : item.label;
}
// Search only public descriptions of the currently available views. No editor
// is mounted and no saved preferences or credentials are read for indexing.
export function searchTerms(query: string) {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е');
  const words = normalize(query).trim().split(/\s+/);
  return (values: string[]) => {
    const text = normalize(values.join(' '));
    return words.every(word => text.includes(word));
  };
}
export function contributionMatches(query: string, locale: string = getLocale()) {
  const matches = searchTerms(query);
  const names = (item: Localized) => [item.label, contributionLabel(item, locale)];
  return (item: ViewContribution) => matches([
    ...names(item), ...(item.summary ? names(item.summary) : []),
    ...(item.presets ?? []).flatMap(names), ...(item.keywords ?? []),
  ]);
}
/** Consumers validate their own point. Only Native responder identity can select a view. */
export async function viewContributions(client: Client, point: string, labelKey: 'title' | 'label', signal?: AbortSignal, catalog?: View[]): Promise<{ items: ViewContribution[]; rejected: number }> {
  const replies = await client.querySourced(point, encoder.encode('{"method":"describe"}'), signal);
  const views = catalog ?? await client.views(); let rejected = 0; const items: ViewContribution[] = [], duplicate = new Set<string>(), seen = new Set<string>();
  const tabOwners = new Map<string,string>();
  const fields = ['id', labelKey, 'translations', 'order', 'scope'];
  const settings=point==='rintawa/ui/settings/sections/v1';
  const system=point==='rintawa/ui/system/sections/v1';
  if(settings||system)fields.push('icon','summary');
  if(settings)fields.push('keywords','featured','presets','profileLink');
  if (point === 'rintawa/ui/navigation/v1') fields.push('icon','worldSource');
  if (point === characterViews) fields.push('characterRoles','tabs');
  if (point === 'rintawa/ui/themes/v1') fields.push('theme');
  for (const reply of replies) {
    try {
      const data: unknown = parseUniqueJson(new TextDecoder('utf-8', { fatal: true }).decode(reply.payload));
      if (!object(data) || Object.keys(data).some(key => !fields.includes(key)) || (data.scope !== undefined && (typeof data.scope !== 'string' || !['global','world','all'].includes(data.scope))) || typeof data.id !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(data.id) || !validLabel(data[labelKey]) || typeof data.order !== 'number' || !Number.isInteger(data.order) || Math.abs(data.order) > 1000) { rejected++; continue; }
      const icon=sectionIcons.find(name=>data.icon===name);
      if(data.icon!==undefined&&!icon){rejected++;continue}
      const translations = readTranslations(data.translations);
      const characterRoles = readCharacterRoles(data.characterRoles);
      const candidates = views.filter(view => view.restoreKey.instanceId === reply.provider.instanceId && view.restoreKey.componentId === reply.provider.componentId && view.activation === reply.provider.activation);
      if (candidates.length !== 1) { rejected++; continue; }
      const view = candidates[0], id = `${view.id}/${data.id}`;
      if ((data.scope === 'global' && view.worldId !== null) || (data.scope === 'world' && view.worldId === null)) continue;
      if(data.worldSource!==undefined&&(typeof data.worldSource!=='boolean'||view.worldId!==null||!view.launchable)){rejected++;continue;}
      const tabs = data.tabs === undefined ? undefined : detailTabs(data.tabs);
      if (tabs && characterRoles) { rejected++; continue; }
      if (seen.has(id)) { duplicate.add(id); rejected++; continue; } seen.add(id);
      if(tabs){
        for(const tab of tabs){
          const key=JSON.stringify([id,tab.tabId]);
          tabOwners.set(key,id);
          items.push({...tab,view,id:key});
        }
        continue;
      }
      items.push({ id, ...(data.worldSource?{worldSource:true}:{}), ...(settings||system?overview(data):{}), ...(icon?{icon}:{}), label: data[labelKey] as string, translations, order: data.order, view, characterRoles, ...(data.theme===undefined?{}:{theme:data.theme}) });
    } catch { rejected++; /* Malformed extension data cannot supply a route. */ }
  }
  return { items: items.filter(item => !duplicate.has(tabOwners.get(item.id)??item.id)).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label) || a.id.localeCompare(b.id)), rejected };
}
