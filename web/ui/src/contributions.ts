import { indexOffers, orderedFacet, claimsAuthority } from './offers.ts';
import { getLocale, parseThemePreference, type Client, type View } from '@rintawa/bridge';
export const sectionIcons=['globe','grid','settings','bolt','world','diamond','notes','download','book','branch','chat','user','pin','heart','smile','lock','package','database','bot','palette','circleUserRound','terminal','usersRound','feather','slidersHorizontal'] as const;
type Localized={label:string;translations?:Record<string,string>};
export type Preset = Localized & {accent:string};
type Summary={keywords?:string[];profileLink?:boolean;summary?:Localized;featured?:boolean;presets?:Preset[]};
// Shell-owned headings only decode embedded image resources. Keep the text
// label usable even if an optional asset is invalid.
export function readTitleImage(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 16384) return undefined;
  return /^data:image\/(?:svg\+xml|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined;
}

export type ViewContribution = Summary & { titleImage?: string; localId?: string; tabId?: string; worldSource?:boolean; icon?: typeof sectionIcons[number]; id: string; label: string; translations?: Record<string, string>; order: number; view: View; characterRoles?: string[]; theme?:unknown; home?:boolean };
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
    if(!object(tab)||claimsAuthority(tab)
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
      if(!object(value)||(value.mode!==undefined&&value.mode!=='light'&&value.mode!=='dark'))throw new TypeError('Invalid preset');
      const color=(key:string)=>{
        const hex=value[key];
        if(typeof hex!=='string'||!/^#[a-fA-F0-9]{6}$/.test(hex))throw new TypeError('Invalid color');
        return hex;
      };
      for(const key of ['background','text','tint'])if(value[key]!==undefined)color(key);
      return {...localized(value),accent:color('accent')};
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
export function collectViews(bind: ReturnType<typeof indexOffers>, point: string, labelKey: 'title' | 'label') {
  const settings = point === 'rintawa/ui/settings/sections/v1';
  const system = point === 'rintawa/ui/system/sections/v1';
  const navigation = point === 'rintawa/ui/navigation/v1';
  const headings = navigation || point === 'rintawa/chat/scenes/v1';
  const themePoint = point === 'rintawa/ui/themes/v2';
  const {items: matches, rejected} = bind<ViewContribution[]>(point, (data, view) => {
    // Ignore unconsumed display hints. Known routing and disclosure fields
    // are never reinterpreted at a different contribution point.
    if (claimsAuthority(data)
      || (!settings && ['keywords','featured','presets','profileLink'].some(key => Object.hasOwn(data,key)))
      || (!settings && !system && data.summary !== undefined)
      || (!settings && !system && !navigation && data.icon !== undefined)
      || (!navigation && data.worldSource !== undefined)
      || (point !== characterViews && (data.tabs !== undefined || data.characterRoles !== undefined))
      || (!themePoint && (data.home !== undefined || data.theme !== undefined))
      || (data.scope !== undefined && !['global','world','all'].some(scope => data.scope === scope))
      || !validLabel(data[labelKey]) || typeof data.order !== 'number'
      || !Number.isInteger(data.order) || Math.abs(data.order) > 1000) throw new TypeError('Invalid view offer');
    if ((data.scope === 'global' && view.worldId !== null) || (data.scope === 'world' && view.worldId === null)) return null;
    const icon = sectionIcons.find(name => data.icon === name);
    if (data.icon !== undefined && !icon) throw new TypeError('Invalid view icon');
    if (data.worldSource !== undefined && (typeof data.worldSource !== 'boolean' || view.worldId !== null || !view.launchable))
      throw new TypeError('Invalid world source');
    if (themePoint && (view.worldId !== null || (data.home !== undefined && typeof data.home !== 'boolean')
      || (!data.home && data.theme === undefined) || (data.theme !== undefined && !parseThemePreference(data.theme))))
      throw new TypeError('Invalid theme');
    const translations = readTranslations(data.translations);
    const characterRoles = readCharacterRoles(data.characterRoles);
    const tabs = data.tabs === undefined ? undefined : detailTabs(data.tabs);
    if (tabs && characterRoles) throw new TypeError('Conflicting detail roles');
    const id = view.id + '/' + data.id;
    const titleImage = headings ? readTitleImage(data.titleImage) : undefined;
    if (tabs) return tabs.map(tab => ({...tab, view, id: JSON.stringify([id, tab.tabId])}));
    return [{
      id, view, label: data[labelKey] as string, translations, order: data.order, characterRoles,
      ...(titleImage ? {titleImage} : {}),
      ...(data.worldSource ? {worldSource:true} : {}), ...(settings || system ? overview(data) : {}),
      ...(icon ? {icon} : {}), ...(themePoint ? {theme:data.theme, home:data.home === true} : {}),
    }];
  });
  // Equal order keeps the deterministic binding order, independent of locale and activation.
  const items = matches.flatMap(match => match.value.map(row => ({
    ...row, localId: match.localId, key: row.tabId ? JSON.stringify([match.key, row.tabId]) : match.key,
  })));
  return {items: items.sort((a,b) => a.order - b.order), rejected};
}

export function themeChoices(bind: ReturnType<typeof indexOffers>) {
  const {items} = collectViews(bind, 'rintawa/ui/themes/v2', 'title');
  // A change from inert tokens to an executable Home needs a fresh choice.
  return items.map(item => ({...item, key: (item.home ? 'home:' : 'style:') + item.key}));
}

export function viewFacet(scope: string | null, point: string, label: 'title' | 'label') {
  return orderedFacet(scope, point, bind => collectViews(bind, point, label));
}

export function contextFacet(scope: string | null, context: string) {
  return orderedFacet(scope, 'rintawa/ui/context-views/v1', bind => collectContextViews(bind, context));
}

export async function viewContributions(client: Client, point: string, labelKey: 'title' | 'label', signal?: AbortSignal) {
  signal?.throwIfAborted();
  const views = await client.views();
  signal?.throwIfAborted();
  return collectViews(indexOffers(views, client.worldId), point, labelKey);
}

export type ContextView = ViewContribution & {action: string};

/** Only match an input schema. The owner supplies the actual state on selection. */
export async function contextViews(client: Client, context: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const bind = indexOffers(await client.views(), client.worldId);
  signal?.throwIfAborted();
  return collectContextViews(bind, context);
}
export function collectContextViews(bind: ReturnType<typeof indexOffers>, context: string) {
  const {items, rejected} = bind('rintawa/ui/context-views/v1', (data, view): ContextView | null => {
    if (data.context !== context) return null;
    if (claimsAuthority(data)
      || typeof data.order !== 'number' || !Number.isInteger(data.order) || Math.abs(data.order) > 1000)
      throw new TypeError('Invalid context view');
    return {...localized(data), order:data.order, view, action:data.id, id:view.id + '/' + data.id};
  });
  return {items:items.map(match => match.value).sort((a,b) => a.order - b.order), rejected};
}
