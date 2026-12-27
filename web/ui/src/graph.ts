import type { Caller, Client } from '@rintawa/bridge';

type Pair = [number, number];
type GraphClient = Pick<Client, 'request' | 'queryPeer'>;
export type GraphGeometry = {
  width: number; height: number; radii: number[];
  edges: Pair[]; fixed?: number;
};

/** A graph provider sees indexed geometry only. Request once per geometry
 * change. Input, camera, interpolation and the fallback stay local. */
export async function graphTargets(client: GraphClient, geometry: GraphGeometry, signal: AbortSignal): Promise<Pair[] | null> {
  const {width, height, radii, edges, fixed} = geometry;
  const index = (i: number) => Number.isInteger(i) && i >= 0 && i < radii.length;
  if (signal.aborted || !radii.length || ![width,height].every(n => Number.isFinite(n) && n > 0)
    || !radii.every(r => Number.isFinite(r) && r >= 0) || (fixed !== undefined && !index(fixed))
    || !edges.every(([a,b]) => index(a) && index(b))) return null;
  try {
    const selected = await client.request('runtime-context.selected-providers', {id:'rintawa.graph.layout', version:1}) as Caller[];
    if (signal.aborted || selected.length !== 1) return null;
    const bytes = new TextEncoder().encode(JSON.stringify({
      width, height, radii, edges: edges.map(([a,b]) => [a,b]), fixed,
    }));
    if (bytes.length > 65536) return null;
    const replies = await client.queryPeer('rintawa/graph/layout/v1', bytes, selected[0], signal);
    if (signal.aborted || replies.length !== 1) return null;
    const pairs = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(replies[0]));
    const bound = 4 * Math.max(width, height);
    if (!Array.isArray(pairs) || pairs.length !== radii.length ||
        !pairs.every(p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && Math.abs(n) <= bound)) ||
        (fixed !== undefined && (pairs[fixed][0] !== 0 || pairs[fixed][1] !== 0))) return null;
    return pairs;
  } catch {
    // Optional service absent, retired, over budget or incompatible.
    return null;
  }
}
