import { getLocale, parseUniqueJson, type Client, type View } from '@rintawa/bridge';
export type ViewContribution = { id: string; label: string; translations?: Record<string, string>; order: number; view: View };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const encoder = new TextEncoder();
const validLabel = (label: unknown): label is string => typeof label === 'string' && !!label.trim() && encoder.encode(label).length <= 128;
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
export function contributionLabel(item: ViewContribution, locale: string = getLocale()): string {
  const translations = item.translations;
  if (!translations) return item.label;
  const language = locale.split('-')[0];
  if (Object.hasOwn(translations, locale)) return translations[locale];
  return Object.hasOwn(translations, language) ? translations[language] : item.label;
}
/** Consumers validate their own point. Only Native responder identity can select a view. */
export async function viewContributions(client: Client, point: string, labelKey: 'title' | 'label', signal?: AbortSignal): Promise<{ items: ViewContribution[]; rejected: number }> {
  const replies = await client.querySourced(point, encoder.encode('{"method":"describe"}'), signal);
  const views = await client.views(); let rejected = 0; const items: ViewContribution[] = [], duplicate = new Set<string>(), seen = new Set<string>();
  for (const reply of replies) {
    try {
      const data: unknown = parseUniqueJson(new TextDecoder('utf-8', { fatal: true }).decode(reply.payload));
      if (!object(data) || Object.keys(data).some(key => !['id', labelKey, 'translations', 'order', 'scope'].includes(key)) || (data.scope !== undefined && (typeof data.scope !== 'string' || !['global','world','all'].includes(data.scope))) || typeof data.id !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(data.id) || !validLabel(data[labelKey]) || typeof data.order !== 'number' || !Number.isInteger(data.order) || Math.abs(data.order) > 1000) { rejected++; continue; }
      const translations = readTranslations(data.translations);
      const candidates = views.filter(view => view.restoreKey.instanceId === reply.provider.instanceId && view.restoreKey.componentId === reply.provider.componentId && view.activation === reply.provider.activation);
      if (candidates.length !== 1) { rejected++; continue; }
      const view = candidates[0], id = `${view.id}/${data.id}`;
      if ((data.scope === 'global' && view.worldId !== null) || (data.scope === 'world' && view.worldId === null)) continue;
      if (seen.has(id)) { duplicate.add(id); rejected++; continue; } seen.add(id);
      items.push({ id, label: data[labelKey] as string, translations, order: data.order, view });
    } catch { rejected++; /* Malformed extension data cannot supply a route. */ }
  }
  return { items: items.filter(item => !duplicate.has(item.id)).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label) || a.id.localeCompare(b.id)), rejected };
}
