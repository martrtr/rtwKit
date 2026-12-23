import type {Relation} from './relationship-view';

// Proposed author appraisal for an explicitly perceived target. Fear raises
// arousal; attachment and trust can make the same encounter reassuring.
export function observationResponse(r:Relation) {
  const comfort=((r.attachment??0)+Math.max(0,r.trust??0))/2;
  const threat=(r.fear??0)+Math.max(0,-(r.trust??0))/2;
  const delta=(value:number)=>Math.max(-20,Math.min(20,Math.round(value/10)))||0;
  return {
    valence:delta((r.affinity??0)+comfort-threat),
    activation:delta(threat-comfort),
    dominance:delta((r.trust??0)-(r.fear??0)),
    stress:delta(threat-comfort),
  };
}
