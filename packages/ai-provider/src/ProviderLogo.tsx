import type { ProviderTemplate } from './provider-catalog';

const logos = import.meta.glob<string>('./provider-logos/*.svg', { eager: true, query: '?url&inline', import: 'default' });

export function ProviderLogo({ preset }: { preset?: ProviderTemplate }) {
  if (!preset) return null;
  const logo = preset.logo && logos[`./provider-logos/${preset.logo}.svg`];
  return <span className="ai-provider-logo" aria-hidden="true">{logo ? <img src={logo} alt=""/> : preset.label.split(/[ .-]+/).slice(0, 2).map(word => word[0]).join('').toUpperCase()}</span>;
}
