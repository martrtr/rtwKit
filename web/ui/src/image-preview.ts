import type { ImagePreview } from '@rintawa/bridge';
import type { MouseEvent, KeyboardEvent } from 'react';
import type { AssetClient } from './asset-image-cache';

export function previewImageProps(client: AssetClient, preview: ImagePreview | ((image: HTMLImageElement) => Promise<ImagePreview>)) {
  const open = (event: MouseEvent<HTMLImageElement> | KeyboardEvent<HTMLImageElement>) => {
    event.preventDefault(); event.stopPropagation();
    const image = event.currentTarget;
    void Promise.resolve().then(() => typeof preview === 'function' ? preview(image) : preview)
      .then(value => client.request('ui.image-preview', {...value,name:value.name?.slice(0,255)})).catch(() => {});
  };
  return { 'data-image-preview': true, tabIndex: 0, onClick: open,
    onKeyDown: (event: KeyboardEvent<HTMLImageElement>) => { if (event.key === 'Enter' || event.key === ' ') open(event); } };
}

/** Render a trusted bundle icon into a raster preview without fetching external URLs. */
export async function rasterIcon(image: HTMLImageElement, name: string): Promise<ImagePreview> {
  const canvas = document.createElement('canvas'), scale = 512 / Math.max(image.naturalWidth, image.naturalHeight);
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(Error('Image unavailable'))));
  return { blob, name };
}
