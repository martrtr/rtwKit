"""Linux acceptance with three temporary application builds and a disposable signing key.

Set RTWKIT_SMOKE_ARTIFACTS as for launcher-smoke.mjs, then pass the Core repo
as the only argument. Builds into a dedicated target directory.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def run(root, work):
    key = work / "test.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "Ed25519", "-out", key], check=True)
    public = subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout", "-outform", "DER"])[-32:]
    build = ["cargo", "build", "--locked", "-p", "rintawa", "-p", "rintawa-launcher"]
    target = Path(os.environ.get("RTW_SIGNED_TARGET", work / "target")).resolve()
    builds = {}
    for number in (1, 2, 3):
        env = dict(os.environ, CARGO_TARGET_DIR=str(target), RINTAWA_UPDATE_KEY=public.hex(),
                   RINTAWA_BUILD_NUMBER=str(number), RINTAWA_BUILD_COMMIT=str(number) * 40,
                   RINTAWA_BUILD_CHANNEL="main")
        subprocess.run(build + ["--features", "self-update"], cwd=root, env=env, check=True)
        directory = work / str(number)
        directory.mkdir()
        for role in ("rintawa", "rintawa-launcher"):
            binary = shutil.copy(target / "debug" / role, directory)
            reported, policy = json.loads(subprocess.check_output([binary, "--build-info"]))
            assert reported == role and bytes(policy["key"]) == public
            assert policy["identity"]["build"] == number
            assert builds.setdefault(number, policy["identity"]) == policy["identity"]

    dummy = work / "dummy"
    dummy.write_bytes(b"test payload")

    def digest(path):
        with path.open("rb") as binary:
            return "sha256:" + hashlib.file_digest(binary, "sha256").hexdigest()

    for name, number in (("invalid", 2), ("equal", 1), ("foreign", 2), ("mixed", 2),
                         ("valid", 2), ("next", 3)):
        identity = builds[number].copy()
        if name == "foreign":
            identity["platform"] = "windows-x86_64"
        core = launcher = dummy
        if name in ("valid", "next", "mixed"):
            core = work / str(number) / "rintawa"
            launcher = work / ("1" if name == "mixed" else str(number)) / "rintawa-launcher"
        metadata = json.dumps(dict(identity=identity, core=digest(core), launcher=digest(launcher))).encode()
        message = work / "message"
        message.write_bytes(b"rintawa.application@1\n" + metadata)
        signature = subprocess.check_output(["openssl", "pkeyutl", "-sign", "-rawin", "-inkey", key, "-in", message])
        with zipfile.ZipFile(work / (name + ".rtw"), "w") as archive:
            archive.writestr("rtw.toml", 'format=1\ncontent="rintawa.application@1"\nentry="release.json"')
            archive.writestr("release.json", metadata)
            archive.writestr("signature.ed25519", bytes(64) if name == "invalid" else signature)
            archive.write(core, "bin/rintawa")
            archive.write(launcher, "bin/rintawa-launcher")
    key.unlink()
    check_interruption(work)
    subprocess.run(["node", Path(__file__).with_name("launcher-smoke.mjs")], check=True,
                   env=dict(os.environ, RTW_SIGNED_FIXTURES=str(work), RINTAWA_BINARY=str(work / "1/rintawa")))


def check_interruption(work):
    # Emulate interruption after the first rename. The new CLI must refuse normal
    # startup until the old launcher has finished and handed off to the new one.
    root = work / "interrupted"
    pending = root / ".rintawa-pending"
    pending.mkdir(parents=True)
    home = root / "home"
    home.mkdir(mode=0o700)
    with zipfile.ZipFile(work / "valid.rtw") as archive:
        for name in ("release.json", "signature.ed25519"):
            (pending / name).write_bytes(archive.read(name))
    shutil.copy(work / "2/rintawa", root)
    shutil.copy(work / "1/rintawa-launcher", root)
    shutil.copy(work / "2/rintawa-launcher", pending)
    result = subprocess.run([root / "rintawa", "--home", home, "launcher", "list"],
                            capture_output=True, timeout=10)
    assert result.returncode != 0 and b"incomplete application update" in result.stderr
    # A running Home lets the resumed launcher signal activation and exit.
    with (home / "launch.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        subprocess.run([root / "rintawa-launcher", "--home", home], check=True, timeout=15)
    assert (home / "launch.request").exists() and not pending.exists()
    for name in ("rintawa", "rintawa-launcher"):
        subprocess.run(["cmp", "-s", root / name, work / "2" / name], check=True)
    print("PASS CLI refused a partial installation and the old launcher completed it", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="rtw-release-") as directory:
        run(Path(sys.argv[1]).resolve(), Path(directory))
