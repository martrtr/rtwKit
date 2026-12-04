#!/usr/bin/env python3
"""Add an actor-state contributor to an unpublished exported roleplay seed.

Never edits an installed World, existing artifact, or schema. State can be
authored once concrete actor and conversation IDs exist in the fixture World.
"""
from contextlib import closing
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import argparse
import hashlib
import json
import sqlite3
import tempfile
import uuid

ROOT = "d855f299-69ac-44a6-85b3-60145af62bdd"
PROFILE = "12c0a39c-7cba-4b90-bcbf-ceb446ac0788"
SLOT = "actor-state"


def extend(source, addon, output):
    if output.exists():
        raise FileExistsError(output)
    with ZipFile(source) as z:
        files = {name: z.read(name) for name in z.namelist()}
    data = addon.read_bytes()
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    with ZipFile(BytesIO(data)) as z:
        definitions = json.loads(z.read("world-portability.json"))["properties"]
    doc = json.loads(files["template.json"])
    if any(row["slot"] == SLOT for row in doc["components"]):
        raise ValueError("actor-state already installed in template")
    doc["components"].append({
        "slot": SLOT, "artifact": digest, "packageId": "example.execution-actor-state",
        "version": "0.1.0", "enabled": True,
    })
    path = "extensions/actor-state.rtw"
    doc["artifacts"].append({"digest": digest, "path": path})
    doc["composition"]["requestedGrants"].append({
        "slot": SLOT, "componentId": "backend", "permission": "background-task",
    })
    files[path] = data
    with tempfile.TemporaryDirectory(prefix="actor-state-template-") as temporary:
        seed = Path(temporary) / "seed.sqlite"
        seed.write_bytes(files[doc["seed"]])
        with closing(sqlite3.connect(seed)) as db:
            db.execute("PRAGMA foreign_keys=ON")

            def read(item, name, version=1):
                return json.loads(db.execute(
                    "SELECT data FROM properties WHERE item=? AND name=? AND version=?",
                    (uuid.UUID(item).bytes, name, version),
                ).fetchone()[0])

            def update(item, name, value, version=1):
                db.execute("UPDATE properties SET data=? WHERE item=? AND name=? AND version=?",
                           (json.dumps(value, sort_keys=True, separators=(",", ":")),
                            uuid.UUID(item).bytes, name, version))

            for declaration in definitions:
                name = declaration["key"].removesuffix("@1")
                db.execute("INSERT INTO property_registry(name,version,schema) VALUES(?,1,?)",
                           (name, json.dumps(declaration["schema"], sort_keys=True, separators=(",", ":"))))
            db.execute("INSERT INTO properties(item,name,version,data) VALUES(?,?,1,?)",
                       (uuid.UUID(ROOT).bytes, "example.actor-state.admission",
                        json.dumps({"revision": "1", "entries": [{
                            "subject": {"instanceId": "execution", "componentId": "backend"},
                            "operations": ["collect", "revalidate"],
                        }]})))
            profile = read(PROFILE, "rintawa.execution.profile", 2)
            profile["bindings"].append({
                "key": SLOT, "target": {
                    "instanceId": SLOT, "componentId": "backend",
                    "point": "rintawa/execution-call/v1",
                    "contract": {"id": "example.actor-state", "version": 1},
                }, "operations": ["collect", "revalidate"], "effect": "read",
                "inputSchema": "rintawa.context.request@1", "outputSchema": "rintawa.context.result@1",
            })
            update(PROFILE, "rintawa.execution.profile", profile, 2)
            configuration = read(ROOT, "rintawa.chat.execution")
            configuration["config"]["context"].append({
                "binding": SLOT, "phase": "output", "required": True,
                "projection": {"capture": False, "subjects": True, "contextRefs": True,
                               "relatedRefs": False, "history": True},
                "budgetBytes": 4096,
            })
            update(ROOT, "rintawa.chat.execution", configuration)
            db.commit()
            if db.execute("PRAGMA integrity_check").fetchone() != ("ok",) or list(db.execute("PRAGMA foreign_key_check")):
                raise ValueError("invalid seed")
            files[doc["seed"]] = db.serialize()
    files["template.json"] = json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as z:
        for name, data in sorted(files.items()):
            entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.compress_type = ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            z.writestr(entry, data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("addon", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    extend(args.source, args.addon, args.output)
