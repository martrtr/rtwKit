#!/usr/bin/env python3
"""Summarize opt-in Core timing events in traced browser pre-HTTP windows.

Directed, uniquely correlated and fully consumed single-provider requests only.
Overlapping request durations are not an additive critical path.
"""
import argparse
import collections
import datetime
import json
import math
import re
import statistics
import tomllib
from pathlib import Path

FIELDS = re.compile(r'([A-Za-z_]+)=("[^"]*"|Some\(\d+\)|None|[^\s]+)')

def parse(line):
    if " TRACE stage=" not in line:
        return None
    try:
        wall_ms = datetime.datetime.fromisoformat(line.split()[0]).timestamp() * 1000
    except ValueError:
        return None
    row = {key: (int(value) if value.isdecimal() else value.strip('"'))
           for key, value in FIELDS.findall(line)}
    row["wall_ms"] = wall_ms
    return row

def stats(values):
    values = sorted(values)
    if not values:
        return {"count": 0}
    return {"count":len(values), "median_ms":round(statistics.median(values)/1000,3),
            "p95_ms":round(values[math.ceil(len(values)*0.95)-1]/1000,3),
            "max_ms":round(values[-1]/1000,3)}

def some(value):
    if isinstance(value,str) and value.startswith("Some("):
        return int(value[5:-1])
    return None

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("journey", type=Path)
    ap.add_argument("--output",type=Path,required=True)
    ap.add_argument("--window",choices=("first","public-output"),default="first",help="end window at first request or first public output request")
    args=ap.parse_args()
    results=json.loads((args.journey/"results.json").read_text())
    starts={r["turn"]:r["started"] for r in results["turns"]}
    end_field="sendToOutputRequestMs" if args.window=="public-output" else "sendToFirstRequestMs"
    windows=[(starts[r["turn"]],starts[r["turn"]]+r[end_field])
             for r in results["metrics"] if r.get(end_field) is not None]
    def active(row):
        return any(lo<=row["wall_ms"]<=hi for lo,hi in windows)

    outgoing=collections.defaultdict(lambda:collections.defaultdict(list))
    incoming=collections.defaultdict(lambda:collections.defaultdict(list))
    admitted=collections.defaultdict(list)
    ingress=collections.defaultdict(list)
    dequeued=collections.defaultdict(list)
    names={}
    # Resolve only composition metadata in this isolated journey, never
    # profile payloads or user data. Without metadata retain opaque instance.
    package_names={}
    for file in [args.journey/'home/profiles/baseline.toml', *(args.journey/'home/worlds').glob('*/composition.toml')]:
        if not file.is_file(): continue
        for activation in tomllib.loads(file.read_text()).get('activations',[]):
            package_names[activation['instance-id']]=activation['subject']
    callbacks=collections.defaultdict(list)
    sweep_finish=[]; sweep_lateness=[]; tasks=[]; sweep_gaps=[]
    earliest=None; last_finish=None
    with (args.journey/"host.log").open() as log:
        for line in log:
            row=parse(line)
            if not row: continue
            stage=row["stage"]
            if stage=="task_callback":
                names[row["activation"]]=row["instance"]+"/"+row["component"]
                if active(row):
                    tasks.append(row["due_late_us"])
                    callbacks[(package_names.get(row["instance"],row["instance"]),row["component"])].append(row["elapsed_us"])
            if stage=="sweep_start":
                earliest=None
                if active(row) and last_finish is not None:
                    sweep_gaps.append(max(0,(row["wall_ms"]-last_finish)*1000))
            elif stage=="component_poll":
                delay=some(row.get("next_delay_us"))
                if delay is not None:
                    due=row["wall_ms"]*1000+delay
                    earliest=due if earliest is None else min(earliest,due)
            elif stage=="sweep_finish":
                last_finish=row["wall_ms"]
                if active(row):
                    sweep_finish.append(row["elapsed_us"])
                    reported=some(row.get("next_delay_us"))
                    if reported is not None and earliest is not None:
                        sweep_lateness.append(max(0,reported-max(0,earliest-row["wall_ms"]*1000)))
            if "mono_us" not in row: continue
            if "outgoing" in row: outgoing[row["outgoing"]][stage].append(row)
            if "incoming" in row: incoming[row["incoming"]][stage].append(row)
            if stage=="admitted" and row["expected_activation"]>0 and active(row):
                admitted[(row["caller_activation"],row["deadline_ns"],row["expected_activation"])].append(row)
            elif stage=="ingress":
                ingress[(row["caller_activation"],row["deadline_ns"],row["expected_activation"])].append(row)
            elif stage=="reply_dequeued":
                dequeued[(row["caller_activation"],row["deadline_ns"],row["provider_activation"])].append(row)

    intervals=collections.defaultdict(list); by_route=collections.defaultdict(list)
    negative_replies=[]
    excluded=collections.Counter(); matched=0
    def exactly(rows,stage):
        values=rows.get(stage,[])
        if len(values)!=1: raise ValueError(stage)
        return values[0]["mono_us"]
    for key,rows in admitted.items():
        try:
            if len(rows)!=1 or len(ingress[key])!=1 or len(dequeued[key])!=1:
                raise ValueError("ambiguous_or_missing_route")
            a=rows[0]; i=ingress[key][0]; ret=dequeued[key][0]
            out=outgoing[a["outgoing"]]; inc=incoming[i["incoming"]]
            consumed=out["result_consumed"]
            if len(consumed)!=1 or not active(consumed[0]): raise ValueError("not_consumed_in_window")
            collected=out.get("reply_collected",[])
            successful=[r for r in collected if r.get("success")=="true"]
            if len(successful)!=1: raise ValueError("missing_or_multiple_successful_replies")
            reply_time=successful[0]["mono_us"]
            points={
                "admission_to_worker": exactly(out,"begin_dequeued")-a["mono_us"],
                "worker_to_get": exactly(out,"zenoh_get_start")-exactly(out,"begin_dequeued"),
                "broker_to_ingress": i["mono_us"]-exactly(out,"zenoh_get_start"),
                "owner_wait": exactly(inc,"checked_out")-i["mono_us"],
                "owner_processing": exactly(inc,"reply_accepted")-exactly(inc,"checked_out"),
                "reply_worker_wait": ret["mono_us"]-exactly(inc,"reply_accepted"),
                "reply_transfer": reply_time-ret["mono_us"],
                "reply_completion": exactly(out,"reply_done")-reply_time,
                "caller_wait": exactly(out,"result_consumed")-max(exactly(out,"reply_done"),exactly(out,"dispatch_finished")),
                "total":exactly(out,"result_consumed")-a["mono_us"]
            }
            if any(x<0 for x in points.values()): raise ValueError("negative_interval")
            for label,value in points.items(): intervals[label].append(value)
            by_route[(names.get(key[0],str(key[0])),names.get(key[2],str(key[2])))].append(points["total"])
            negative_replies.append(sum(r.get("success")=="false" for r in collected))
            matched+=1
        except ValueError as exc:
            excluded[str(exc)]+=1
    summary={"journey":str(args.journey),"window":args.window,"windows":windows,"matched":matched,
             "excluded":dict(excluded),"negative_replies":{"total":sum(negative_replies),"queries_with_negative_replies":sum(n>0 for n in negative_replies),"max_per_query":max(negative_replies,default=0)},"intervals":{k:stats(v) for k,v in intervals.items()},
             "routes":[{"caller":a,"provider":b,**stats(v)} for (a,b),v in by_route.items()],
             "runtime":{"sweep_elapsed":stats(sweep_finish),"sweep_gap":stats(sweep_gaps),
                        "stale_relative_delay":stats(sweep_lateness),"task_due_late":stats(tasks),
                        "callbacksByComponent":[{"package":a,"component":b,"sum_ms":round(sum(v)/1000,3),**stats(v)} for (a,b),v in sorted(callbacks.items(),key=lambda kv:-sum(kv[1]))]},
             "notes":"Only unique directed requests with one successful reply started and consumed in the selected pre-HTTP window; negative replies counted separately. Timings overlap; no additive critical-path claim. Tracing overhead and wall/monotonic clock alignment are limitations."}
    args.output.write_text(json.dumps(summary,indent=2)+"\n")
    print(json.dumps({k:summary[k] for k in ["matched","excluded","negative_replies","intervals","runtime"]},indent=2))

if __name__=="__main__":main()
