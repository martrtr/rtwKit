export type LocalizedMessage = string | (Partial<Record<Intl.LDMLPluralRule, string>> & { other: string });

/** English source, followed by native text in the fixed order below. */
type Row = readonly [string, string, string, string, string, string, string, string];
const languages = ['ru', 'de', 'fr', 'es', 'pt-BR', 'zh-Hans', 'ja'];
export function catalogFromRows(
  rows: readonly Row[],
  plurals: Readonly<Record<string, Readonly<Record<string, LocalizedMessage>>>> = {},
): Record<string, Record<string, LocalizedMessage>> {
  return {
    ...Object.fromEntries(languages.map((language, i) => [
      language, { ...Object.fromEntries(rows.map(row => [row[0], row[i + 1]])), ...plurals[language] },
    ])),
    en: { ...plurals.en },
  };
}
