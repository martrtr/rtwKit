"""Assemble the desktop and embedded kits with digest-bound first-run selections."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parents[1]
local = runpy.run_path(str(ROOT / "scripts/local-run.py"))
WEB = {"rintawa.web.access.v1": "private"}
DESKTOP_TARGETS = {
    "linux-x86_64": "x86_64-unknown-linux-gnu",
    "windows-x86_64": "x86_64-pc-windows-gnu",
}
ANDROID_PLATFORMS = ("android-aarch64", "android-x86_64")
CONTRACT_LIMIT = 8192
CONTRACT_ID = re.compile(r"[A-Za-z0-9._-]{1,128}@([1-9][0-9]{0,9})")


def parse_contracts(data, name):
    """Apply the Hub declaration limits before checking provider coverage."""
    def unique_keys(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("duplicate field")
        return result

    try:
        value = json.loads(data.decode("utf-8"), object_pairs_hook=unique_keys)
        if not isinstance(value, dict) or set(value) - {"provides", "requires"}:
            raise ValueError("expected an object with only provides and requires")
        if not all(isinstance(entries, list) for entries in value.values()):
            raise ValueError("contract declarations must be arrays")
        tokens = value.get("provides", []) + value.get("requires", [])
        if len(tokens) > 64:
            raise ValueError("too many contracts")
        seen = set()
        for token in tokens:
            match = CONTRACT_ID.fullmatch(token) if isinstance(token, str) else None
            if not match or int(match[1]) > 4294967295 or token in seen:
                raise ValueError(f"invalid contract {token!r}")
            seen.add(token)
        return value
    except (ValueError, RecursionError) as error:
        raise ValueError(f"Invalid contracts.json in {name}: {error}") from error


def read_contracts(archive, name):
    try:
        info = archive.getinfo("contracts.json")
    except KeyError:
        return None
    if info.file_size > CONTRACT_LIMIT:
        raise ValueError(f"contracts.json in {name} exceeds {CONTRACT_LIMIT} bytes")
    return archive.read(info)


def revision(directory):
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=directory, text=True).strip()


def package_index(artifacts):
    grants = dict(local["BASELINE"])
    packages = []
    declarations = {}
    files = json.loads((artifacts / "sources.json").read_text())["artifacts"]
    for name, digest in sorted(files.items()):
        path = artifacts / name
        if path.name != name or local["digest"](path) != digest:
            raise ValueError(f"Unexpected artifact: {name}")
        entry = dict(file=name, digest=digest, bytes=path.stat().st_size)
        if name != "TextRoleplay.rtw":
            manifest = local["package_manifest"](path)
            entry.update(id=manifest["id"], version=manifest["version"])
            source = ROOT / "packages" / path.stem / "contracts.json"
            if source.is_file() and source.stat().st_size > CONTRACT_LIMIT:
                raise ValueError(f"contracts.json in {name} exceeds {CONTRACT_LIMIT} bytes")
            expected = source.read_bytes() if source.is_file() else None
            with zipfile.ZipFile(path) as archive:
                declaration = read_contracts(archive, name)
            if declaration != expected:
                raise ValueError(f"contracts.json in {name} differs from its package source")
            if declaration is not None:
                declarations[digest] = parse_contracts(declaration, name)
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
    if grants or "TextRoleplay.rtw" not in files:
        raise ValueError("Incomplete kit")
    template = next(row for row in packages if row["file"] == "TextRoleplay.rtw")
    verify_contracts(packages, declarations, "kit")
    verify_contracts([row for row in packages if "runtime" in row], declarations, "General")
    template["hub"] = "martrtr/text-roleplay"
    template["requires"] = verify_template(artifacts / template["file"], packages, declarations)
    return packages


def verify_contracts(packages, declarations, scope):
    declared = [(row["file"], declarations[row["digest"]]) for row in packages if row["digest"] in declarations]
    provided = {token for _, contracts in declared for token in contracts.get("provides", [])}
    for name, contracts in declared:
        missing = set(contracts.get("requires", [])) - provided
        if missing:
            raise ValueError(f"Missing contract providers in {scope} for {name}: {', '.join(sorted(missing))}")


def verify_template(path, packages, declarations):
    """A cached template may be signed only alongside its exact inputs."""
    by_path = {"extensions/" + row["file"]: row for row in packages if "id" in row}
    with zipfile.ZipFile(path) as archive:
        doc = json.loads(archive.read("template.json"))
        expected = {c["artifact"] for c in doc["components"] + doc["hostRequirements"]}
        embedded = {a["digest"] for a in doc["artifacts"]}
        if not expected or expected != embedded:
            raise ValueError("Incomplete template dependencies")
        enabled = {c["artifact"] for c in doc["components"] if c["enabled"]}
        required = {}
        world = []
        for art in doc["artifacts"]:
            row = by_path[art["path"]]
            with archive.open(art["path"]) as stream:
                digest = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
            if row["digest"] != digest or art["digest"] != digest:
                raise ValueError(f"Stale template dependency: {row['file']}")
            if "runtime" in row:
                required[row["id"]] = digest
            if digest in enabled:
                world.append(row)
        verify_contracts(world, declarations, "Text Roleplay")
    return required


def embedded_artifacts(core):
    os.environ["RTWKIT_BROWSER_TARGET"] = "embedded"
    return local["build_kit"](core, ROOT, output=ROOT / "target/embedded-kit")


def embedded(core, output):
    artifacts = embedded_artifacts(core)
    packages = [row for row in package_index(artifacts) if "id" in row]
    kit = output / "kit"
    kit.mkdir(parents=True, exist_ok=True)
    for entry in packages:
        name = entry["file"]
        shutil.copyfile(artifacts / name, kit / name)
    (kit / "manifest.json").write_text(json.dumps(packages, sort_keys=True))


def validate(core, artifacts, packages, *, desktop_platform=None):
    if desktop_platform:
        with zipfile.ZipFile(artifacts / "web-ui.rtw") as web:
            descriptor = tomllib.loads(web.read("browser.toml").decode())
            executable = descriptor["platforms"][desktop_platform]["executable"]
            with web.open(executable) as program:
                magic = b"MZ" if desktop_platform == "windows-x86_64" else b"\x7fE"
                if program.read(2) != magic:
                    raise ValueError(f"Invalid browser binary for {desktop_platform}")
    else:
        for row in packages:
            if "id" in row:
                manifest = local["package_manifest"](artifacts / row["file"])
                if any(component["target"] == "rintawa.runtime.native@1"
                       for component in manifest["components"]):
                    raise ValueError(f"Unexpected native component in {row['file']}")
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
        # The catalog also lists unusable templates. Try the exact candidate
        # in this disposable Home before signing the kit.
        template = next(row["digest"] for row in packages if row["file"] == "TextRoleplay.rtw")
        subprocess.run([core, "--home", home, "world-create", "--template", template,
                        "--approve-runtime-permissions"], check=True, timeout=90)


def assemble(core, artifacts, output, core_commit, platforms, channel, *, desktop_platform=None):
    packages = package_index(artifacts)
    validate(core, artifacts, packages, desktop_platform=desktop_platform)
    archive_dir = output / "archives"
    archive_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as staging:
        bundle = Path(staging) / "kit.zip"
        with zipfile.ZipFile(bundle, "w") as archive:
            archive.write(ROOT / "web/ui/src/brand-logo.png", "icon.png")
            for entry in packages:
                name, digest = entry["file"], entry["digest"]
                path = artifacts / name
                asset = archive_dir / (digest[7:] + ".rtw")
                if not asset.exists() or local["digest"](asset) != digest:
                    shutil.copyfile(path, asset)
                archive.write(path, name)
        checksum = local["digest"](bundle)
        size = bundle.stat().st_size
        bundle.replace(archive_dir / (checksum[7:] + ".zip"))

    doc = dict(format=1, channel=channel, commit=revision(ROOT), core=core_commit,
               packages=packages, bytes=size, digest=checksum)
    if desktop_platform:
        doc.update(frontend=["web-ui.rtw", "browser"], updater=["package-manager.rtw", "backend"])
    for platform in platforms:
        directory = output / platform
        directory.mkdir(exist_ok=True)
        manifest = dict(doc, platform=platform)
        (directory / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":"), sort_keys=True))


if __name__ == "__main__":
    checkout = Path(sys.argv[1]).resolve()
    if (checkout / "crates/extension-engine/wit/engine.wit").read_bytes() != (ROOT / "wit/engine.wit").read_bytes():
        raise SystemExit("Core and kit WIT must match")
    channel = os.environ.get("GITHUB_REF_NAME", "dev")
    if channel not in ("main", "dev"):
        raise SystemExit("Expected a main or dev release")
    binary = local["build_core"](checkout, "dev")
    output = Path(sys.argv[2])
    if sys.argv[3:] == ["--embedded"]:
        embedded(binary, output)
        sys.exit(0)
    core_commit = revision(checkout)
    for platform, target in DESKTOP_TARGETS.items():
        os.environ["RTWKIT_BROWSER_TARGET"] = target
        directory = local["build_kit"](binary, ROOT)
        assemble(binary, directory, output, core_commit, (platform,), channel,
                 desktop_platform=platform)
    assemble(binary, embedded_artifacts(binary), output, core_commit, ANDROID_PLATFORMS, channel)
