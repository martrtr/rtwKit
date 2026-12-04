#!/usr/bin/env python3
"""Reproducible interim regression guard for the frozen recovery fixtures.

Not a production-performance claim. The 500ms pre-provider engineering
objective remains open; thresholds catch regressions against measured local
controls on the same class of host, not redefine the final target.
"""
import argparse
import collections
import json
import math
from pathlib import Path


def p95(values):
    if not values:
        raise ValueError("missing timing observations")
    return sorted(values)[math.ceil(len(values) * .95) - 1]


def deterministic(path, count, warmup):
    run=json.loads(path.read_text()); turns=run['turns'][:count]
    if len(turns)!=count or count<=warmup: raise ValueError('incomplete fixture')
    by_turn=collections.defaultdict(list)
    for r in run['requests']:
        if r['method']=='POST':by_turn[r['turn']].append(r)
    errors=[];http=[];paint=[];ready=[];analysis=0;discovery=0
    for i,t in enumerate(turns):
        calls=by_turn[t['turn']];outputs=[r for r in calls if r.get('kind')=='output'];direction=[r for r in calls if r.get('kind')=='direction']
        analysis+=sum(r.get('kind')=='analysis' for r in calls)
        discovery+=sum(r.get('kind')=='discovery' for r in calls)
        if len(outputs)!=1 or direction: errors.append(f'turn {t["turn"]}: expected exactly one public output and zero direction calls');continue
        out=outputs[0]
        if out.get('status')!=200 or not t.get('finished') or not t.get('firstVisible') or not out.get('firstChunk'):
            errors.append(f'turn {t["turn"]}: missing successful output/paint/terminal receipt');continue
        if i>=warmup:
            http.append(out['started']-t['started']);paint.append(t['firstVisible']-out['firstChunk']);ready.append(t['finished']-t['started'])
    metrics={'sendToPublicHttpP95Ms':p95(http),'providerChunkToPaintP95Ms':p95(paint),'sendToReadyP95Ms':p95(ready),'automaticAnalysisCalls':analysis,'automaticDiscoveryCalls':discovery}
    limits={'sendToPublicHttpP95Ms':2600,'providerChunkToPaintP95Ms':250,'sendToReadyP95Ms':5500,'automaticAnalysisCalls':math.ceil(count/4)+1,'automaticDiscoveryCalls':math.ceil(count/4)+1}
    errors.extend(f'{k}: {metrics[k]} > {limit}' for k,limit in limits.items() if metrics[k]>limit)
    if run.get('errors') or run.get('resourceFailures'):errors.append('browser or resource failures')
    return {'fixture':'deterministic-single','path':str(path),'ordinaryTurns':count,'warmupExcluded':warmup,'metrics':metrics,'interimLimits':limits,'notYetMet':'500ms engineering pre-HTTP target','failures':errors}


def real_scene(path, scene):
    run=json.loads(path.read_text());rows=[r for r in run['requests'] if r.get('realInference')]
    if not rows or any(not r.get('usage') or not isinstance(r['usage'].get('prompt_eval_count'),int) or not isinstance(r['usage'].get('eval_count'),int) for r in rows):raise ValueError('missing native usage receipts')
    i=sum(r['usage']['prompt_eval_count'] for r in rows);o=sum(r['usage']['eval_count'] for r in rows)
    limit={'single':800,'group':2600,'continuity':4100}[scene];calls={'single':1,'group':3,'continuity':5}[scene]
    errors=[]
    if i+o>limit:errors.append(f'tokens {i+o} > {limit}')
    if len(rows)>calls:errors.append(f'calls {len(rows)} > {calls}')
    if run.get('errors') or run.get('resourceFailures'):errors.append('browser or resource failures')
    return {'fixture':scene,'path':str(path),'inputTokens':i,'outputTokens':o,'totalTokens':i+o,'calls':len(rows),'interimTokenLimit':limit,'interimCallLimit':calls,'notes':'Separate narrative/agency assertions and blind evaluation remain required; no measured ST token parity claim.','failures':errors}



def real_discovery(path):
    run=json.loads(path.read_text())
    rows=[r for r in run['requests'] if r.get('realInference') and r.get('kind')=='discovery']
    if len(rows)!=1 or not rows[0].get('usage'):raise ValueError('missing exact real discovery usage receipt')
    usage=rows[0]['usage'];i=usage.get('prompt_eval_count');o=usage.get('eval_count')
    if not isinstance(i,int) or not isinstance(o,int):raise ValueError('missing native token counts')
    errors=[]
    if i+o>800:errors.append(f'discovery tokens {i+o} > 800')
    if o>512:errors.append(f'discovery output {o} > 512')
    if run.get('errors') or run.get('resourceFailures'):errors.append('browser or resource failures')
    return {'fixture':'real-discovery','path':str(path),'inputTokens':i,'outputTokens':o,'totalTokens':i+o,'calls':len(rows),'interimTokenLimit':800,'interimOutputLimit':512,'notes':'Specific synthetic two-turn discovery fixture, separate from public narration comparison; full lifecycle must pass independently.','failures':errors}

def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('results',type=Path);g=ap.add_mutually_exclusive_group(required=True);g.add_argument('--ordinary-count',type=int);g.add_argument('--scene',choices=('single','group','continuity','discovery'));ap.add_argument('--warmup',type=int,default=3);args=ap.parse_args()
    report=deterministic(args.results,args.ordinary_count,args.warmup) if args.ordinary_count else real_discovery(args.results) if args.scene=='discovery' else real_scene(args.results,args.scene)
    print(json.dumps(report,indent=2));return 1 if report['failures'] else 0
if __name__=='__main__':raise SystemExit(main())
