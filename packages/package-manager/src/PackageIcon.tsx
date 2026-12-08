import { useEffect, useRef, useState } from 'react';
import type { AssetRef, Client } from '@rintawa/bridge';
import type { DomainClient } from '@rintawa/domain';
import { Icon, previewImageProps } from '@rintawa/ui';

type Presentation = { reference: AssetRef; rendering: 'auto' | 'pixelated' } | null;
// Share pending metadata reads across the row and details view, for this client only.
const caches = new WeakMap<DomainClient, Map<string, Promise<Presentation>>>();
function presentation(domain: DomainClient, digest: string) {
  let cache = caches.get(domain);
  if (!cache) { cache = new Map(); caches.set(domain, cache); }
  let result = cache.get(digest);
  if (!result) {
    result = domain.request<Presentation>('presentation', { digest }).catch(() => {
      cache!.delete(digest); return null;
    });
    cache.set(digest, result);
  }
  return result;
}
export function PackageIcon({ digest, template, size, client, domain, previewName }: {
  digest: string; template: boolean; size: number; client: Client | null; domain: DomainClient | null; previewName?:string;
}) {
  const container = useRef<HTMLSpanElement>(null);
  const [image, setImage] = useState<{ digest: string; url: string; blob:Blob; reference:AssetRef; rendering: 'auto' | 'pixelated'; revoke: () => void } | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    });
    if (container.current) observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !client || !domain) return;
    let disposed = false;
    let revoke: (() => void) | undefined;
    void presentation(domain, digest).then(async metadata => {
      if (disposed || !metadata) return;
      const resource = await client.image(metadata.reference);
      if (disposed) { resource.revoke(); return; }
      revoke = resource.revoke;
      setImage({ digest, url: resource.url, blob:resource.blob, reference:metadata.reference, rendering: metadata.rendering, revoke: resource.revoke });
    }).catch(() => {});
    return () => { disposed = true; revoke?.(); };
  }, [visible, client, domain, digest]);
  const current = image?.digest === digest ? image : null;
  return <span ref={container} className="package-icon" style={{ width: size, height: size }}>
    {current ? <img {...(previewName&&client?previewImageProps(client,{blob:current.blob,reference:current.reference,name:previewName}):{})} src={current.url} alt={previewName??""} style={{ imageRendering: current.rendering }} onError={() => { current.revoke(); setImage(null); }} />
      : <Icon name={template ? 'world' : 'grid'} size={size} />}
  </span>;
}
