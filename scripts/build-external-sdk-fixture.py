#!/usr/bin/env python3
"""Build an independent consumer from a pinned Git checkout, without copying WIT or SDK code."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def build(repository: str, revision: str, output: Path):
    with tempfile.TemporaryDirectory(prefix='external-inference-sdk-') as temp:
        project = Path(temp)
        shutil.copytree(ROOT / 'scripts/fixtures/external-inference/src', project / 'src')
        dependencies = '\n'.join(f'rintawa-{name} = {{ git = {json.dumps(repository)}, rev = {json.dumps(revision)} }}' for name in ('guest-sdk', 'domain-operations', 'execution-contracts', 'inference-contracts'))
        (project / 'Cargo.toml').write_text(f'''[package]
name = "external-inference-sdk-fixture"
version = "0.1.0"
edition = "2024"
[lib]
crate-type = ["cdylib"]
[dependencies]
serde_json = "1"
{dependencies}
''')
        subprocess.run(['cargo', 'build', '--release', '--target', 'wasm32-unknown-unknown'], cwd=project, check=True)
        wasm = project / 'backend.wasm'
        subprocess.run([ROOT / 'target/debug/rtwkit-componentize', project / 'target/wasm32-unknown-unknown/release/external_inference_sdk_fixture.wasm', wasm], check=True)
        alternate = project / 'alternate'
        (alternate / 'src').mkdir(parents=True)
        shutil.copy2(project / 'src/alternate.rs', alternate / 'src/lib.rs')
        (alternate / 'Cargo.toml').write_text((project / 'Cargo.toml').read_text().replace('external-inference-sdk-fixture', 'external-inference-sdk-alternate'))
        subprocess.run(['cargo', 'build', '--release', '--target', 'wasm32-unknown-unknown', '--target-dir', str(project / 'target')], cwd=alternate, check=True)
        alternate_wasm = project / 'alternate.wasm'
        subprocess.run([ROOT / 'target/debug/rtwkit-componentize', project / 'target/wasm32-unknown-unknown/release/external_inference_sdk_alternate.wasm', alternate_wasm], check=True)
        with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as package:
            package.writestr('contracts.json', json.dumps({'provides': ['rintawa.inference.text@2']}))
            package.writestr('rtw.toml', 'format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
            package.writestr('manifest.toml', '''id = "example.external-inference-sdk"
name = "External inference SDK fixture"
version = "0.1.0"
sdk = "^0.0"
[[components]]
id = "backend"
kind = "runtime"
target = "rintawa.runtime.wasm-component@1"
entry = "backend.wasm"
[components.permissions]
runtime = ["background-task"]
[[components]]
id = "alternate"
kind = "runtime"
target = "rintawa.runtime.wasm-component@1"
entry = "alternate.wasm"
[components.permissions]
runtime = ["background-task"]
''')
            package.write(wasm, 'backend.wasm')
            package.write(alternate_wasm, 'alternate.wasm')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository', help='Git URL containing the SDK libraries')
    parser.add_argument('revision')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    build(args.repository, args.revision, args.output)
