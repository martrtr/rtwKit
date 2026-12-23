export const supportedLocales = ['en', 'ru', 'de', 'fr', 'es', 'pt-BR', 'zh-Hans', 'ja'] as const;
export type Locale = typeof supportedLocales[number];
type LocalePreference = Locale | null;
type LocaleSource = () => readonly string[];
const GLOBAL_KEY = 'rintawa.locale';
const WORLD_PREFIX = 'rintawa.locale.world.';
let source: LocaleSource = () => typeof navigator === 'undefined' ? ['en'] : navigator.languages?.length ? navigator.languages : [navigator.language || 'en'];
let presented: Locale | null = null;
let presentedPreference: LocalePreference = null;
let activeScope: string | null = null;
const listeners = new Set<() => void>();

export function normalizeLocale(value: string): Locale | null {
  const tag = value.toLowerCase().replaceAll('_', '-');
  if (tag === 'pt' || tag.startsWith('pt-')) return 'pt-BR';
  if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-Hans';
  const primary = tag.split('-')[0];
  return (supportedLocales as readonly string[]).includes(primary) ? primary as Locale : null;
}
function read(key: string): LocalePreference {
  try { const raw = localStorage.getItem(key); return raw ? normalizeLocale(raw) : null; }
  catch { return null; }
}
function changed(): void { for (const listener of listeners) listener(); }
export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener); return () => listeners.delete(listener);
}
/** A null preference follows the system language (global) or the global preference (World). */
export function getLocalePreference(worldId: string | null = null): LocalePreference {
  if (presented !== null) return presentedPreference;
  return read(worldId === null ? GLOBAL_KEY : WORLD_PREFIX + worldId);
}
export function getLocale(worldId?: string | null): Locale {
  if (presented !== null) return presented;
  const scope = worldId === undefined ? activeScope : worldId;
  const preference = (scope === null ? null : getLocalePreference(scope)) ?? getLocalePreference();
  if (preference !== null) return preference;
  try {
    for (const language of source()) {
      const supported = normalizeLocale(language);
      if (supported) return supported;
    }
  } catch { /* A native source can be temporarily unavailable. */ }
  return 'en';
}
/** The shell's system language can be supplied by a native wrapper later. */
export function setSystemLocaleSource(next: LocaleSource): void { source = next; changed(); }
export function setActiveLocaleScope(worldId: string | null): void { if (activeScope !== worldId) { activeScope = worldId; changed(); } }
export function setLocalePreference(worldId: string | null, locale: LocalePreference): void {
  const key = worldId === null ? GLOBAL_KEY : WORLD_PREFIX + worldId;
  if (locale === null) localStorage.removeItem(key); else localStorage.setItem(key, locale);
  changed();
}
/** Called only by a sandboxed panel after its parent sends its effective locale. */
export function setPresentedLocale(locale: Locale, preference: LocalePreference): void {
  if (presented === locale && presentedPreference === preference) return;
  presented = locale; presentedPreference = preference; changed();
}
export function clearPresentedLocale(): void { presented = null; presentedPreference = null; changed(); }
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === GLOBAL_KEY || event.key?.startsWith(WORLD_PREFIX)) changed();
  });
  window.addEventListener('languagechange', changed);
}
