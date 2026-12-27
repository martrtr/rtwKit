import { resolveTheme, type ResolvedTheme, parseThemePreference } from '@rintawa/bridge';

import {isMaterial,materialPalette,orbit,type Material} from '@rintawa/ui/material';
const key = 'rintawa.ui.theme';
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
      if(theme && (material===undefined||isMaterial(material)&&material.system))return {...theme,palette:{...theme.palette,...materialPalette(theme.mode,readMaterial(),systemPalette())}};
      if (theme) return theme;
    }
  } catch { /* Browser storage is optional. */ }
  return resolveTheme({mode:'light'},{palette:materialPalette('light',readMaterial(),systemPalette())});
}

export function writeThemePreference(theme: ResolvedTheme,material?:Material): void {
  try { localStorage.setItem(key, JSON.stringify({...theme,material:material??null})); } catch { /* The current session still updates. */ }
}
