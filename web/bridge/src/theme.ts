import { applyParts, compileParts } from './parts.ts';
/** Shell-owned presentation tokens; no domain or transport authority. */
export type Theme = { mode: 'light' | 'dark' };
const palettes = {
  light: { background: '#f7f5ff', surface: '#ffffff', text: '#201638', muted: '#706886', accent: '#5634da', border: '#e6dfff', hover: '#ede9ff', raised: '#ffffff', error: '#be4545', positive: '#30724d', 'on-accent': '#ffffff', 'accent-hover': '#4323ae', 'accent-surface': '#eee9ff', selected: '#e6dfff', 'selected-text': '#321880', 'border-strong': '#c6b7fc', placeholder: '#706a77', selection: '#5634da', 'selection-text': '#ffffff', 'error-surface': '#fff0f0', overlay: '#0006', shadow: '#0003' },
  dark: { background: '#151222', surface: '#211b35', text: '#eeeaff', muted: '#b2a9cb', accent: '#bda5ff', border: '#302945', hover: '#32284a', raised: '#2b2145', error: '#e58a8a', positive: '#8cbaa2', 'on-accent': '#170f1c', 'accent-hover': '#dfc1ed', 'accent-surface': '#1b1421', selected: '#302549', 'selected-text': '#eadcf2', 'border-strong': '#514758', placeholder: '#85808e', selection: '#634871', 'selection-text': '#ffffff', 'error-surface': '#190d10', overlay: '#000b', shadow: '#0009' },
};
export type Palette = typeof palettes.light;
// Optional semantic colors, propagated with the existing extensible palette.
// Independent older views can consume or ignore these without a required-token change.
const roleplayColors = {
  light: { 'orbit-star':'#fff58b', tint:'#e6dfff', 'roleplay-dialogue': '#594862', 'roleplay-emphasis': '#64646d' },
  dark: { 'orbit-star':'#fff58b', tint:'#463c61', 'roleplay-dialogue': '#cbbbd5', 'roleplay-emphasis': '#a6a6af' },
};
const design = {
  'font-family': "Flex, ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  'font-size': '16px', 'line-height': '1.42',
  'radius-small': '12px', 'radius-input': '16px', 'radius-control': '24px',
  'radius-menu': '9px', 'radius-card': '24px', 'radius-dialog': '32px', 'radius-rail': '15px',
  'surface-filter': 'none', 'dialog-shadow': 'none', 'menu-shadow': '0 12px 40px var(--rtw-shadow)',
};
const optionalDesign = {
  'font-mono':'ui-monospace, monospace',
  'scrollbar-width':'thin', 'rail-scrollbar-width':'none', 'scrollbar-color':'var(--rtw-selected) transparent',
  'control-duration':'200ms', 'control-filter':'none', 'handle-radius':'100px', 'handle-shadow':'none',
  'slider-height':'16px', 'slider-radius':'100px', 'slider-inner-radius':'4px', 'slider-gap':'4px',
  'slider-thumb-width':'4px', 'slider-thumb-height':'44px', 'slider-pressed-width':'2px',
  'slider-stop-size':'4px', 'slider-fill':'var(--rtw-accent)', 'slider-track':'var(--rtw-selected)',
  'slider-thumb':'var(--rtw-accent)', 'switch-width':'50px', 'switch-height':'30px', 'switch-radius':'100px',
  'switch-track':'var(--orbit-soft)', 'switch-fill':'var(--rtw-accent)',
  'switch-thumb':'var(--rtw-muted)', 'switch-thumb-on':'var(--rtw-on-accent)',
  'check-radius':'5px', 'check-size':'20px', 'check-fill':'var(--rtw-accent)',
  'border-width': '1px', 'focus-width': '2px',
  'selection-inline-size': '3px', 'selection-block-size': '2px',
  'radius-rail-hover': '12px', 'radius-rail-selected': '13px', 'radius-round': '50%',
};
export type DesignTokens = typeof design;
export type ResolvedTheme = Theme & { parts?: unknown[]; palette: Palette & Record<string,string>; design: DesignTokens & Record<string,string> };
export function resolveTheme(theme: Theme, overrides: { palette?: Record<string,string>; design?: Record<string,string> } = {}): ResolvedTheme {
  const resolved = { mode: theme.mode, palette: { ...palettes[theme.mode], ...roleplayColors[theme.mode], 'selection-indicator': 'var(--rtw-accent)', ...overrides.palette }, design: { ...design, ...optionalDesign, ...overrides.design } };
  if (!isResolvedTheme(resolved)) throw new TypeError('Invalid theme tokens');
  return resolved;
}
// Stable semantic defaults are required; new/custom tokens may extend either
// map without forcing every independently packaged view to rebuild its SDK.
function tokenMap(value: unknown, defaults: Record<string,string>): value is Record<string,string> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length <= 128 &&
    Object.keys(defaults).every(key => Object.hasOwn(value, key)) &&
    Object.entries(value).every(([key, token]) => /^[a-z][a-z0-9-]{0,63}$/.test(key) &&
      typeof token === 'string' && token.length > 0 && token.length <= 256);
}
export function isResolvedTheme(value: unknown): value is ResolvedTheme {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const theme = value as Record<string,unknown>;
  return (theme.mode === 'light' || theme.mode === 'dark') && compileParts(theme.parts) !== null && tokenMap(theme.palette, palettes.light) &&
    tokenMap(theme.design, design) && !Object.keys(theme.palette).some(key => Object.hasOwn(theme.design as object,key));
}
const applied = new WeakMap<HTMLElement, Set<string>>();
export function applyTheme(theme: Theme | ResolvedTheme, element: HTMLElement = document.documentElement): Palette {
  const resolved = isResolvedTheme(theme) ? theme : resolveTheme(theme);
  applyParts(element,resolved.parts);
  element.style.colorScheme = resolved.mode;
  const tokens = { ...resolved.palette, ...resolved.design };
  for (const key of applied.get(element) ?? []) if (!Object.hasOwn(tokens,key)) element.style.removeProperty(`--rtw-${key}`);
  for (const [key, value] of Object.entries(tokens)) element.style.setProperty(`--rtw-${key}`, value);
  applied.set(element,new Set(Object.keys(tokens)));
  return resolved.palette;
}

