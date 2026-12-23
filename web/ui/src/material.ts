import {Hct, SchemeFidelity, SchemeTonalSpot, SchemeVibrant, SchemeExpressive, SchemeNeutral, SchemeMonochrome, argbFromHex, hexFromArgb} from '@material/material-color-utilities';

export const styles = ['Auto','Tonal','Vibrant','Expressive','Neutral','Mono'] as const;
export type ColorStyle = typeof styles[number];
export type Material = {seed:string; style:ColorStyle};
export const orbit:Material = {seed:'#5634da', style:'Auto'};
export function isMaterial(value:unknown):value is Material {
  const v=value as Material;
  return !!v && typeof v.seed==='string' && /^#[\da-f]{6}$/i.test(v.seed) && styles.includes(v.style);
}
const variants={Tonal:SchemeTonalSpot,Vibrant:SchemeVibrant,Expressive:SchemeExpressive,Neutral:SchemeNeutral,Mono:SchemeMonochrome};
export function materialPalette(mode:'light'|'dark', {seed,style}:Material) {
  const source=Hct.fromInt(argbFromHex(seed));
  // Auto preserves chromatic seeds, while low-chroma sources stay quiet.
  const scheme=style==='Auto'?(source.chroma<8?SchemeNeutral:SchemeFidelity):variants[style];
  const dark=mode==='dark';
  const s=new scheme(source,dark,0);
  const hex=hexFromArgb;
  return {
    background:hex(s.surface), surface:hex(dark?s.surfaceContainer:s.surfaceContainerLowest),
    raised:hex(s.surfaceContainerHigh), text:hex(s.onSurface), muted:hex(s.onSurfaceVariant),
    placeholder:hex(s.onSurfaceVariant), accent:hex(s.primary), 'on-accent':hex(s.onPrimary),
    'accent-hover':hex(s.primary), 'accent-surface':hex(s.primaryContainer),
    hover:hex(s.surfaceContainerHighest), selected:hex(s.secondaryContainer), 'selected-text':hex(s.onSecondaryContainer),
    tint:hex(s.primaryContainer), border:hex(s.outlineVariant), 'border-strong':hex(s.outline),
    selection:hex(s.primary),'selection-text':hex(s.onPrimary),error:hex(s.error),'error-surface':hex(s.errorContainer),
    positive:hex(s.tertiary),'orbit-star':hex(s.onPrimaryContainer),'roleplay-dialogue':hex(s.primary),
    'roleplay-emphasis':hex(s.onSurfaceVariant)
  };
}
