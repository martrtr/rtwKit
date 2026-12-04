"""Package the additive actor-state owner and its portable property schemas."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json

here = Path(__file__).resolve().parent
root = here.parents[1]
out = here / "build/rtw"
(out / "manifest.toml").write_text("""id = "example.execution-actor-state"
name = "Execution actor-state example"
version = "0.1.0"
sdk = "^0.0"
[[components]]
id = "backend"
kind = "runtime"
target = "rintawa.runtime.wasm-component@1"
entry = "backend.wasm"
[components.permissions]
runtime = ["background-task"]
""")
(out / "rtw.toml").write_text('format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
acl = next(p["schema"] for p in json.loads(
    (root / "packages/execution/build/rtw/world-portability.json").read_text()
)["properties"] if p["key"] == "rintawa.execution.admission@1")
schema = json.loads((here / "state.json").read_text())
properties = [
    {"key": "example.actor-state.state@1", "componentId": "backend",
     "schema": schema, "portable": True, "assetRefs": "native"},
    {"key": "example.actor-state.admission@1", "componentId": "backend",
     "schema": acl, "portable": True, "assetRefs": "native",
     "instanceRefs": ["/entries/*/subject/instanceId"]},
]
(out / "world-portability.json").write_text(json.dumps({"format": 1, "properties": properties}))
artifact = out.parent / "actor-state.rtw"
with ZipFile(artifact, "w", compression=ZIP_DEFLATED) as z:
    for path in sorted(out.iterdir()):
        entry = ZipInfo(path.name, (1980, 1, 1, 0, 0, 0))
        entry.compress_type = ZIP_DEFLATED
        entry.external_attr = 0o100644 << 16
        z.writestr(entry, path.read_bytes())
print(artifact)
