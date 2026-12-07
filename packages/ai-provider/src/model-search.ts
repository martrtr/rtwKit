export type ModelChoice = { id: string; name?: string; ownedBy?: string; contextLength?: number };

const compact = new Intl.NumberFormat('en', {notation:'compact', maximumFractionDigits:1});
export const formatContext = (tokens: number) => `${compact.format(tokens)} context`;

export function searchModels(models: readonly ModelChoice[], query: string): ModelChoice[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [...models];
  const matches = models.filter(model => {
    const searchable = [model.id, model.name, model.ownedBy, model.contextLength, model.contextLength && formatContext(model.contextLength)].filter(Boolean).join(' ').toLowerCase();
    return terms.every(term => searchable.includes(term));
  });
  const exact = matches.findIndex(model => model.id.toLowerCase() === query.trim().toLowerCase());
  if (exact > 0) matches.unshift(...matches.splice(exact, 1));
  return matches;
}
