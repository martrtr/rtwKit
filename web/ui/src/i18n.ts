import { useSyncExternalStore } from 'react';
import { getLocale, subscribeLocale } from '@rintawa/bridge';
import { commonMessages } from './locales/common.ts';
export { catalogFromRows } from './locales/table.ts';
import type { LocalizedMessage } from './locales/table.ts';

export type MessageCatalog = Readonly<Record<string, Readonly<Record<string, LocalizedMessage>>>>;
type Values = Readonly<Record<string, string | number>>;

/** Pass an extension-owned catalog to keep identically named messages independent. */
export function createTranslator(catalog: MessageCatalog) {
  return (english: string, values: Values = {}, locale: string = getLocale()): string => {
    const lookup = (messages: MessageCatalog, language: string) => {
      const entries = Object.hasOwn(messages, language) ? messages[language] : undefined;
      return entries && Object.hasOwn(entries, english) ? entries[english] : undefined;
    };
    const language = locale.split('-')[0];
    const localEntry = lookup(catalog, locale) ?? lookup(catalog, language) ?? lookup(commonMessages, locale) ?? lookup(commonMessages, language);
    const entry = localEntry ?? lookup(catalog, 'en') ?? lookup(commonMessages, 'en') ?? english;
    const pattern = typeof entry === 'string' ? entry
      : entry[new Intl.PluralRules(localEntry ? locale : 'en').select(Number(values.count))] ?? entry.other;
    return pattern.replace(/\{(\w+)\}/g, (placeholder, key: string) => {
      if (!Object.hasOwn(values, key)) return placeholder;
      const value = values[key];
      return typeof value === 'number' ? new Intl.NumberFormat(locale).format(value) : value;
    });
  };
}

export const t = createTranslator({});

export function useLocale(scope?: string | null): string {
  return useSyncExternalStore(subscribeLocale, () => getLocale(scope));
}
