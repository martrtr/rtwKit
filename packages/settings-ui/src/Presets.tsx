import {Icon} from '@rintawa/ui';
import {contributionLabel,type Preset} from '@rintawa/ui/contributions';

import {materialPalette,type ColorStyle} from '@rintawa/ui/material';
export function Presets({presets,accent,style='Auto',disabled,apply}:{
  presets:Preset[];accent:string;style?:ColorStyle;disabled:boolean;apply:(index:number,preset:Preset)=>void
}){
  return <div className="orbit-presets">{presets.map((preset,index)=>{
    const preview=materialPalette(preset.mode,{seed:preset.accent,style});
    const active=accent===preset.accent;
    return <button key={index} disabled={disabled} aria-pressed={active} onClick={()=>apply(index,preset)}>
      <span className="sample" style={{background:preview.background,color:preview.text}}>
        <span style={{background:preview.tint}}><i style={{background:preview.accent}}/></span>Aa
      </span>
      <span>{contributionLabel(preset)}{active&&<Icon name="check"/>}</span>
    </button>
  })}</div>;
}
