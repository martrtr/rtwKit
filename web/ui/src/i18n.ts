import { useSyncExternalStore } from 'react';
import { getLocale, subscribeLocale } from '@rintawa/bridge';
import { messages } from './locales/index.ts';
import type { LocalizedMessage } from './locales/table.ts';

export type MessageCatalog = Readonly<Record<string, Readonly<Record<string, LocalizedMessage>>>>;
type Values = Readonly<Record<string, string | number>>;

/** Pass an extension-owned catalog to keep identically named messages independent. */
export function createTranslator(catalog: MessageCatalog) {
  return (english: string, values: Values = {}, locale: string = getLocale()): string => {
    const lookup = (language: string) => {
      const entries = Object.hasOwn(catalog, language) ? catalog[language] : undefined;
      return entries && Object.hasOwn(entries, english) ? entries[english] : undefined;
    };
    const localEntry = lookup(locale) ?? lookup(locale.split('-')[0]);
    const entry = localEntry ?? lookup('en') ?? english;
    const pattern = typeof entry === 'string' ? entry
      : entry[new Intl.PluralRules(localEntry ? locale : 'en').select(Number(values.count))] ?? entry.other;
    return pattern.replace(/\{(\w+)\}/g, (placeholder, key: string) => {
      if (!Object.hasOwn(values, key)) return placeholder;
      const value = values[key];
      return typeof value === 'number' ? new Intl.NumberFormat(locale).format(value) : value;
    });
  };
}

export const t = createTranslator(messages);

export function useLocale(scope?: string | null): string {
  return useSyncExternalStore(subscribeLocale, () => getLocale(scope));
}
