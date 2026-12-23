#!/usr/bin/env python3
"""Test recipe: two real copies of the same AI RTW, one selected default role."""
import argparse
from contextlib import closing
from io import BytesIO
import json
import hashlib
from pathlib import Path
import sqlite3
import tempfile
import zipfile
import runpy
archive_entry = runpy.run_path(str(Path(__file__).with_name('build-roleplay-template.py')))['archive_entry']


def build(source: Path, output: Path, external_probe: Path | None = None):
    if output.exists():
        raise FileExistsError(output)
    with zipfile.ZipFile(source) as package:
        files = {name: package.read(name) for name in package.namelist()}
    descriptor = json.loads(files['template.json'])
    original = next(row for row in descriptor['components'] if row['slot'] == 'ai-provider')
    descriptor['components'].append({**original, 'slot': 'ai-secondary', 'defaultSlot': False})
    grants = descriptor['composition']['requestedGrants']
    grants.extend({**row, 'slot': 'ai-secondary'} for row in list(grants) if row['slot'] == 'ai-provider')
    if external_probe is not None:
        data = external_probe.read_bytes()
        digest = 'sha256:' + hashlib.sha256(data).hexdigest()
        descriptor['components'].append({'slot': 'external-probe', 'artifact': digest,
                                         'packageId': 'example.external-inference-sdk', 'version': '0.1.0', 'enabled': True})
        descriptor['artifacts'].append({'digest': digest, 'path': 'extensions/external-probe.rtw'})
        grants.extend({'slot': 'external-probe', 'componentId': component, 'permission': 'background-task'} for component in ['backend', 'alternate'])
        files['extensions/external-probe.rtw'] = data
    # Explicit test policy: Chat UI may call A; B starts without its grant.
    with tempfile.TemporaryDirectory(prefix='rtw-two-ai-seed-') as temporary:
        seed = Path(temporary) / 'seed.sqlite'
        seed.write_bytes(files[descriptor['seed']])
        with closing(sqlite3.connect(str(seed))) as database:
            key = 'rintawa.ai-provider.admission'
            row = database.execute('SELECT item,data FROM properties WHERE name=? AND version=2', (key,)).fetchone()
            if row is None:
                raise ValueError('build the current roleplay seed with admission@2 first')
            item, raw = row
            admission = json.loads(raw)
            admission['entries'].append({'target': {'instanceId': 'ai-provider', 'componentId': 'backend'},
                                        'subject': {'instanceId': 'chat', 'componentId': 'ui'},
                                        'operations': ['generate']})
            database.execute('UPDATE properties SET data=? WHERE item=? AND name=? AND version=2',
                             (json.dumps(admission, separators=(',', ':')), item, key))
            database.commit()
            files[descriptor['seed']] = database.serialize()
    files['template.json'] = json.dumps(descriptor, sort_keys=True, separators=(',', ':')).encode()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        staged = Path(temporary) / 'fixture.rtw'
        with zipfile.ZipFile(staged, 'w') as package:
            for name, data in sorted(files.items()):
                package.writestr(*archive_entry(name, data))
        # Atomic no-replace publication; no partial output if authoring fails.
        import os
        os.link(staged, output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--external-probe', type=Path)
    args = parser.parse_args()
    build(args.source, args.output, args.external_probe)
