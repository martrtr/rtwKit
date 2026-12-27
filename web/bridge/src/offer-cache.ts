import type { Client, View } from './index.ts';

export type Offer = Readonly<{ point: string; payload: string }>;
type Publication = { id: string; activation: string; offers: readonly Offer[] };

type ListedView = View & {hasOffers?: boolean; navigation?: string | null};
const navigation = 'rintawa/ui/navigation/v1';
const sections = 'rintawa/ui/settings/sections/v1';
const describe = new TextEncoder().encode('{"method":"describe"}');

// A web-bundle@2 endpoint may publish live v1 descriptions without a catalog
// index. Only the owning scope can query them. General gets world navigation
// directly from the runtime, never by querying on behalf of a World.
export async function describeViews(client: Pick<Client, 'worldId' | 'querySourced'>, views: ListedView[]): Promise<View[]> {
  const scope = client.worldId;
  const points = scope === null
    ? [navigation, sections, 'rintawa/ui/setup/steps/v1', 'rintawa/ui/system/sections/v1']
    : [sections, 'rintawa/chat/scenes/v1', 'rintawa/character/detail-views/v1'];
  const decoder = new TextDecoder('utf-8', {fatal:true});
  const rows = await Promise.all(points.map(async point => {
    const replies = await client.querySourced(point, describe);
    return {point, replies};
  }));
  return views.map(({hasOffers, navigation: nav, ...view}) => {
    if (view.worldId !== view.restoreKey.worldId) return view;
    const offers: Offer[] = [];
    if (view.worldId !== null && typeof nav === 'string') offers.push({point:navigation, payload:nav});
    if (view.worldId === scope) {
      for (const {point, replies} of rows) {
        const matches = replies.filter(({provider}) => provider.activation === view.activation
          && provider.instanceId === view.restoreKey.instanceId && provider.componentId === view.restoreKey.componentId);
        if (matches.length !== 1 || matches[0].payload.length > 16384) continue;
        try { offers.push({point, payload:decoder.decode(matches[0].payload)}); }
        catch { /* A malformed optional publisher cannot break other views. */ }
      }
    }
    // Leave unindexed world references identifiable to their own scoped client.
    return view.worldId !== scope ? {...view, navigation:nav, offers} : {...view, offers};
  });
}

// RootBridge serializes catalog reads. A publication is immutable for one
// binding. A retirement between ui.list and ui.offers is an ordinary miss.
export class OfferCache {
  #live = new Map<string, Publication>();

  async read(views: ListedView[], fetch: (ids: string[]) => Promise<unknown>) {
    const next = new Map<string, Publication>();
    const pending: View[] = [];
    for (const view of views) {
      if (!view.hasOffers) continue;
      const cached = this.#live.get(view.id);
      if (cached?.activation === view.activation) next.set(view.id, cached);
      else pending.push(view);
    }
    for (let start = 0; start < pending.length; start += 32) {
      const batch = pending.slice(start, start + 32);
      const rows = await fetch(batch.map(view => view.id)) as Publication[];
      const byId = new Map(rows.map(row => [row.id, row]));
      for (const view of batch) {
        const row = byId.get(view.id);
        if (row?.activation !== view.activation) continue;
        const offers = Object.freeze(row.offers.map(offer => Object.freeze(offer)));
        next.set(view.id, {id: view.id, activation: view.activation, offers});
      }
    }
    this.#live = next;
    return views.map(({hasOffers, navigation, ...view}) => {
      const row = hasOffers && next.get(view.id);
      return row && row.activation === view.activation ? {...view, offers: row.offers} : view;
    });
  }
}
