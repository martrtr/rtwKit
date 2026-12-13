/** Shell-owned presentation tokens; no domain or transport authority. */
export type Theme = { mode: 'light' | 'dark' };
const palettes = {
  light: { background: '#ffffff', surface: '#f6f6f7', text: '#171719', muted: '#6d6d76', accent: '#765383', border: '#e6e6e9', hover: '#ededf0', raised: '#ffffff', error: '#be4545', positive: '#30724d', 'on-accent': '#ffffff', 'accent-hover': '#674574', 'accent-surface': '#f0eaf4', selected: '#e9dff0', 'selected-text': '#382044', 'border-strong': '#b3acba', placeholder: '#706a77', selection: '#765383', 'selection-text': '#ffffff', 'error-surface': '#fff0f0', overlay: '#0006', shadow: '#0003' },
  dark: { background: '#000000', surface: '#080808', text: '#eeeeef', muted: '#85858f', accent: '#c9a6db', border: '#1b1b1f', hover: '#131315', raised: '#101012', error: '#e58a8a', positive: '#8cbaa2', 'on-accent': '#170f1c', 'accent-hover': '#dfc1ed', 'accent-surface': '#1b1421', selected: '#211927', 'selected-text': '#eadcf2', 'border-strong': '#514758', placeholder: '#85808e', selection: '#634871', 'selection-text': '#ffffff', 'error-surface': '#190d10', overlay: '#000b', shadow: '#0009' },
};
export type Palette = typeof palettes.light;
// Optional semantic colors, propagated with the existing extensible palette.
// Independent older views can consume or ignore these without a required-token change.
const roleplayColors = {
  light: { 'roleplay-dialogue': '#594862', 'roleplay-emphasis': '#64646d' },
  dark: { 'roleplay-dialogue': '#cbbbd5', 'roleplay-emphasis': '#a6a6af' },
};
const design = {
  'font-family': "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  'font-size': '14px', 'line-height': '1.5',
  'radius-small': '5px', 'radius-input': '6px', 'radius-control': '7px',
  'radius-menu': '9px', 'radius-card': '10px', 'radius-dialog': '12px', 'radius-rail': '15px',
  'surface-filter': 'none', 'dialog-shadow': 'none', 'menu-shadow': '0 12px 40px var(--rtw-shadow)',
};
const optionalDesign = {
  'border-width': '1px', 'focus-width': '2px',
  'selection-inline-size': '3px', 'selection-block-size': '2px',
  'radius-rail-hover': '12px', 'radius-rail-selected': '13px', 'radius-round': '50%',
  'tab-labels': 'icon',
};
export type DesignTokens = typeof design;
export type ResolvedTheme = Theme & { palette: Palette & Record<string,string>; design: DesignTokens & Record<string,string> };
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
  return (theme.mode === 'light' || theme.mode === 'dark') && tokenMap(theme.palette, palettes.light) &&
    tokenMap(theme.design, design) && !Object.keys(theme.palette).some(key => Object.hasOwn(theme.design as object,key));
}
const applied = new WeakMap<HTMLElement, Set<string>>();
export function applyTheme(theme: Theme | ResolvedTheme, element: HTMLElement = document.documentElement): Palette {
  const resolved = isResolvedTheme(theme) ? theme : resolveTheme(theme);
  element.style.colorScheme = resolved.mode;
  const tokens = { ...resolved.palette, ...resolved.design };
  for (const key of applied.get(element) ?? []) if (!Object.hasOwn(tokens,key)) element.style.removeProperty(`--rtw-${key}`);
  for (const [key, value] of Object.entries(tokens)) element.style.setProperty(`--rtw-${key}`, value);
  applied.set(element,new Set(Object.keys(tokens)));
  return resolved.palette;
}
