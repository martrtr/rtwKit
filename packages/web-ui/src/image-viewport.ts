type Size = { width: number; height: number };
export type ImageTransform = { x: number; y: number; zoom: number };
export const initialTransform: ImageTransform = { x: 0, y: 0, zoom: 1 };

export function fitImage(image: Size, viewport: Size): Size {
  const fit = Math.max(0, Math.min(1, (viewport.width - 48) / Math.max(1, image.width), (viewport.height - 48) / Math.max(1, image.height)));
  return { width: image.width * fit, height: image.height * fit };
}

export function constrainImage(transform: ImageTransform, image: Size, viewport: Size): ImageTransform {
  const x = Math.max(0, (image.width * transform.zoom - viewport.width) / 2);
  const y = Math.max(0, (image.height * transform.zoom - viewport.height) / 2);
  return { ...transform, x: x ? Math.max(-x, Math.min(x, transform.x)) : 0, y: y ? Math.max(-y, Math.min(y, transform.y)) : 0 };
}

export function zoomImage(transform: ImageTransform, zoom: number, x: number, y: number): ImageTransform {
  const ratio = zoom / transform.zoom;
  return { zoom, x: x - (x - transform.x) * ratio, y: y - (y - transform.y) * ratio };
}

export function canPanImage(transform: ImageTransform, image: Size, viewport: Size): boolean {
  return image.width * transform.zoom > viewport.width || image.height * transform.zoom > viewport.height;
}
