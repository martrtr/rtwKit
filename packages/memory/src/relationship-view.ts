// A graph projection of existing owner records, not a second relationship store.
export type Relation = { targetId: string; perception: string; stance: string; unresolvedTension: string; affinity: number | null; trust: number | null; attachment: number | null; fear: number | null; significance: number | null };
export type GraphRelation = Relation & { sourceId: string };
export type GraphCognition = { enabled: boolean; value: { relationships: Relation[] } };
export async function graphRelationships(
  observer: string, characters: string[],
  read: (id: string) => Promise<GraphCognition | null>, world=false,
): Promise<{edges: GraphRelation[]; incomplete: boolean}> {
  const candidates = [...new Set(characters)].filter(id=>id!==observer);
  const edges: GraphRelation[] = [];
  let incomplete = candidates.length > 128;
  const limit = Math.min(candidates.length,128);
  for (let start=0; start<limit; start+=4) {
    const batch=candidates.slice(start,Math.min(limit,start+4));
    const results=await Promise.allSettled(batch.map(async id=>read(id)));
    for (const [index,result] of results.entries()) {
      if (result.status==='rejected') { incomplete=true; continue; }
      for (const relation of result.value?.value.relationships??[]) {
        edges.push({...relation,sourceId:batch[index]});
      }
    }
  }
  return {edges:world?edges:edges.filter(e=>e.targetId===observer),incomplete};
}

export type GraphPoint = {x:number;y:number};
type Link = Pick<GraphRelation,'sourceId'|'targetId'>;
const center = {x:215,y:145};
const linkDistance = 110;
const minimumDistance = 42;

/** Distance-based springs, repulsion, centering and damped velocity.
 *  Both initial layout and interaction run the same bounded simulation. */
export class RelationshipSimulation {
  readonly points: Map<string,GraphPoint>;
  private readonly ids: string[];
  private readonly velocities: GraphPoint[];
  private readonly links: [number,number][];
  private pinned: string | null = null;

  constructor(points: Map<string,GraphPoint>, relations: Link[]) {
    this.points=new Map([...points].map(([id,p])=>[id,{...p}]));
    this.ids=[...points.keys()];
    this.velocities=this.ids.map(()=>({x:0,y:0}));
    const index=new Map(this.ids.map((id,i)=>[id,i]));
    const count=this.ids.length;
    this.links=[...new Set(relations.flatMap(r=>{
      const a=index.get(r.sourceId),b=index.get(r.targetId);
      return a===undefined||b===undefined||a===b?[]:[Math.min(a,b)*count+Math.max(a,b)];
    }))].map(key=>[Math.floor(key/count),key%count]);
  }

  pin(id: string, position: GraphPoint) {
    const index=this.ids.indexOf(id);
    if(index<0)return;
    this.pinned=id;
    this.points.set(id,{...position});
    this.velocities[index]={x:0,y:0};
  }

  release() { this.pinned=null; }

  tick(): number {
    const points=this.ids.map(id=>this.points.get(id)!);
    const forces=points.map(p=>({x:(center.x-p.x)*.003,y:(center.y-p.y)*.003}));
    for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){
      let dx=points[j].x-points[i].x,dy=points[j].y-points[i].y;
      if(dx===0&&dy===0){dx=1;dy=0;}
      const distance=Math.hypot(dx,dy);
      const magnitude=Math.min(18,18000/Math.max(1,distance*distance))+Math.max(0,minimumDistance-distance)*.22;
      const fx=dx/distance*magnitude,fy=dy/distance*magnitude;
      forces[i].x-=fx;forces[i].y-=fy;forces[j].x+=fx;forces[j].y+=fy;
    }
    for(const [i,j] of this.links){
      const dx=points[j].x-points[i].x,dy=points[j].y-points[i].y;
      const distance=Math.max(1,Math.hypot(dx,dy));
      const magnitude=(distance-linkDistance)*.048;
      const fx=dx/distance*magnitude,fy=dy/distance*magnitude;
      forces[i].x+=fx;forces[i].y+=fy;forces[j].x-=fx;forces[j].y-=fy;
    }
    let speed=0;
    for(let i=0;i<points.length;i++){
      if(this.ids[i]===this.pinned)continue;
      const p=points[i],v=this.velocities[i],f=forces[i];
      v.x=(v.x+f.x)*.72;v.y=(v.y+f.y)*.72;
      const length=Math.hypot(v.x,v.y);
      if(length>16){v.x*=16/length;v.y*=16/length;}
      this.points.set(this.ids[i],{x:p.x+v.x,y:p.y+v.y});
      speed=Math.max(speed,Math.hypot(v.x,v.y));
    }
    return speed;
  }
}

export function layoutRelationships(observer:string,relations:Link[]):Map<string,GraphPoint> {
  const ids=[observer,...new Set(relations.flatMap(r=>[r.sourceId,r.targetId]).filter(id=>id!==observer))].slice(0,256);
  if(ids.length===1)return new Map([[observer,{...center}]]);
  const radius=Math.max(85,Math.sqrt(ids.length)*40);
  const seeds=new Map(ids.map((id,i)=>{
    const angle=2*Math.PI*i/ids.length-Math.PI/2;
    return [id,{x:center.x+Math.cos(angle)*radius,y:center.y+Math.sin(angle)*radius}];
  }));
  const simulation=new RelationshipSimulation(seeds,relations);
  for(let step=0;step<120;step++)if(simulation.tick()<.06)break;
  return simulation.points;
}
