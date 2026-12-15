import type { ReactNode } from 'react';
import { Icon } from '@rintawa/ui';

/** A single catalog record is both its compact summary and expanded editor. */
export function AtlasCard({title,subtitle,expanded,disabled,children,onToggle}:{
  title:string;subtitle:string;expanded:boolean;disabled:boolean;
  children?:ReactNode;onToggle:()=>void;
}){
  return <article className={`atlas-card${expanded?' selected':''}`}>
    <button type="button" className="atlas-card-toggle" disabled={disabled} aria-label={title} aria-expanded={expanded} onClick={onToggle}>
      <span className="atlas-card-icon"><Icon name="pin" size={21}/></span>
      <span className="atlas-card-text"><strong>{title}</strong><small>{subtitle}</small></span>
      <span className="atlas-chevron"><Icon name="chevron" size={18}/></span>
    </button>
    {expanded&&<div className="atlas-card-editor">{children}</div>}
  </article>;
}
