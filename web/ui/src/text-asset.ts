import { ASSET_READ_CHUNK_BYTES, BridgeError, decodeBytes, type AssetRef, type Client } from '@rintawa/bridge';

export async function readTextAsset(client: Pick<Client, 'request'>, reference: AssetRef, {
  mediaTypes, maximumBytes, signal,
}: { mediaTypes: readonly string[]; maximumBytes: number; signal?: AbortSignal }): Promise<string> {
  const size = Number(reference.size);
  if (!/^[1-9][0-9]*$/.test(reference.size) || !Number.isSafeInteger(size) ||
      !Number.isSafeInteger(maximumBytes) || size > maximumBytes || !mediaTypes.includes(reference.mediaType)) {
    throw new BridgeError('invalid-asset', 'not-started');
  }
  signal?.throwIfAborted();
  const handle = await client.request('asset-store.open-asset', { reference });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: string[] = [];
  try {
    for (let remaining = size; remaining > 0;) {
      signal?.throwIfAborted();
      const maximumBytes = Math.min(ASSET_READ_CHUNK_BYTES, remaining);
      const bytes = decodeBytes(await client.request('asset-store.read-asset', { handle, maximumBytes }));
      signal?.throwIfAborted();
      if (!bytes.length || bytes.length > maximumBytes) throw new BridgeError('invalid-asset');
      try { parts.push(decoder.decode(bytes, { stream: true })); }
      catch { throw new BridgeError('invalid-asset'); }
      remaining -= bytes.length;
    }
    try { parts.push(decoder.decode()); }
    catch { throw new BridgeError('invalid-asset'); }
  } finally { await client.request('asset-store.close-asset', { handle }).catch(() => {}); }
  signal?.throwIfAborted();
  return parts.join('');
}
