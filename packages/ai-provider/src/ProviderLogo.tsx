import type { Client } from '@rintawa/bridge';
import { previewImageProps, rasterIcon } from '@rintawa/ui';
import type { ProviderTemplate } from './provider-catalog';

const logos = import.meta.glob<string>('./provider-logos/*.svg', { eager: true, query: '?url&inline', import: 'default' });

export function ProviderLogo({ preset, client }: { preset?: ProviderTemplate; client?: Client | null }) {
  if (!preset) return null;
  const logo = preset.logo && logos[`./provider-logos/${preset.logo}.svg`];
  return <span className="ai-provider-logo" aria-hidden={logo?undefined:true}>{logo ? <img src={logo} alt={preset.label} {...(client?previewImageProps(client,image=>rasterIcon(image,preset.label)): {})}/> : preset.label.split(/[ .-]+/).slice(0, 2).map(word => word[0]).join('').toUpperCase()}</span>;
}
