import type {CSSProperties,ReactNode} from 'react';

export function Slider({label,icon,min,max=100,value,disabled,onChange,ends,unit=''}:{
  label:string;icon?:ReactNode;min:number;max?:number;value:number|null;disabled:boolean;
  onChange:(value:number)=>void;ends?:[string,string];unit?:string;
}){
  const level=Math.min(max,Math.max(min,value??0));
  const progress=max>min?(level-min)*100/(max-min):0;
  return <label className="rtw-slider">
    <span className="rtw-slider-caption">
      {icon}
      <span>{label}</span>
      <output>{value===null?'—':value+unit}</output>
    </span>
    <span className="rtw-slider-range">
      <input aria-label={label} type="range" min={min} max={max} value={level} disabled={disabled}
        onChange={event=>onChange(event.target.valueAsNumber)}/>
      <span data-rtw-part="slider.track" className="rtw-slider-track" aria-hidden="true" style={{'--progress':progress+'%'} as CSSProperties}>
        <span data-rtw-part="slider.handle" className="rtw-slider-handle"/>
      </span>
    </span>
    {ends&&<span className="rtw-slider-ends"><small>{ends[0]}</small><small>{ends[1]}</small></span>}
  </label>;
}
