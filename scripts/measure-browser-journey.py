#!/usr/bin/env python3
"""Summarize a captured recovery browser journey; no model calls or estimates."""
import argparse
import collections
import json
import math
import statistics
from pathlib import Path


def distribution(values):
    if not values:
        return None
    values = sorted(values)
    return dict(n=len(values), min=values[0], median=statistics.median(values),
                p95=values[math.ceil(.95 * len(values)) - 1], max=values[-1])


def cpu_seconds(text):
    days, _, clock = text.rpartition('-')
    hours, minutes, seconds = map(int, clock.split(':'))
    return (int(days) if days else 0) * 86400 + hours * 3600 + minutes * 60 + seconds


def core_parent_cpu(run):
    # Historical fixtures retain the ps parent rows; the Host was spawned
    # before Chromium. Restrict this estimate to a stable first listed PID.
    samples = [s for s in run['samples'] if s['stage'] == 'normal turns' and s['ps']]
    if len(samples) < 2:
        return None
    first, last = samples[0], samples[-1]
    parents = [s['ps'].splitlines()[0].split() for s in (first, last)]
    if parents[0][0] != parents[1][0]:
        return None
    elapsed = (last['at'] - first['at']) / 1000
    consumed = cpu_seconds(parents[1][3]) - cpu_seconds(parents[0][3])
    if elapsed <= 0 or consumed < 0:
        return None
    return dict(windowSeconds=elapsed, cpuSeconds=consumed,
                coreEquivalents=consumed / elapsed, rssKiB=[int(p[2]) for p in parents],
                warning='Whole-second ps resolution; first listed parent, excludes descendants.')


def tree_resources(run, key):
    samples = [(s['at'], s[key]) for s in run['samples']
               if s['stage'] == 'normal turns' and s.get(key)]
    if len(samples) < 2:
        return None
    rss = distribution([row['rssKiB'] for _, row in samples])
    elapsed = (samples[-1][0] - samples[0][0]) / 1000
    if elapsed <= 0 or not all('cpuByPid' in row for _, row in samples):
        return dict(rssKiB=rss, cpuSecondsLowerBound=None,
                    warning='Historical fixture lacks per-process cumulative CPU measurements.')
    previous = {p['pid']: p['seconds'] for p in samples[0][1]['cpuByPid']}
    consumed = 0
    for _, row in samples[1:]:
        current = {p['pid']: p['seconds'] for p in row['cpuByPid']}
        # Count only overlapping live PIDs. This avoids claiming CPU from a
        # newly discovered child before the window; exited children can
        # contribute less than their actual lifetime, hence lower bound.
        consumed += sum(max(0, value - previous[pid])
                        for pid, value in current.items() if pid in previous)
        previous = current
    return dict(rssKiB=rss, windowSeconds=elapsed, cpuSecondsLowerBound=consumed,
                coreEquivalentsLowerBound=consumed/elapsed,
                warning='Whole-second ps, only overlapping live PIDs; RSS may count shared pages.')


def usage_by_kind(requests):
    groups = collections.defaultdict(list)
    for request in requests:
        groups[request.get('kind', 'unknown')].append(request)
    result = {}
    for kind, rows in sorted(groups.items()):
        # Do not combine mock estimates with native usage, and do not
        # treat a missing receipt or absent cache count as zero.
        real = [r for r in rows if r.get('realInference') or r.get('usage')]
        known = [r['usage'] for r in real if isinstance(r.get('usage'), dict)
                 and isinstance(r['usage'].get('prompt_eval_count'), int)
                 and isinstance(r['usage'].get('eval_count'), int)]
        result[kind] = dict(calls=len(rows), realCalls=len(real),
                            realCallsWithUsage=len(known),
                            realInputTokens=sum(u['prompt_eval_count'] for u in known)
                            if real and len(real) == len(known) else None,
                            realOutputTokens=sum(u['eval_count'] for u in known)
                            if real and len(real) == len(known) else None,
                            realCachedInputTokens=None,
                            requestBytes=sum(r['requestBytes'] for r in rows))
    return result


def summarize(run, ordinary_count):
    turns = run['turns'][:ordinary_count]
    if len(turns) != ordinary_count:
        raise ValueError('Not enough captured ordinary turns')
    requests = [r for r in run['requests'] if r['method'] == 'POST']
    stats = collections.defaultdict(list)
    for turn in turns:
        output = next((r for r in requests if r.get('turn') == turn['turn']
                       and r.get('kind') == 'output'), None)
        if not output or not turn.get('finished'):
            raise ValueError(f"Ordinary turn {turn['turn']} lacks output or completion")
        stats['sendToOutputHttpMs'].append(output['started'] - turn['started'])
        stats['sendToReadyMs'].append(turn['finished'] - turn['started'])
        stats['publicRequestBytes'].append(output['requestBytes'])
        if output.get('firstChunk'):
            stats['providerFirstChunkMs'].append(output['firstChunk'] - output['started'])
        if turn.get('firstVisible'):
            stats['sendToVisibleMs'].append(turn['firstVisible'] - turn['started'])
            if output.get('firstChunk'):
                stats['chunkToVisibleMs'].append(turn['firstVisible'] - output['firstChunk'])
    return dict(ordinaryTurns=len(turns),
                timings={k: distribution(v) for k, v in stats.items()},
                entireRunUsage=usage_by_kind(requests),
                coreParentCpu=core_parent_cpu(run), coreTree=tree_resources(run,'coreTree'),
                browserTree=tree_resources(run,'browserTree'), checks=run['checks'],
                browserErrors=run.get('errors'), resourceErrors=run.get('resourceFailures'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('results', type=Path)
    parser.add_argument('--ordinary-count', type=int, required=True)
    args = parser.parse_args()
    print(json.dumps(summarize(json.loads(args.results.read_text()), args.ordinary_count), indent=2))
