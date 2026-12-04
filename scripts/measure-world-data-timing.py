#!/usr/bin/env python3
"""Aggregate opt-in World-data host timing in actual pre-provider windows.

These calls include permission checks, SQLite snapshot/read and encoding.
Nested snapshot measurements are reported separately and are not double-counted.
Concurrent background work may occur in the same wall-clock windows.
"""
import argparse
import collections
import datetime
import json
import math
import re
import statistics
from pathlib import Path

OPERATIONS = {"find-relations-before", "read-batch", "find-relations", "allocate-ids",
              "load-item", "load-property", "find-properties", "command-admission",
              "command-poll", "snapshot"}
FIELDS = re.compile(r'([A-Za-z_]+)=("[^"]*"|[^\s]+)')


def summary(values):
    if not values:
        return None
    values = sorted(values)
    return {"count":len(values), "sumMs":round(sum(values)/1000,3),
            "medianMs":round(statistics.median(values)/1000,3),
            "p95Ms":round(values[math.ceil(.95*len(values))-1]/1000,3),
            "maxMs":round(values[-1]/1000,3)}


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("journey",type=Path)
    ap.add_argument("--output",type=Path,required=True)
    args=ap.parse_args()
    run=json.loads((args.journey/"results.json").read_text())
    starts={r["turn"]:r["started"] for r in run["turns"]}
    windows=[(starts[r["turn"]], starts[r["turn"]]+r["sendToOutputRequestMs"])
             for r in run["metrics"] if r.get("sendToOutputRequestMs") is not None]
    groups=collections.defaultdict(list)
    total_by_window=[0]*len(windows)
    for line in (args.journey/"host.log").open():
        if " TRACE operation=" not in line:
            continue
        fields={k:v.strip('"') for k,v in FIELDS.findall(line)}
        operation=fields.get("operation")
        if operation not in OPERATIONS or not fields.get("elapsed_us","").isdecimal():
            continue
        try:
            at=datetime.datetime.fromisoformat(line.split()[0]).timestamp()*1000
        except ValueError:
            continue
        match=next((i for i,(lo,hi) in enumerate(windows) if lo<=at<=hi),None)
        if match is None:
            continue
        elapsed=int(fields["elapsed_us"])
        groups[operation].append(elapsed)
        if operation!="snapshot":
            total_by_window[match]+=elapsed
    if not groups:
        raise SystemExit("No World-data trace events in measured windows")
    report={"journey":str(args.journey),"windows":windows,
            "byOperation":{k:summary(v) for k,v in sorted(groups.items())},
            "nonNestedWorldDataHostTimePerWindow":summary(total_by_window),
            "note":"Includes overlapping background reads and command admission/poll; not a SQL-only or critical-path measure. Snapshot rows overlap outer calls."}
    args.output.write_text(json.dumps(report,indent=2)+"\n")


if __name__=="__main__":
    main()
