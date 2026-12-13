import { t } from './i18n.ts';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type ComponentProps } from 'react';
import type {Client} from '@rintawa/bridge';
import {TargetPicker} from './TargetPicker';
import { Dialog, Icon } from '@rintawa/ui';

type Mood = { valence: number; activation: number; dominance: number; stress: number };
import { layoutRelationships, RelationshipSimulation, type Relation, type GraphRelation } from './relationship-view';
type Node = { id: string; label: string };
type IconName = ComponentProps<typeof Icon>['name'];

const plotSize=240;
const plotCenter=plotSize/2;
const coordinate=(x:number,y:number)=>({x:plotCenter+x*plotCenter/100,y:plotSize-y*plotSize/100});
const signedCoordinate=(x:number,y:number)=>coordinate(x,(y+100)/2);
function tone(valence:number,dominance:number){
  if(valence < -15)return dominance < -15?'#8faee2':'#df8585';
  return valence>15?'#8dbca5':'var(--rtw-muted)';
}
function Grid({horizontal,vertical,ends,compact=false,children}:{horizontal:string;vertical:string;ends:[IconName,IconName,IconName,IconName];compact?:boolean;children?:ReactNode}){
  return <svg className="coordinate-grid" viewBox="-19 -19 278 278" role="img" aria-label={t(horizontal)+' / '+t(vertical)}>
    <rect width={plotSize} height={plotSize} rx="3" fill="none" stroke="var(--rtw-border)" strokeWidth=".8"/>
    {[60,180].map(v=><path key={v} d={`M${v} 0V240 M0 ${v}H240`} className="coordinate-minor"/>)}
    <path d="M120 0V240 M0 120H240" className="coordinate-axis"/>
    {children}
    <g className="coordinate-labels">
      {ends.map((name,i)=>{
        const size=compact?30:20;
        const [x,y]=[[120,compact?18:13],[120,compact?222:227],[compact?18:13,104],[compact?222:227,104]][i];
        return <g key={i} className={`coordinate-icon axis-end-${i}`} transform={`translate(${x-size/2} ${y-size/2}) scale(${size/24})`}><Icon name={name} size={24}/></g>;
      })}
      {!compact&&<><text x="130" y="36">{t(vertical)}</text><text x="226" y="139" textAnchor="end">{t(horizontal)}</text></>}
    </g>
  </svg>;
}
function MoodPoint({state}:{state:Mood}){
  const color=tone(state.valence,state.dominance);
  const point=coordinate(state.valence,state.activation);
  return <g className="mood-marker" transform={`translate(${point.x} ${point.y})`}>
    <circle className="mood-echo" r="17" stroke={color} fill="none"/>
    <circle r={14+state.stress*.09} fill={color} opacity={.08+state.stress*.002}/>
    <g className={state.valence < -35 && state.activation > 65 && state.dominance > 25 ? 'mood-shake' : undefined}>
      <circle r="12" fill={color} stroke="var(--rtw-surface)" strokeWidth="1.4"/>
      {[-1,1].map(side=>{
        const tilt=state.valence<0?state.dominance/48:0;
        return <g key={side} transform={`scale(${side} 1)`} fill="#22232b">
          <path d={`M2 ${-5+tilt} L7 ${-5-tilt}`} fill="none" stroke="#22232b" strokeWidth="1.6" strokeLinecap="round"/>
          <ellipse cx="4.6" cy="-1" rx="1.5" ry={1.1+state.activation/90-Math.min(0,state.dominance)/85}/>
        </g>;
      })}
      <path d={`M-5 5 Q0 ${5+state.valence/14} 5 5`} fill="none" stroke="#22232b" strokeWidth="1.6" strokeLinecap="round"/>
    </g>
    <title>{t('Valence {valence}, arousal {activation}, dominance {dominance}, stress {stress}', {...state})}</title>
  </g>;
}
export function EmotionMap({ state, baseline, history=[] }: { state: Mood | null; baseline?: Mood; history?: { axes: Mood }[] }) {
  const current=state??null;
  const b=baseline?coordinate(baseline.valence,baseline.activation):null;
  const [details,setDetails]=useState(false);
  return <div className="emotion-map">
    <Grid horizontal="Valence" vertical="Arousal" ends={['bolt','moon','frown','smile']}>
      {history.length>1&&<polyline points={history.map(({axes})=>{const p=coordinate(axes.valence,axes.activation);return `${p.x},${p.y}`}).join(' ')} fill="none" stroke="var(--rtw-muted)" strokeDasharray="2 3" strokeWidth=".8" opacity=".55"/>}
      {b&&<circle cx={b.x} cy={b.y} r="3.5" fill="none" stroke="var(--rtw-muted)" strokeDasharray="2 2"><title>{t('Baseline')}</title></circle>}
      {current&&<MoodPoint state={current}/>}
      {!current&&<text x="120" y="133" textAnchor="middle" className="coordinate-empty">{t('Not configured')}</text>}
    </Grid>
    {current&&<><button className="mood-detail-toggle" aria-expanded={details} onClick={()=>setDetails(v=>!v)}>{t('Details')} <span className={details?'chevron-open':''}><Icon name="chevron" size={14}/></span></button>{details&&<div className="psych-metrics">{([['Valence',current.valence],['Arousal',current.activation],['Dominance',current.dominance],['Stress',current.stress]] as const).map(([label,value])=><span key={label}>{t(label)}<b>{value}</b></span>)}</div>}</>}
  </div>;
}
function RelationMap({relation}:{relation:Relation}){
  const point=relation.affinity!==null&&relation.trust!==null?signedCoordinate(relation.affinity,relation.trust):null;
  return <div className="emotion-map relation-map"><Grid horizontal="Affinity" vertical="Trust" compact ends={['unlock','lock','heartBroken','heart']}>
    {point?<circle cx={point.x} cy={point.y} r="18" fill={tone(relation.affinity!,relation.trust!)} stroke="var(--rtw-surface)" strokeWidth="1.2"/>:<text x="120" y="133" textAnchor="middle" className="coordinate-empty">{t('Unknown')}</text>}
  </Grid></div>;
}

