"""Linux acceptance with three temporary Core builds and a disposable signing key.

Set RTWKIT_SMOKE_ARTIFACTS as for launcher-smoke.mjs, then pass the Core repo
as the only argument. Builds into a dedicated target directory.
"""
import hashlib
import json
import os
from pathlib import Path
import platform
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
    for number in (1, 2, 3):
        env = dict(os.environ, CARGO_TARGET_DIR=str(target), RINTAWA_UPDATE_KEY=public.hex(), RINTAWA_BUILD_NUMBER=str(number))
        subprocess.run(build + ["--features", "self-update"], cwd=root, env=env, check=True)
        if number == 1:
            shutil.copy(target / "debug/rintawa-launcher", work)
        shutil.copy(target / "debug/rintawa", work / ("rintawa" if number == 1 else f"core{number}"))

    # The foreign and old packages have valid signatures for their own metadata.
    dummy = b"test payload"
    for name, number in (("invalid",2),("equal",1),("foreign",2),("valid",2),("downgrade",1),("next",3)):
        target_os = "windows" if name == "foreign" else "linux"
        cpu = platform.machine()
        release = dict(platform=f"{target_os}-{cpu}", build=number, executable="core")
        digest = hashlib.sha256(dummy).hexdigest()
        if name in ("valid","next"):
            with (work / f"core{number}").open("rb") as binary:
                digest = hashlib.file_digest(binary, "sha256").hexdigest()
        message = work / "message"
        message.write_bytes(f"rintawa.core@1\n{release['platform']}\n{release['build']}\nsha256:{digest}\n".encode())
        signature = subprocess.check_output(["openssl", "pkeyutl", "-sign", "-rawin", "-inkey", key, "-in", message])
        with zipfile.ZipFile(work / (name + ".rtw"), "w") as archive:
            archive.writestr("rtw.toml", 'format=1\ncontent="rintawa.core@1"\nentry="release.json"')
            archive.writestr("release.json", json.dumps(release))
            archive.writestr("signature.ed25519", bytes(64) if name == "invalid" else signature)
            if name in ("valid","next"):
                archive.write(work / f"core{number}", "core")
            else:
                archive.writestr("core", dummy)
    key.unlink()
    subprocess.run(["node", Path(__file__).with_name("launcher-smoke.mjs")], check=True,
                   env=dict(os.environ, RTW_SIGNED_FIXTURES=str(work), RINTAWA_BINARY=str(work / "rintawa")))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="rtw-release-") as directory:
        run(Path(sys.argv[1]).resolve(), Path(directory))
