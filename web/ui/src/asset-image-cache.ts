import { decodeBytes, type AssetRef } from '@rintawa/bridge';

export type AssetClient = { request(method: string, args: Record<string, unknown>): Promise<unknown> };
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
type Entry = { users: number; promise: Promise<string>; url?: string };
// The client is the authority boundary. Never share data between UI channels,
// even when their content-addressed references have the same digest.
const panels = new WeakMap<AssetClient, Map<string, Entry>>();
export function imageKey(reference: AssetRef): string { return `${reference.digest}/${reference.size}/${reference.mediaType}`; }
export function acquireImage(client: AssetClient, reference: AssetRef): { url: Promise<string>; release(): void } {
  let cache = panels.get(client);
  if (!cache) { cache = new Map(); panels.set(client, cache); }
  const key = imageKey(reference);
  let entry = cache.get(key);
  if (entry) entry.users++;
  else {
    const created: Entry = { users: 1, promise: Promise.resolve('') };
    created.promise = (async () => {
      const size = Number(reference.size);
      if (reference.mediaType !== 'image/png' || !Number.isSafeInteger(size) || size <= 0 || size > MAX_IMAGE_BYTES) throw Error('Invalid image');
      const handle = await client.request('asset-store.open-asset', { reference });
      const bytes = new Uint8Array(size); let offset = 0;
      try {
        while (created.users > 0) {
          const chunk = decodeBytes(await client.request('asset-store.read-asset', { handle, maximumBytes: 32768 }));
          if (!chunk.length) break;
          if (offset + chunk.length > size) throw Error('Invalid image size');
          bytes.set(chunk, offset); offset += chunk.length;
        }
        if (!created.users) throw new DOMException('Image no longer visible', 'AbortError');
        if (offset !== size) throw Error('Incomplete image');
      } finally { await client.request('asset-store.close-asset', { handle }); }
      if (!created.users) throw new DOMException('Image no longer visible', 'AbortError');
      created.url = URL.createObjectURL(new Blob([bytes], { type: reference.mediaType }));
      return created.url;
    })().catch(error => { if (cache!.get(key) === created) cache!.delete(key); throw error; });
    entry = created; cache.set(key, entry);
  }
  const lease = entry; let released = false;
  return { url: lease.promise, release() {
    if (released) return; released = true;
    if (--lease.users === 0) {
      if (cache!.get(key) === lease) cache!.delete(key);
      if (lease.url) URL.revokeObjectURL(lease.url);
    }
  } };
}
