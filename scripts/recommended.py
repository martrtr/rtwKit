"""Assemble the tested desktop kits and its digest-bound first-run selections."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parents[1]
local = runpy.run_path(str(ROOT / "scripts/local-run.py"))
WEB = {"rintawa.web.port.v1": "0", "rintawa.web.access.v1": "private"}


def revision(directory):
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=directory, text=True).strip()


def assemble(core, artifacts, output, core_commit, platform, channel):
    # Local development deliberately leaves Package Manager permissions interactive.
    # The installer reviews the signed selection before initializing a new Home.
    grants = dict(local["BASELINE"])
    grants["package-manager"] = {
        "backend": ["background-task", "composition-read", "composition-write",
                    "runtime-policy-read", "world-session-read", "world-session-write",
                    "asset-import", "native-action", "http-request",
                    "websocket-connect", "component-secret"],
        "ui": ["background-task", "asset-read"], "settings": ["background-task"],
    }
    packages = []
    files = json.loads((artifacts / "sources.json").read_text())["artifacts"]
    output.mkdir(parents=True, exist_ok=True)
    archive_dir = output.parent / "archives"
    archive_dir.mkdir(exist_ok=True)
    bundle = output / "kit.zip"
    with zipfile.ZipFile(bundle, "w") as archive:
        archive.write(ROOT / "web/ui/src/brand-logo.png", "icon.png")
        for name, digest in sorted(files.items()):
            path = artifacts / name
            if path.name != name or local["digest"](path) != digest:
                raise ValueError(f"Unexpected artifact: {name}")
            entry = dict(file=name, digest=digest, bytes=path.stat().st_size)
            # Portable packages are identical across platforms. Publish once.
            asset = archive_dir / (digest[7:] + ".rtw")
            if not asset.exists() or local["digest"](asset) != digest:
                shutil.copyfile(path, asset)
            if name != "TextRoleplay.rtw":
                manifest = local["package_manifest"](path)
                entry.update(id=manifest["id"], version=manifest["version"])
                if path.stem in grants:
                    entry["runtime"] = grants.pop(path.stem)
                    if name == "web-runtime.rtw":
                        entry["preferences"] = {"runtime": WEB}
                    declared = {c["id"]: c.get("permissions", {}).get("runtime", [])
                                for c in manifest["components"]}
                    for part, rights in entry["runtime"].items():
                        if not set(rights).issubset(declared[part]):
                            raise ValueError(f"Undeclared permissions in {name}/{part}")
            packages.append(entry)
            archive.write(path, name)
    if grants or "TextRoleplay.rtw" not in files:
        raise ValueError("Incomplete desktop kit")
    browser = next(row for row in packages if row["file"] == "web-ui.rtw")
    with zipfile.ZipFile(artifacts / browser["file"]) as web:
        descriptor = tomllib.loads(web.read("browser.toml").decode())
        executable = descriptor["platforms"][platform]["executable"]
        with web.open(executable) as program:
            if program.read(2) != (b"MZ" if platform == "windows-x86_64" else b"\x7fE"):
                raise ValueError(f"Invalid browser binary for {platform}")
    with tempfile.TemporaryDirectory() as scratch:
        home = Path(scratch) / "home"
        home.mkdir(mode=0o700)
        local["sync_home"](core, home, artifacts)
        profile = home / "profiles/baseline.toml"
        runtime = next(row["instance-id"] for row in tomllib.loads(profile.read_text())["activations"]
                       if row["subject"] == "rintawa.rtwkit.web-runtime")
        with profile.open("a") as stream:
            for key, value in WEB.items():
                stream.write(f'\n[[preferences]]\nscope-id="host"\ninstance-id="{runtime}"\n'
                             f'component-id="runtime"\nkey="{key}"\nvalue="{value}"\n')
        subprocess.run([core, "--home", home, "run", "--once"], check=True, timeout=90)
        templates = subprocess.check_output([core, "--home", home, "template-list"], text=True)
        if files["TextRoleplay.rtw"] not in templates:
            raise ValueError("Text Roleplay missing from library")
    doc = dict(format=1, platform=platform, channel=channel, commit=revision(ROOT),
               core=core_commit, packages=packages, bytes=bundle.stat().st_size,
               digest=local["digest"](bundle), frontend=["web-ui.rtw", "browser"],
               updater=["package-manager.rtw", "backend"])
    (output / "manifest.json").write_text(json.dumps(doc, separators=(",", ":"), sort_keys=True))


if __name__ == "__main__":
    checkout = Path(sys.argv[1]).resolve()
    if (checkout / "crates/extension-engine/wit/engine.wit").read_bytes() != (ROOT / "wit/engine.wit").read_bytes():
        raise SystemExit("Core and kit WIT must match")
    channel = os.environ.get("GITHUB_REF_NAME", "dev")
    if channel not in ("main", "dev"):
        raise SystemExit("Expected a main or dev release")
    binary = local["build_core"](checkout, "dev")
    output = Path(sys.argv[2])
    for platform, target in (("linux-x86_64", "x86_64-unknown-linux-gnu"),
                             ("windows-x86_64", "x86_64-pc-windows-gnu")):
        os.environ["RTWKIT_BROWSER_TARGET"] = target
        directory = local["build_kit"](binary, ROOT)
        assemble(binary, directory, output / platform, revision(checkout), platform, channel)