const relationKeys=['affinity','trust','attachment','fear','significance'] as const;
function RelationshipEditor({ relation, disabled, onSave, client, excluded=[] }: {client?:Client;excluded?:string[];relation?:Relation;disabled:boolean;onSave:(r:Relation)=>void}) {
  const [draft,setDraft]=useState<Relation>(relation??{targetId:'',perception:'',stance:'',unresolvedTension:'',affinity:null,trust:null,attachment:null,fear:null,significance:null});
  const valid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(draft.targetId)&&relationKeys.every(k=>draft[k]===null||(Number.isInteger(draft[k])&&draft[k]! >= (k==='affinity'||k==='trust'?-100:0)&&draft[k]!<=100));
  function plot(event:React.PointerEvent<HTMLDivElement>){
    const svg=event.currentTarget.querySelector('svg');
    const matrix=svg?.getScreenCTM();
    if(!matrix)return;
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    const axis=(n:number)=>Math.max(-100,Math.min(100,Math.round(n)));
    setDraft(old=>({...old,affinity:axis(p.x/1.2-100),trust:axis(100-p.y/1.2)}));
  }
  return <div className="relationship-editor">
    {!relation&&client&&<TargetPicker client={client} excluded={excluded} select={targetId=>setDraft({...draft,targetId})}/>}
    {!relation&&<details><summary>{t('Object ID')}</summary><label>{t('World object ID')}<input value={draft.targetId} onChange={e=>setDraft({...draft,targetId:e.target.value.trim()})} placeholder={t('Object UUID')} disabled={disabled}/></label></details>}
    <div className="relation-pad" onPointerDown={e=>{
      if(disabled||e.button!==0)return;
      e.currentTarget.setPointerCapture(e.pointerId);
      plot(e);
    }} onPointerMove={e=>{if(!disabled&&e.currentTarget.hasPointerCapture(e.pointerId))plot(e);}}>
      <RelationMap relation={draft}/>
    </div>
    <div className="relation-sliders">{relationKeys.map(k=><label key={k}><span>{t(k[0].toUpperCase()+k.slice(1))} <output>{draft[k]??'—'}</output></span>
      <input type="range" min={k==='affinity'||k==='trust'?-100:0} max={100} value={draft[k]??0} disabled={disabled} onChange={e=>setDraft({...draft,[k]:Number(e.target.value)})}/>
      <button type="button" aria-label={t('Clear {field}', {field:t(k[0].toUpperCase()+k.slice(1))})} disabled={disabled||draft[k]===null} onClick={()=>setDraft({...draft,[k]:null})}>×</button>
    </label>)}</div>
    <label>{t('Perception')}<textarea value={draft.perception} onChange={e=>setDraft({...draft,perception:e.target.value})} maxLength={512} disabled={disabled}/></label>
    <label>{t('Attitude')}<textarea value={draft.stance} onChange={e=>setDraft({...draft,stance:e.target.value})} maxLength={512} disabled={disabled}/></label>
    <label>{t('Unresolved tension')}<textarea value={draft.unresolvedTension} onChange={e=>setDraft({...draft,unresolvedTension:e.target.value})} maxLength={512} disabled={disabled}/></label>
    <button disabled={disabled||!valid||excluded.includes(draft.targetId)} onClick={()=>onSave(draft)}>{t('Save relationship')}</button>
  </div>;
}

