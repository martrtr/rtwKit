import { parseUniqueJson, type View } from '@rintawa/bridge';

export type Binding<T> = {
  /** Stable user choice, never an action target. */
  key: string;
  localId: string;
  view: View;
  value: T;
};
type Entry = {view: View; payload: string; owner: string};
type Payload = Record<string, unknown> & {id: string};

// Only the runtime can identify or route a built-in description. Extra
// display metadata is projected away by each consumer, never spread into UI.
const reserved = ['instanceId','componentId','activation','worldId','restoreKey','viewId',
  'principal','provider','owner','permissions','grants','html','__proto__'];
export function claimsAuthority(data: Record<string, unknown>) {
  return reserved.some(key => Object.hasOwn(data, key));
}

/** Index only the explicitly requested scope. No mount, broadcast or package lookup. */
export function indexOffers(views: readonly View[], worldId: string | null) {
  const points = new Map<string, Entry[]>();
  const owners = new Map<string, View | null>();
  for (const view of views) {
    if (view.worldId !== worldId || view.restoreKey.worldId !== worldId) continue;
    const owner = JSON.stringify([worldId, view.restoreKey.instanceId, view.restoreKey.componentId]);
    owners.set(owner, owners.has(owner) ? null : view);
    for (const offer of view.offers ?? []) {
      const entries = points.get(offer.point) ?? [];
      entries.push({view, payload: offer.payload, owner});
      points.set(offer.point, entries);
    }
  }

  return function bind<T>(point: string, decode: (data: Payload, view: View) => T | null) {
    const results = new Map<string, Binding<T> | null>();
    let rejected = 0;
    for (const {view, payload, owner} of points.get(point) ?? []) {
      if (!owners.get(owner)) { rejected++; continue; }
      try {
        const data = parseUniqueJson(payload) as Payload;
        if (!data || typeof data.id !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(data.id)) {
          rejected++;
          continue;
        }
        const localId = data.id;
        const key = JSON.stringify([owner, point, localId]);
        if (results.has(key)) {
          results.set(key, null);
          rejected++;
          continue;
        }
        results.set(key, null);
        const value = decode(data, view);
        if (value !== null) results.set(key, {key, localId, view, value});
      } catch { rejected++; }
    }
    const items = [...results.values()].filter((x): x is Binding<T> => x !== null);
    items.sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    return {items, rejected};
  };
}

/** Exclusive consumers never silently switch to a different provider. */
export function selectOffer<T extends {key:string}>(items: readonly T[], choice?: string): T | null {
  const matches = choice === undefined ? items : items.filter(item => item.key === choice);
  return matches.length === 1 ? matches[0] : null;
}

export type OfferIndex = ReturnType<typeof indexOffers>;
type Part<T> = { view: View; value: T };
function samePart(a: View, b: View) {
  return a.id === b.id && a.activation === b.activation && a.launchable === b.launchable &&
    a.title === b.title && a.icon?.bytes === b.icon?.bytes && a.icon?.media === b.icon?.media &&
    a.icon?.rendering === b.icon?.rendering &&
    a.provides?.length === b.provides?.length && (a.provides ?? []).every((p,i) => {
      const q = b.provides[i];
      return p.id === q.id && p.version === q.version && p.selected === q.selected;
    }) && a.offers!.length === b.offers!.length &&
    a.offers!.every((offer,i) => offer.payload === b.offers![i].payload);
}

/**
 * A plan belongs to one consumer and one scope. Project each producer once,
 * then combine its typed output in stable owner order. Keep only live entries.
 * Both functions must be pure and treat inputs/results as immutable snapshots.
 */
export function compileFacet<T, R>(
  worldId: string | null,
  point: string,
  project: (bind: OfferIndex, view: View) => T,
  combine: (values: readonly T[], rejected: number) => R,
) {
  let previous = new Map<string, Part<T>>();
  let result: { value: R; rejected: number } | undefined;
  return (views: readonly View[]): R => {
    const owners = new Map<string, View | null>();
    let rejected = 0;
    for (const view of views) {
      if (view.worldId !== worldId || view.restoreKey.worldId !== worldId) continue;
      const owner = JSON.stringify([worldId, view.restoreKey.instanceId, view.restoreKey.componentId]);
      if (owners.has(owner)) {
        // Even an empty duplicate invalidates the original owner's offers.
        for (const row of [owners.get(owner), view]) {
          for (const entry of row?.offers ?? []) if (entry.point === point) rejected++;
        }
        owners.set(owner, null);
      } else owners.set(owner, view);
    }
    const next = new Map<string, Part<T>>();
    let changed = false;
    for (const [owner, view] of owners) {
      if (!view) continue;
      const offers = view.offers?.filter(entry => entry.point === point);
      if (!offers?.length) continue;
      // A facet may only observe its own declarations. Include activation, selected
      // contracts and presentation metadata even when the payload is unchanged.
      const scoped = {...view, offers};
      const cached = previous.get(owner);
      if (cached && samePart(cached.view, scoped)) next.set(owner, cached);
      else {
        next.set(owner, {view: scoped, value: project(indexOffers([scoped], worldId), scoped)});
        changed = true;
      }
    }
    if (!changed && previous.size === next.size && result?.rejected === rejected) return result.value;
    const values = [...next.keys()].sort().map(owner => next.get(owner)!.value);
    const value = combine(values, rejected);
    previous = next;
    result = {value, rejected};
    return value;
  };
}

/** Ordered additive contributions. A different merge policy can use compileFacet directly. */
export function orderedFacet<T extends { order: number }>(
  worldId: string | null, point: string,
  read: (bind: OfferIndex) => {items: T[]; rejected: number},
) {
  return compileFacet(worldId, point, read, (parts, rejected) => ({
    items: parts.flatMap(part => part.items).sort((a, b) => a.order - b.order),
    rejected: parts.reduce((count, part) => count + part.rejected, rejected),
  }));
}
