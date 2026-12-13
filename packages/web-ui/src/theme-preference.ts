import { resolveTheme, type ResolvedTheme, type Theme } from '@rintawa/bridge';

const key = 'rintawa.ui.theme';
const designProperties: Record<string, string> = {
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
    if (key === 'tab-labels' && Object.hasOwn(defaults, key)) {
      if (token !== 'title' && token !== 'icon') return null;
      tokens[key] = token;
      continue;
    }
    const cssProperty = property(key);
    if (!Object.hasOwn(defaults, key) || !cssProperty || typeof token !== 'string' || !token.trim() || token.length > 256) return null;
    // Validate as the designated property and disallow CSS escapes and indirect
    // values. Theme defaults may refer to other tokens.
    if (token !== defaults[key] && (/[\\;]/.test(token) || /(?:url|var|attr|env)\s*\(/i.test(token) || !CSS.supports(cssProperty, token))) return null;
    if ((key === 'selection-inline-size' || key === 'selection-block-size') && /^(thin|medium|thick)$/i.test(token.trim())) return null;
    tokens[key] = token;
  }
  return tokens;
}

export function parseThemePreference(value: unknown): ResolvedTheme | null {
  if (!record(value) || (value.mode !== 'light' && value.mode !== 'dark') ||
      Object.keys(value).some(key => !['mode', 'palette', 'design'].includes(key))) return null;
  const theme: Theme = { mode: value.mode };
  const defaults = resolveTheme(theme);
  const palette = overrides(value.palette, defaults.palette, () => 'color');
  const design = overrides(value.design, defaults.design, key => Object.hasOwn(designProperties, key) ? designProperties[key] : undefined);
  return palette && design ? resolveTheme(theme, { palette, design }) : null;
}

export function readThemePreference(): ResolvedTheme {
  try {
    const saved = localStorage.getItem(key);
    if (saved) {
      const theme = parseThemePreference(JSON.parse(saved));
      if (theme) return theme;
    }
  } catch { /* Browser storage is optional. */ }
  return resolveTheme({ mode: 'dark' });
}

export function writeThemePreference(theme: ResolvedTheme): void {
  try { localStorage.setItem(key, JSON.stringify(theme)); } catch { /* The current session still updates. */ }
}