export function RelationshipGraph({ observer, relationships, incoming, label, onSave, disabled=false,world=false,avatar,client,canSelect,onSelect,excluded=[] }: {canSelect?:(id:string)=>boolean;onSelect?:(id:string)=>void;client?:Client;excluded?:string[]; observer: Node; relationships: Relation[]; incoming: GraphRelation[]; label: (id: string) => string; onSave?:(r:Relation,confirmed:()=>void)=>void;disabled?:boolean;world?:boolean;avatar?:(id:string)=>ReactNode }) {
  const marker = useId();
  const [query,setQuery]=useState('');
  const [hoverNode,setHoverNode]=useState<string|null>(null);
  const [showTools,setShowTools]=useState(false);
  const [editor,setEditor]=useState<Relation | "new" | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [positions, setPositions] = useState<{topology:string; points:Map<string,{x:number;y:number}>}|null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ pointer: number; x: number; y: number; startX: number; startY: number; moved:boolean; node?:string } | null>(null);
  const reset = () => { stopMotion();stopZoom();setScale(1);setPan({x:0,y:0});setPositions(null); };
  const edges = [...relationships.map(r=>({...r,sourceId:observer.id})),...incoming].filter(r=>(world||r.sourceId===observer.id||r.targetId===observer.id) && r.sourceId!==r.targetId && (!query || [label(r.sourceId),label(r.targetId)].some(n=>n.toLowerCase().includes(query.toLowerCase()))));
  const edgeKey = (r:GraphRelation) => JSON.stringify([r.sourceId,r.targetId]);
  const active = edges.find(r=>edgeKey(r)===(hover??pinned));
  const topology=JSON.stringify(edges.map(r=>({sourceId:r.sourceId,targetId:r.targetId})));
  const base=useMemo(()=>layoutRelationships(observer.id,JSON.parse(topology)),[observer.id,topology]);
  const points=positions?.topology===topology?positions.points:base;
  const extent=[...base.values()].reduce((n,p)=>Math.max(n,Math.abs(p.x-215)/154,Math.abs(p.y-145)/92),points.size>1?.52:1);
  const displayScale=scale/extent;
  const visibleEdges=edges.filter(r=>points.has(r.sourceId)&&points.has(r.targetId));
  const directionalKeys=new Set(visibleEdges.map(edgeKey));
  const inspected=visibleEdges.find(r=>edgeKey(r)===pinned);
  const activePoint=active&&points.has(active.sourceId)&&points.has(active.targetId)?(()=>{const a=points.get(active.sourceId)!,b=points.get(active.targetId)!;const d=Math.hypot(b.x-a.x,b.y-a.y);const o=directionalKeys.has(JSON.stringify([active.targetId,active.sourceId]))?8:0;return d>=25?{x:(a.x+b.x)/2-(b.y-a.y)/d*o,y:(a.y+b.y)/2+(b.x-a.x)/d*o}:null;})():null;

  const previewX = activePoint ? Math.max(3, Math.min(349, 215+pan.x+(activePoint.x-215)*displayScale-39)) : 0;
  const markerY = activePoint ? 145+pan.y+(activePoint.y-145)*displayScale : 0;
  const previewY = Math.max(3, Math.min(209, markerY < 85 ? markerY+9 : markerY-85));
  const motion=useRef<{frame:number;simulation:RelationshipSimulation|null;remaining:number}>({frame:0,simulation:null,remaining:0});
  const stopMotion=()=>{
    cancelAnimationFrame(motion.current.frame);
    motion.current={frame:0,simulation:null,remaining:0};
  };
  useEffect(()=>{
    stopMotion();
    drag.current=null;
    return stopMotion;
  },[topology]);
  const publish=(simulation:RelationshipSimulation)=>setPositions({topology,points:new Map(simulation.points)});
  const animate=()=>{
    const m=motion.current;
    if(m.frame)return;
    let previous=0;
    const step=(now:number)=>{
      const interval=1000/60;
      if(previous&&now-previous<interval){m.frame=requestAnimationFrame(step);return;}
      previous=previous?now-(now-previous)%interval:now;
      const simulation=m.simulation;
      if(!simulation){m.frame=0;return;}
      const speed=simulation.tick();
      publish(simulation);
      m.frame=--m.remaining>0&&speed>.045?requestAnimationFrame(step):0;
    };
    m.frame=requestAnimationFrame(step);
  };
  const slide=(id:string,next:{x:number;y:number})=>{
    const m=motion.current;
    m.simulation??=new RelationshipSimulation(points,visibleEdges);
    m.simulation.pin(id,next);
    m.remaining=180;
    publish(m.simulation);
    animate();
  };
  const endDrag=()=>{
    const start=drag.current;
    drag.current=null;
    if(start?.node&&start.moved&&motion.current.simulation){
      motion.current.simulation.release();
      motion.current.remaining=180;
      animate();
    }
    return start;
  };
  const camera=useRef({pan,scale});
  camera.current={pan,scale};
  const zoomMotion=useRef<{frame:number;target:typeof camera.current|null}>({frame:0,target:null});
  const stopZoom=()=>{
    cancelAnimationFrame(zoomMotion.current.frame);
    zoomMotion.current={frame:0,target:null};
  };
  const zoomBy=(factor:number,point={x:215,y:145})=>{
    const motion=zoomMotion.current,old=motion.target??camera.current;
    const zoom=Math.min(12,Math.max(.1,old.scale*factor));
    const ratio=zoom/old.scale;
    motion.target={scale:zoom,pan:{x:point.x-215-(point.x-215-old.pan.x)*ratio,y:point.y-145-(point.y-145-old.pan.y)*ratio}};
    if(motion.frame)return;
    let previous=0;
    const step=(now:number)=>{
      const target=motion.target;
      if(!target){motion.frame=0;return;}
      const current=camera.current;
      const blend=1-Math.exp(-Math.min(50,previous?now-previous:16.7)/55);
      previous=now;
      const near=Math.abs(target.scale-current.scale)<.001&&Math.hypot(target.pan.x-current.pan.x,target.pan.y-current.pan.y)<.15;
      const next=near?target:{scale:current.scale+(target.scale-current.scale)*blend,pan:{x:current.pan.x+(target.pan.x-current.pan.x)*blend,y:current.pan.y+(target.pan.y-current.pan.y)*blend}};
      camera.current=next;setScale(next.scale);setPan(next.pan);
      if(near){motion.frame=0;motion.target=null;}
      else motion.frame=requestAnimationFrame(step);
    };
    motion.frame=requestAnimationFrame(step);
  };
  useEffect(()=>{
    const el=svg.current;
    if(!el)return;
    const wheel=(e:WheelEvent)=>{
      e.preventDefault();
      if(drag.current)return;
      const matrix=el.getScreenCTM();
      if(!matrix)return;
      const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?290:1);
      zoomBy(Math.exp(-delta*.002),p);
    };
    el.addEventListener('wheel',wheel,{passive:false});
    return ()=>{el.removeEventListener('wheel',wheel);stopZoom();};
  },[]);
  const beginDrag = (event:React.PointerEvent<SVGElement>,node?:string) => {
    if(event.button!==0&&event.button!==1)return;
    if(event.button===1)node=undefined;
    stopZoom();
    event.preventDefault();
    event.stopPropagation();
    const from=node?points.get(node)!:pan;
    drag.current={pointer:event.pointerId,x:event.clientX,y:event.clientY,startX:from.x,startY:from.y,moved:false,node};
    svg.current?.setPointerCapture(event.pointerId);
  };
  return <div className="relationship-graph">
    <div className="graph-tools">{onSave&&<button aria-label={t('New relationship')} title={t('New relationship')} disabled={disabled} onClick={()=>setEditor("new")}>+</button>}<button aria-label={t('Graph controls')} aria-expanded={showTools} title={t('Graph controls')} onClick={()=>setShowTools(v=>!v)}><Icon name="search" size={15}/></button></div>
    {showTools&&<div className="graph-options">
      <div className="graph-filter"><input aria-label={t('Filter relationships')} value={query} onChange={event=>setQuery(event.target.value)} placeholder={t('Find a node…')}/>
        <button aria-label={t('Zoom out')} onClick={()=>zoomBy(1/1.25)}>−</button>
        <button aria-label={t('Zoom in')} onClick={()=>zoomBy(1.25)}>+</button>
      </div>
    </div>}
    {editor&&onSave&&<Dialog open title={editor==='new'?t('New relationship'):`${observer.label} → ${label(editor.targetId)}`} onClose={()=>setEditor(null)}>
      <RelationshipEditor client={client} relation={editor==='new'?undefined:editor} excluded={editor==='new'?[observer.id,...excluded,...relationships.map(r=>r.targetId)]:[]} disabled={disabled} onSave={r=>onSave(r,()=>setEditor(null))}/>
    </Dialog>}
    {visibleEdges.length<edges.length&&<small>{t('Filter to inspect more nodes.')}</small>}
    <svg ref={svg} viewBox="0 0 430 290" role="group" aria-label={world?t('World relationship network'):t('Personal relationship network')}
      tabIndex={0} aria-keyshortcuts="Home + - ArrowLeft ArrowRight ArrowUp ArrowDown" onDoubleClick={e=>{if(!(e.target as Element).closest('.graph-node,.graph-edge'))reset();}}
      onKeyDown={e=>{if(e.target!==e.currentTarget)return;
        if(e.key==='Home')reset();else if(e.key==='+'||e.key==='=')zoomBy(1.25);else if(e.key==='-')zoomBy(1/1.25);else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){stopZoom();const amount=e.shiftKey?64:24;setPan(p=>({x:p.x+(e.key==='ArrowLeft'?amount:e.key==='ArrowRight'?-amount:0),y:p.y+(e.key==='ArrowUp'?amount:e.key==='ArrowDown'?-amount:0)}));}else return;
        e.preventDefault();
      }}
      onPointerDown={e=>{if(!(e.target as Element).closest('.graph-edge'))beginDrag(e)}}
      onPointerMove={event=>{
        const start=drag.current, matrix=svg.current?.getScreenCTM();
        if(!start||start.pointer!==event.pointerId||!matrix)return;
        start.moved ||= Math.hypot(event.clientX-start.x,event.clientY-start.y)>4;
        if(!start.moved)return;
        const factor=start.node?displayScale:1;
        const next={x:start.startX+(event.clientX-start.x)/matrix.a/factor,y:start.startY+(event.clientY-start.y)/matrix.d/factor};
        if(start.node)slide(start.node,next);else setPan(next);
      }}
      onPointerUp={e=>{
        const start=endDrag();
        if(start?.pointer===e.pointerId && start.node && !start.moved && Math.hypot(e.clientX-start.x,e.clientY-start.y)<=4 && canSelect?.(start.node))onSelect?.(start.node);
      }} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
      <defs><marker id={marker} orient="auto" markerWidth="5" markerHeight="5" markerUnits="userSpaceOnUse" viewBox="0 0 7 7" refX="6" refY="3.5"><path d="M0 0L7 3.5 0 7" fill="none" stroke="context-stroke" strokeWidth="1"/></marker></defs>
      <g transform={`translate(${215+pan.x} ${145+pan.y}) scale(${displayScale}) translate(-215 -145)`}>
        {visibleEdges.map(r=>{
          const key=edgeKey(r), from=points.get(r.sourceId)!, to=points.get(r.targetId)!;
          const dx=to.x-from.x,dy=to.y-from.y,d=Math.hypot(dx,dy);
          if(d<25)return null;
          const ux=dx/d,uy=dy/d, twin=directionalKeys.has(JSON.stringify([r.targetId,r.sourceId]));
          const offset=twin?8:0, ox=-uy*offset,oy=ux*offset;
          const sr=11,tr=11;
          const path=`M${from.x+ux*sr+ox} ${from.y+uy*sr+oy} L${to.x-ux*(tr+4)+ox} ${to.y-uy*(tr+4)+oy}`;
          const x=(from.x+to.x)/2+ox,y=(from.y+to.y)/2+oy;
          return <g key={key} className={active&&edgeKey(active)===key?'graph-edge active':'graph-edge'} tabIndex={0} role="button" aria-label={t('{source} toward {target}', {source:label(r.sourceId),target:label(r.targetId)})} aria-pressed={pinned===key}
            onPointerEnter={()=>setHover(key)} onPointerLeave={()=>setHover(null)} onFocus={()=>setHover(key)} onBlur={()=>setHover(null)}
            onClick={()=>setPinned(v=>v===key?null:key)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setPinned(v=>v===key?null:key)}}}>
            <path d={path} stroke="transparent" strokeWidth="9"/>
            <path d={path} stroke={r.affinity==null?"currentColor":r.affinity<0?"#e66b60":"#70bf91"} strokeOpacity={active&&edgeKey(active)===key?1:.58} strokeWidth={.65+(r.significance??0)/170} fill="none" markerEnd={`url(#${marker})`}/>
            <g transform={`translate(${x} ${y})`} className="relation-symbol" aria-hidden="true">
              <circle r="6.5" fill="var(--rtw-surface)" stroke="var(--rtw-border)"/>
              <g className="graph-object-icon" transform="translate(-5 -5) scale(.4167)">
                <Icon name={(r.fear??0)>=55?'bolt':(r.trust??0)<-25?'lock':(r.attachment??0)>=65||(r.affinity??0)>30?'heart':(r.affinity??0)<-30?'heartBroken':(r.trust??0)>25?'unlock':'diamond'} size={24}/>
              </g>
            </g>
          </g>
        })}
        {[...points].map(([id,p])=><g key={id} className="graph-node" tabIndex={0} role={canSelect?.(id)?'button':'img'} onKeyDown={e=>{if(canSelect?.(id)&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onSelect?.(id);}}} aria-label={label(id)} onPointerDown={e=>beginDrag(e,id)} onPointerEnter={()=>setHoverNode(id)} onPointerLeave={()=>setHoverNode(null)} onFocus={()=>setHoverNode(id)} onBlur={()=>setHoverNode(null)}>
          {!avatar?.(id)&&<circle cx={p.x} cy={p.y} r={11} fill="var(--rtw-raised)" stroke="var(--rtw-muted)" strokeWidth=".6"/>}
          {avatar?.(id)?<foreignObject x={p.x-10} y={p.y-10} width="20" height="20"><div className="graph-avatar">{avatar(id)}</div></foreignObject>:<g className="graph-object-icon" transform={`translate(${p.x-6} ${p.y-6}) scale(.5)`}><Icon name="diamond" size={24}/></g>}
          <circle cx={p.x} cy={p.y} r="12" fill="transparent" pointerEvents="all"/>
          {(!world||id===observer.id||hoverNode===id||active?.sourceId===id||active?.targetId===id)&&<text x={p.x} y={p.y+24} textAnchor="middle" className="graph-label">{label(id).slice(0,32)}</text>}
        </g>)}
      </g>
      {active&&activePoint&&<foreignObject x={previewX} y={previewY} width="78" height="78" className="relation-mini"><div className="relation-mini-card"><RelationMap relation={active}/></div></foreignObject>}
    </svg>
    {inspected&&<div className={"relationship-inspector"+(pinned?" pinned":"")} aria-live="polite"><><div className="relation-inspector-heading"><strong>{label(inspected.sourceId)} → {label(inspected.targetId)}</strong>{pinned&&<button onClick={()=>{setPinned(null);setHover(null)}} aria-label={t('Close relationship')}><Icon name="close" size={15}/></button>}</div><RelationMap relation={inspected}/><div className="relation-facts">{([["Attachment",inspected.attachment],["Fear",inspected.fear],["Importance",inspected.significance]] as const).filter(([,v])=>v!==null).map(([k,v])=><small key={k}>{t(k)} {v}</small>)}</div><p>{inspected.perception}</p><p>{inspected.stance}</p>{inspected.unresolvedTension && <small>{inspected.unresolvedTension}</small>}{onSave&&pinned===edgeKey(inspected)&&inspected.sourceId===observer.id&&<button disabled={disabled} onClick={()=>{const {sourceId,...relation}=inspected;setEditor(relation);}}>{t('Edit relationship')}</button>}</></div>}
  </div>;
}
