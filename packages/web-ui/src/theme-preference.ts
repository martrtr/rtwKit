import { resolveTheme, type ResolvedTheme, type Theme } from '@rintawa/bridge';

import {isMaterial,materialPalette,orbit,type Material} from '@rintawa/ui/material';
const key = 'rintawa.ui.theme';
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
      Object.keys(value).some(key => !['mode', 'palette', 'design'].includes(key))) return null;
  const theme: Theme = { mode: value.mode };
  const defaults = resolveTheme(theme);
  const palette = overrides(value.palette, defaults.palette, () => 'color');
  const design = overrides(value.design, defaults.design, key => Object.hasOwn(designProperties, key) ? designProperties[key] : undefined);
  return palette && design ? resolveTheme(theme, { palette, design }) : null;
}

// The native frontend can supply one accent or five Material color families.
export function systemPalette():string[] {
  const colors=(window as Window & {rtwPalette?:unknown}).rtwPalette;
  if(Array.isArray(colors)&&(colors.length===1||colors.length===5)&&
    colors.every(c=>typeof c==='string'&&/^#[\da-f]{6}$/i.test(c)))return colors;
  if(!CSS.supports('color','AccentColor'))return [];
  const sample=document.createElement('span');
  sample.style.color='AccentColor';
  document.documentElement.appendChild(sample);
  const rgb=getComputedStyle(sample).color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
  sample.remove();
  return rgb?['#'+rgb.slice(1).map(x=>Number(x).toString(16).padStart(2,'0')).join('')]:[];
}

export function readMaterial():Material {
  try {
    const saved=JSON.parse(localStorage.getItem(key)??'null');
    if(isMaterial(saved?.material))return saved.material;
    if(/^#[a-f0-9]{6}$/i.test(saved?.palette?.accent))return {...orbit,seed:saved.palette.accent};
  }catch{}
  return {...orbit,system:true};
}
export function readThemePreference(): ResolvedTheme {
  try {
    const saved = localStorage.getItem(key);
    if (saved) {
      const {material,...stored}=JSON.parse(saved);
      const theme = parseThemePreference(stored);
      if(theme && (material===undefined||isMaterial(material)&&material.system))return resolveTheme(theme,{design:theme.design,palette:materialPalette(theme.mode,readMaterial(),systemPalette())});
      if (theme) return theme;
    }
  } catch { /* Browser storage is optional. */ }
  return resolveTheme({mode:'light'},{palette:materialPalette('light',readMaterial(),systemPalette())});
}

export function writeThemePreference(theme: ResolvedTheme,material?:Material): void {
  try { localStorage.setItem(key, JSON.stringify({...theme,material:material??null})); } catch { /* The current session still updates. */ }
}
