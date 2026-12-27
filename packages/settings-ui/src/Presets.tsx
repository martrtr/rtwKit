import {Icon} from '@rintawa/ui';
import {contributionLabel,type Preset} from '@rintawa/ui/contributions';

import {materialPalette,orbit,type Material} from '@rintawa/ui/material';

export function Presets({presets,mode,material,systemPalette,disabled,apply}:{
  presets:Preset[];mode:'light'|'dark';material?:Material;systemPalette?:string[];disabled:boolean;
  apply:(index:number,preset:Preset|null)=>void
}){
  return <div className="orbit-presets">{[null,...presets].map((preset,index)=>{
    const seed=preset?.accent??orbit.seed;
    const preview=materialPalette(mode,{seed,style:'Auto',system:!preset},systemPalette);
    const active=preset?!material?.system&&material?.seed===seed:!!material?.system;
    return <button key={index} disabled={disabled} aria-pressed={active} onClick={()=>apply(index-1,preset)}>
      <span className="sample" style={{background:preview.background}}>
        {[preview.accent,preview.tint,preview.positive].map((color,i)=><i key={i} style={{background:color}}/>)}
      </span>
      <span>{preset?contributionLabel(preset):'Auto'}{active&&<Icon name="check"/>}</span>
    </button>
  })}</div>;
}
