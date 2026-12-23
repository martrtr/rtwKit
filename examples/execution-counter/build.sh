#!/usr/bin/env bash
set -euo pipefail
example_root="$(cd "$(dirname "$0")" && pwd)"
repository_root="$(cd "$example_root/../.." && pwd)"
cd "$repository_root"
mkdir -p "$example_root/build/rtw"
cargo build --offline --locked --release --target wasm32-unknown-unknown --target-dir "$repository_root/target" --manifest-path "$example_root/Cargo.toml"
cargo run --offline --quiet --locked -p rtwkit-componentize -- "$repository_root/target/wasm32-unknown-unknown/release/rintawa_execution_counter_example.wasm" "$example_root/build/rtw/backend.wasm"
python3 - "$repository_root" "$example_root" <<'PY'
from pathlib import Path
import json,sys
root,example=map(Path,sys.argv[1:]);output=example/'build/rtw'
(output/'rtw.toml').write_text('format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
(output/'manifest.toml').write_text('''id = "example.execution-counter"
name = "Execution counter example"
version = "0.1.0"
sdk = "^0.0"
[[components]]
id = "backend"
kind = "runtime"
target = "rintawa.runtime.wasm-component@1"
entry = "backend.wasm"
[components.permissions]
runtime = ["background-task"]
''')
acl=next(p['schema'] for p in json.loads((root/'packages/execution/build/rtw/world-portability.json').read_text())['properties'] if p['key']=='rintawa.execution.admission@1')
properties=[{'key':key,'componentId':'backend','schema':{'type':'object'},'assetRefs':'native','portable':True, 'instanceRefs':['/runnerInstance'] if key=='example.counter.config@1' else []} for key in ['example.counter.config@1','example.counter.state@1','example.counter.report@1']]
properties.append({'key':'example.counter.admission@1','componentId':'backend','schema':acl,'assetRefs':'native','portable':True,'instanceRefs':['/entries/*/subject/instanceId']})
(output/'world-portability.json').write_text(json.dumps({'format':1,'properties':properties}))
PY

python3 - "$repository_root" "$example_root" <<'PYCODE'
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
import sys
root,example=map(Path,sys.argv[1:]);out=example/'build/artifacts';out.mkdir(exist_ok=True)
for name,source in [('runner',root/'packages/execution/build/rtw'),('counter',example/'build/rtw')]:
    with ZipFile(out/(name+'.rtw'),'w',compression=ZIP_DEFLATED) as archive:
        for path in sorted(source.rglob('*')):
            if not path.is_file():continue
            entry=ZipInfo(path.relative_to(source).as_posix(),(1980,1,1,0,0,0));entry.compress_type=ZIP_DEFLATED;entry.external_attr=0o100644<<16
            archive.writestr(entry,path.read_bytes())
print(out)
PYCODE
