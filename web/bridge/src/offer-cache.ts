import type { View } from './index.ts';

export type Offer = Readonly<{ point: string; payload: string }>;
type Publication = { id: string; activation: string; offers: readonly Offer[] };

// RootBridge serializes catalog reads. A publication is immutable for one
// binding. A retirement between ui.list and ui.offers is an ordinary miss.
export class OfferCache {
  #live = new Map<string, Publication>();

  async read(views: (View & {hasOffers?: boolean})[], fetch: (ids: string[]) => Promise<unknown>) {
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
    return views.map(({hasOffers, ...view}) => {
      const row = hasOffers && next.get(view.id);
      return row && row.activation === view.activation ? {...view, offers: row.offers} : view;
    });
  }
}
