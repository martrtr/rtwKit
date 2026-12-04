import { useEffect, useState, type ReactNode } from 'react';
import { encodeBytes, type AssetRef } from '@rintawa/bridge';

import { acquireImage, imageKey, MAX_IMAGE_BYTES, type AssetClient } from './asset-image-cache';
export async function uploadImage(client: AssetClient, file: File): Promise<AssetRef> {
  if (file.type !== 'image/png' || !file.size || file.size > MAX_IMAGE_BYTES) throw Error('Choose a PNG image up to 16 MiB.');
  const bitmap = await createImageBitmap(file); bitmap.close();
  const handle = await client.request('asset-store.begin-upload', { mediaType: file.type, name: null, expectedSize: String(file.size) });
  let finished = false;
  try {
    for (let offset = 0; offset < file.size; offset += 32768) {
      await client.request('asset-store.append-upload', { handle, bytes: encodeBytes(new Uint8Array(await file.slice(offset, offset + 32768).arrayBuffer())) });
    }
    const reference = await client.request('asset-store.finish-upload', { handle }) as AssetRef;
    finished = true; return reference;
  } finally { if (!finished) void client.request('asset-store.cancel-upload', { handle }).catch(() => {}); }
}
export function AssetImage({ client, reference, alt, className, fallback }: {
  client: AssetClient; reference: AssetRef | null | undefined; alt: string; className?: string; fallback?: ReactNode;
}) {
  const [loaded, setLoaded] = useState<{key:string;client:AssetClient;url:string}>();
  const key = reference ? imageKey(reference) : '';
  useEffect(() => {
    setLoaded(undefined);
    if (!reference) return;
    let active = true;
    const lease = acquireImage(client, reference);
    void lease.url.then(url => { if(active)setLoaded({key,client,url}); }, () => {});
    return () => { active=false;lease.release(); };
  }, [client,key]);
  const src=loaded?.key===key&&loaded.client===client?loaded.url:undefined;
  return src ? <img src={src} alt={alt} className={className} style={{ objectFit: 'cover' }} /> : <>{fallback}</>;
}
