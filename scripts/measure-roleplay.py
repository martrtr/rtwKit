#!/usr/bin/env python3
"""Summarize recorded inference runs without inventing provider token counts."""
import argparse
import collections
import json
import statistics
from pathlib import Path


def summarize(run):
    groups = collections.defaultdict(list)
    for row in run['streams']:
        groups[row['kind']].append(row)
    result = {}
    for kind, rows in groups.items():
        known = [r['usage'] for r in rows if isinstance(r.get('usage'), dict)]
        latency = [r['firstContentDeltaMillis'] for r in rows if isinstance(r.get('firstContentDeltaMillis'), (float, int))]
        result[kind] = {
            'calls': len(rows), 'callsWithUsage': len(known),
            'inputTokens': sum(u['prompt_tokens'] for u in known) if len(known) == len(rows) else None,
            'outputTokens': sum(u['completion_tokens'] for u in known) if len(known) == len(rows) else None,
            'cachedInputTokens': sum(u.get('prompt_tokens_details', {}).get('cached_tokens', 0) for u in known) if len(known) == len(rows) else None,
            'providerFirstContentMedianMs': statistics.median(latency) if latency else None,
            'providerElapsedMs': sum(r['totalMillis'] for r in rows),
        }
    return {'byPurpose': result, 'calls': sum(r['calls'] for r in result.values()),
            'requestsCaptured': len(run.get('requests', [])),
            'usageSource': 'Recorded provider SSE usage; missing usage is unknown, not zero.',
            'latencyScope': 'Provider proxy, not browser paint or whole-turn latency.'}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('execution', type=Path)
    args = parser.parse_args()
    print(json.dumps(summarize(json.loads(args.execution.read_text())), indent=2))