const designProperties: Record<string, string> = {
  'font-mono':'font-family', 'scrollbar-width':'scrollbar-width', 'rail-scrollbar-width':'scrollbar-width',
  'scrollbar-color':'scrollbar-color', 'control-duration':'transition-duration', 'control-filter':'backdrop-filter',
  'handle-radius':'border-radius', 'handle-shadow':'box-shadow',
  'slider-height':'height', 'slider-radius':'border-radius', 'slider-inner-radius':'border-radius',
  'slider-gap':'width', 'slider-thumb-width':'width', 'slider-thumb-height':'height', 'slider-pressed-width':'width',
  'slider-stop-size':'width', 'slider-fill':'color', 'slider-track':'color', 'slider-thumb':'color',
  'switch-width':'width', 'switch-height':'height', 'switch-radius':'border-radius', 'switch-track':'color',
  'switch-fill':'color', 'switch-thumb':'color', 'switch-thumb-on':'color',
  'check-radius':'border-radius', 'check-size':'width', 'check-fill':'color',
  'font-family': 'font-family', 'font-size': 'font-size', 'line-height': 'line-height',
  'radius-small': 'border-radius', 'radius-input': 'border-radius', 'radius-control': 'border-radius',
  'radius-menu': 'border-radius', 'radius-card': 'border-radius', 'radius-dialog': 'border-radius', 'radius-rail': 'border-radius',
  'surface-filter': 'backdrop-filter', 'dialog-shadow': 'box-shadow', 'menu-shadow': 'box-shadow',
  'border-width': 'border-top-width', 'focus-width': 'outline-width',
  'selection-inline-size': 'border-top-width', 'selection-block-size': 'border-top-width',
  'radius-rail-hover': 'border-radius', 'radius-rail-selected': 'border-radius', 'radius-round': 'border-radius',
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function overrides(value: unknown, defaults: Record<string, string>, property: (key: string) => string | undefined) {
  if (value === undefined) return {};
  if (!record(value)) return null;
  const tokens: Record<string, string> = {};
  for (const [key, token] of Object.entries(value)) {
    const cssProperty = property(key);
    if (!Object.hasOwn(defaults, key) || !cssProperty || typeof token !== 'string' || !token.trim() || token.length > 256) return null;
    // Validate as the designated property and disallow CSS escapes and indirect
    // values. Theme defaults may refer to other tokens.
    if (token !== defaults[key] && (/[\\;]/.test(token) || /(?:url|var|attr|env)\s*\(/i.test(token) || !CSS.supports(cssProperty, token))) return null;
    if (cssProperty==='width'||cssProperty==='height') {
      if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem)$/.test(token) || !Number.isFinite(parseFloat(token))) return null;
    }
    if ((key === 'selection-inline-size' || key === 'selection-block-size') && /^(thin|medium|thick)$/i.test(token.trim())) return null;
    tokens[key] = token;
  }
  return tokens;
}

export function parseThemePreference(value: unknown): ResolvedTheme | null {
  if (!record(value) || (value.mode !== 'light' && value.mode !== 'dark') ||
      Object.keys(value).some(key => !['mode', 'palette', 'design', 'parts'].includes(key))) return null;
  const theme: Theme = { mode: value.mode };
  const defaults = resolveTheme(theme);
  const palette = overrides(value.palette, defaults.palette, () => 'color');
  const design = overrides(value.design, defaults.design, key => Object.hasOwn(designProperties, key) ? designProperties[key] : undefined);
  if (!palette || !design || compileParts(value.parts) === null) return null;
  return {...resolveTheme(theme, {palette,design}), ...(Array.isArray(value.parts) ? {parts:value.parts} : {})};
}
