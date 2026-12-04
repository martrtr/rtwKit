#!/usr/bin/env python3
"""Diagnostic replay of a synthetic recorded local-model group reply.

No live user history, external API, or application mutation. Compare the
same model/options with only the model-visible transcript presentation changed.
"""
import argparse
import copy
import json
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:11434"
MODEL = "qwen3.5:4b-q4_K_M"
DIGEST = "d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04"


def request(path, value=None):
    data = json.dumps(value).encode() if value is not None else None
    req = urllib.request.Request(BASE + path, data=data,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as response:
        return json.load(response)


def variant(body, mode):
    body=copy.deepcopy(body)
    rows=body["messages"]
    index, transcript=next((i,json.loads(m["content"])["publicTranscript"])
                            for i,m in enumerate(rows) if m["content"].startswith('{"publicTranscript":'))
    if mode=="role-aligned":
        history=[]
        for row in transcript:
            if row["ownReply"]:
                history.append({"role":"assistant","content":row["text"]})
            else:
                role="player" if row["role"]=="user" else "other participant"
                history.append({"role":"user","content":f'{row["speaker"]} ({role}, {row["speakerId"]}): {row["text"]}'})
        rows[index:index+1]=history
    elif mode=="latest-stimulus":
        previous, latest=transcript[:-1],transcript[-1]
        rows[index]["content"]=json.dumps({"publicTranscript":previous},ensure_ascii=False,separators=(",",":"))
        rows.insert(index+1,{"role":"user","content":json.dumps({"latestPublicEvent":latest},ensure_ascii=False,separators=(",",":"))})
        rows[-1]["content"] += " Respond to the meaning of latestPublicEvent with a new thought or action from your selected persona. Never reuse its phrasing or claim its speaker's action as yours."
    else:
        raise ValueError(mode)
    body["stream"]=False
    return body


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("results",type=Path)
    ap.add_argument("--turn",type=int,required=True)
    ap.add_argument("--output-index",type=int,required=True)
    ap.add_argument("--output",type=Path,required=True)
    args=ap.parse_args()
    assert (args.results.parent/"fixture.json").exists(),"requires synthetic paired fixture"
    run=json.loads(args.results.read_text())
    original=[r for r in run["requests"] if r.get("turn")==args.turn and r.get("kind")=="output"][args.output_index]
    body=original["nativeBody"]
    assert body["model"]==MODEL and body["options"]["seed"]==42 and body["options"]["temperature"]==0
    model=next(m for m in request("/api/tags")["models"] if m["name"]==MODEL)
    assert model["digest"]==DIGEST
    report={"model":model,"recordedBaseline":{"request":body,"content":original["content"],"usage":original["usage"]},"variants":[]}
    for mode in ("role-aligned","latest-stimulus"):
        outgoing=variant(body,mode)
        response=request("/api/chat",outgoing)
        report["variants"].append({"mode":mode,"request":outgoing,"content":response["message"]["content"],
                                   "usage":{k:response.get(k) for k in ("prompt_eval_count","eval_count","total_duration","prompt_eval_duration","eval_duration","done_reason")}})
        args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2))
        print("complete",mode,flush=True)


if __name__=="__main__":
    main()
