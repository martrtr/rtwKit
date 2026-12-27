import { ASSET_READ_CHUNK_BYTES, decodeBytes, type AssetRef } from '@rintawa/bridge';

export { MAX_ASSET_BYTES } from '@rintawa/bridge';
export type AssetClient = { request(method: string, args: Record<string, unknown>): Promise<unknown> };
// Persisted originals can be much larger than a sensible automatic preview.
export const IMAGE_TYPES = ['image/png','image/jpeg','image/webp','image/gif','image/avif'];
export const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;
export const MAX_PREVIEW_PIXELS = 64 * 1024 * 1024;
type Entry = { users: number; promise: Promise<string>; url?: string; blob?: Blob };
// The client is the authority boundary. Never share data between UI channels,
// even when their content-addressed references have the same digest.
const panels = new WeakMap<AssetClient, Map<string, Entry>>();
export function imageKey(reference: AssetRef): string { return `${reference.digest}/${reference.size}/${reference.mediaType}`; }
export function acquireImage(client: AssetClient, reference: AssetRef): { url: Promise<string>; blob: Promise<Blob>; release(): void } {
  let cache = panels.get(client);
  if (!cache) { cache = new Map(); panels.set(client, cache); }
  const key = imageKey(reference);
  let entry = cache.get(key);
  if (entry) entry.users++;
  else {
    const created: Entry = { users: 1, promise: Promise.resolve('') };
    created.promise = (async () => {
      const size = Number(reference.size);
      if (!IMAGE_TYPES.includes(reference.mediaType) || !Number.isSafeInteger(size) || size <= 0 || size > MAX_PREVIEW_BYTES) throw Error('Invalid image');
      const handle = await client.request('asset-store.open-asset', { reference });
      const chunks: Uint8Array<ArrayBuffer>[] = []; let offset = 0;
      try {
        while (created.users > 0 && offset < size) {
          const chunk = decodeBytes(await client.request('asset-store.read-asset', { handle, maximumBytes: Math.min(ASSET_READ_CHUNK_BYTES, size - offset) }));
          if (!chunk.length) break;
          if (offset + chunk.length > size) throw Error('Invalid image size');
          chunks.push(chunk); offset += chunk.length;
        }
        if (!created.users) throw new DOMException('Image no longer visible', 'AbortError');
        if (offset !== size) throw Error('Incomplete image');
      } finally { await client.request('asset-store.close-asset', { handle }); }
      if (!created.users) throw new DOMException('Image no longer visible', 'AbortError');
      created.blob = new Blob(chunks, { type: reference.mediaType });
      created.url = URL.createObjectURL(created.blob);
      return created.url;
    })().catch(error => { if (cache!.get(key) === created) cache!.delete(key); throw error; });
    entry = created; cache.set(key, entry);
  }
  const lease = entry; let released = false;
  return { url: lease.promise, get blob() { return lease.promise.then(() => lease.blob!); }, release() {
    if (released) return; released = true;
    if (--lease.users === 0) {
      if (cache!.get(key) === lease) cache!.delete(key);
      if (lease.url) URL.revokeObjectURL(lease.url);
    }
  } };
}
