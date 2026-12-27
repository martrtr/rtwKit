import {DynamicScheme,TonalPalette,QuantizerCelebi,Score,Hct, SchemeFidelity, SchemeTonalSpot, SchemeVibrant, SchemeExpressive, SchemeNeutral, SchemeMonochrome, argbFromHex, hexFromArgb} from '@material/material-color-utilities';

export const styles = ['Auto','Tonal','Vibrant','Expressive','Neutral','Mono'] as const;
export type ColorStyle = typeof styles[number];
export type Material = {seed:string; style:ColorStyle; system?:boolean};
export const orbit:Material = {seed:'#5634da', style:'Auto'};
export function isMaterial(value:unknown):value is Material {
  const v=value as Material;
  return !!v && typeof v.seed==='string' && /^#[\da-f]{6}$/i.test(v.seed) && (v.system===undefined||typeof v.system==='boolean') && styles.includes(v.style);
}
const variants={Tonal:SchemeTonalSpot,Vibrant:SchemeVibrant,Expressive:SchemeExpressive,Neutral:SchemeNeutral,Mono:SchemeMonochrome};
export function materialPalette(mode:'light'|'dark', {seed,style,system}:Material, colors:string[]=[]) {
  if(system&&colors.length)seed=colors[0];
  const source=Hct.fromInt(argbFromHex(seed));
  // Auto preserves chromatic seeds, while low-chroma sources stay quiet.
  const scheme=style==='Auto'?(source.chroma<8?SchemeNeutral:SchemeFidelity):variants[style];
  const dark=mode==='dark';
  let s:DynamicScheme;
  if(system&&style==='Auto'&&colors.length===5){
    const [primaryPalette,secondaryPalette,tertiaryPalette,neutralPalette,neutralVariantPalette]=
      colors.map(color=>TonalPalette.fromInt(argbFromHex(color)));
    s=new DynamicScheme({sourceColorArgb:source.toInt(),variant:new SchemeTonalSpot(source,dark,0).variant,
      isDark:dark,contrastLevel:0,primaryPalette,secondaryPalette,tertiaryPalette,neutralPalette,neutralVariantPalette});
  }else s=new scheme(source,dark,0);
  const hex=hexFromArgb;
  return {
    background:hex(s.surface), surface:hex(dark?s.surfaceContainer:s.surfaceContainerLowest),
    raised:hex(s.surfaceContainerHigh), text:hex(s.onSurface), muted:hex(s.onSurfaceVariant),
    placeholder:hex(s.onSurfaceVariant), accent:hex(s.primary), 'on-accent':hex(s.onPrimary),
    'accent-hover':hex(s.primary), 'accent-surface':hex(s.primaryContainer),
    hover:hex(s.surfaceContainerHighest), selected:hex(s.secondaryContainer), 'selected-text':hex(s.onSecondaryContainer),
    tint:hex(s.primaryContainer), border:hex(s.outlineVariant), 'border-strong':hex(s.outline),
    selection:hex(s.primary),'selection-text':hex(s.onPrimary),error:hex(s.error),'error-surface':hex(s.errorContainer),
    positive:hex(s.tertiary),'orbit-star':hex(dark?s.primaryFixed:s.onPrimary),'roleplay-dialogue':hex(s.primary),
    'roleplay-emphasis':hex(s.onSurfaceVariant)
  };
}

export function imageSeed(image:HTMLImageElement):string|null {
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=64;
  const ctx=canvas.getContext('2d');
  if(!ctx)return null;
  ctx.drawImage(image,0,0,64,64);
  const data=ctx.getImageData(0,0,64,64).data;
  const pixels:number[]=[];
  for(let i=0;i<data.length;i+=4){
    if(data[i+3]>=192)pixels.push((0xff000000|(data[i]<<16)|(data[i+1]<<8)|data[i+2])>>>0);
  }
  if(!pixels.length)return null;
  const ranked=Score.score(QuantizerCelebi.quantize(pixels,32),{fallbackColorARGB:pixels[0]});
  return hexFromArgb(ranked[0]);
}
