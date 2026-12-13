import { useState, type ReactNode } from 'react';
import type { View } from '@rintawa/bridge';

export function PanelLabel({ title, icon, fallback, showTitle = false }: { title: string; icon?: View['icon']; fallback?: ReactNode; showTitle?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  // Only raster bytes from the runtime catalog enter img; never an external URL.
  const image = icon && (icon.media === 'image/png' || icon.media === 'image/webp') &&
    typeof icon.bytes === 'string' && icon.bytes.length <= 10924 && /^[A-Za-z0-9+/]+={0,2}$/.test(icon.bytes)
    && icon.bytes !== failed ? icon : null;
  return <span className="workspace-tab-label" data-panel-title={title}>
    {image ? <img className="workspace-tab-icon" src={`data:${image.media};base64,${image.bytes}`} alt={showTitle?'':title} draggable={false}
      style={{imageRendering:image.rendering==='pixelated'?'pixelated':'auto'}} onError={()=>setFailed(image.bytes)}/> : fallback}
    {((!image && !fallback) || showTitle) && <span>{title}</span>}
  </span>;
}
