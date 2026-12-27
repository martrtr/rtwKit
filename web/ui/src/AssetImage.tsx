import { useEffect, useState, type ReactNode } from 'react';
import { encodeBytes, type AssetRef } from '@rintawa/bridge';

import { previewImageProps } from './image-preview';
import { IMAGE_TYPES, MAX_PREVIEW_BYTES, acquireImage, imageKey, MAX_ASSET_BYTES, MAX_PREVIEW_PIXELS, type AssetClient } from './asset-image-cache';
export async function uploadAsset(client: AssetClient, file: File, progress?: (value: number) => void): Promise<AssetRef> {
  if (!file.size || file.size > MAX_ASSET_BYTES) throw Error('Choose a non-empty file up to 512 MiB.');
  const handle = await client.request('asset-store.begin-upload', { mediaType: file.type || 'application/octet-stream', name: null, expectedSize: String(file.size) });
  let finished = false;
  try {
    for (let offset = 0; offset < file.size; offset += 32768) {
      const bytes = new Uint8Array(await file.slice(offset, offset + 32768).arrayBuffer());
      await client.request('asset-store.append-upload', { handle, bytes: encodeBytes(bytes) });
      progress?.(Math.min(1, (offset + bytes.length) / file.size));
    }
    const reference = await client.request('asset-store.finish-upload', { handle }) as AssetRef;
    finished = true; return reference;
  } finally { if (!finished) await client.request('asset-store.cancel-upload', { handle }).catch(() => {}); }
}
export async function uploadImage(client: AssetClient, file: File): Promise<AssetRef> {
  if (!IMAGE_TYPES.includes(file.type) || !file.size || file.size > MAX_PREVIEW_BYTES) throw Error('Choose a PNG, JPEG, WebP, GIF or AVIF image up to 64 MiB.');
  const bitmap = await createImageBitmap(file).catch(()=>{throw Error('Cannot decode this image.')});
  try { if (bitmap.width * bitmap.height > MAX_PREVIEW_PIXELS) throw Error('Image dimensions exceed the preview limit.'); }
  finally { bitmap.close(); }
  return uploadAsset(client, file);
}
export function AssetImage({ client, reference, alt, className, fallback, loading, fit = "cover", viewable = true, onLoad, downloadName }: {
  client: AssetClient; reference: AssetRef | null | undefined; alt: string; className?: string; fallback?: ReactNode; loading?: ReactNode; fit?: "cover" | "contain"; onLoad?:(image:HTMLImageElement)=>void; viewable?: boolean; downloadName?: string;
}) {
  const [loaded, setLoaded] = useState<{key:string;client:AssetClient;url:string;blob:Blob}>();
  const [failure, setFailure] = useState<{key:string;client:AssetClient}>();
  const key = reference ? imageKey(reference) : '';
  useEffect(() => {
    setLoaded(undefined); setFailure(undefined);
    if (!reference) return;
    let active = true;
    const lease = acquireImage(client, reference);
    void Promise.all([lease.url,lease.blob]).then(([url,blob]) => { if(active)setLoaded({key,client,url,blob}); }, () => { if(active)setFailure({key,client}); });
    return () => { active=false;lease.release(); };
  }, [client,key]);
  const src=loaded?.key===key&&loaded.client===client?loaded.url:undefined;
  const failed=failure?.key===key&&failure.client===client;
  const fail=()=>{setLoaded(undefined);setFailure({key,client});};
  return src ? <img {...(viewable && reference && loaded ? previewImageProps(client,{blob:loaded.blob,reference,name:downloadName||alt||undefined}) : {})} src={src} alt={alt} className={className} style={{ objectFit: fit }} onLoad={event => { const image=event.currentTarget; if (image.naturalWidth * image.naturalHeight > MAX_PREVIEW_PIXELS) fail(); else onLoad?.(image); }} onError={fail} /> : <>{reference&&!failed ? loading??fallback : fallback}</>;
}
