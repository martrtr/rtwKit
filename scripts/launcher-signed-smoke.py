"""Linux acceptance with four temporary application builds and two disposable signing keys.

Set RTWKIT_SMOKE_ARTIFACTS as for launcher-smoke.mjs, then pass the Core repo
as the only argument. Builds into a dedicated target directory.
"""
import fcntl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import re
import threading
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def history_fixture(work):
    repo = work / "repo"
    subprocess.run(["git", "init", "--quiet", "--object-format=sha1", repo], check=True)
    git = ["git", "-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid"]
    tree = subprocess.check_output(git + ["mktree"], input=b"").decode().strip()
    commits = []
    for index in range(29):
        subject = "Update Core and the launcher together" if index == 28 else f"Test change {index}"
        parent = ["-p", commits[-1]] if commits else []
        # The first-parent log skips commit 2. A merge still adds both changes.
        if index == 3:
            parent = ["-p", commits[1]]
        if index == 4:
            parent += ["-p", commits[2]]
        commits.append(subprocess.check_output(git + ["commit-tree", tree, *parent, "-m", subject]).decode().strip())
    return repo, [commits[0], commits[1], commits[-1]]


def run(root, work):
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(root.resolve() / "scripts"))
    from application_feed import build_feed, package

    repo, commits = history_fixture(work)
    key = work / "test.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "Ed25519", "-out", key], check=True)
    public = subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout", "-outform", "DER"])[-32:]
    build = ["cargo", "build", "--locked", "-p", "rintawa", "-p", "rintawa-launcher"]
    target = Path(os.environ.get("RTW_SIGNED_TARGET", work / "target")).resolve()
    builds = {}
    for number, channel in [(1,"main"), (2,"main"), (3,"main"), (2,"dev")]:
        if channel == "dev":
            extra = work / "extra.pem"
            subprocess.run(["openssl", "genpkey", "-algorithm", "Ed25519", "-out", extra], check=True)
            public = subprocess.check_output(["openssl", "pkey", "-in", extra, "-pubout", "-outform", "DER"])[-32:]
            (work / "publisher").write_text(public.hex())
        label = number if channel == "main" else channel
        env = dict(os.environ, CARGO_TARGET_DIR=str(target), RINTAWA_UPDATE_KEY=public.hex(),
                   RINTAWA_BUILD_NUMBER=str(number), RINTAWA_BUILD_COMMIT=commits[number-1],
                   RINTAWA_BUILD_CHANNEL=channel)
        subprocess.run(build + ["--features", "self-update"], cwd=root, env=env, check=True)
        directory = work / str(label)
        directory.mkdir()
        for role in ("rintawa", "rintawa-launcher"):
            binary = shutil.copy(target / "debug" / role, directory)
            subprocess.run(["strip", binary], check=True)
            reported, policy = json.loads(subprocess.check_output([binary, "--build-info"]))
            assert reported == role and bytes(policy["key"]) == public
            assert policy["identity"]["build"] == number
            assert builds.setdefault(label, policy["identity"]) == policy["identity"]

    dummy = work / "dummy"
    dummy.write_bytes(b"test payload")

    for name, number in (("invalid", 2), ("equal", 1), ("foreign", 2), ("mixed", 2)):
        identity = builds[number].copy()
        if name == "foreign":
            identity["platform"] = "windows-x86_64"
        core = work / "2/rintawa" if name == "mixed" else dummy
        launcher = work / "1/rintawa-launcher" if name == "mixed" else dummy
        path = work / (name + ".rtw")
        package(path, identity, core, launcher, key)
        if name == "invalid":
            with zipfile.ZipFile(path) as archive:
                entries = {name: archive.read(name) for name in archive.namelist()}
            entries["signature.ed25519"] = bytes(64)
            with zipfile.ZipFile(path, "w") as archive:
                for entry, data in entries.items():
                    archive.writestr(entry, data)

    output = work / "feed"
    first = build_feed(repo, work / "2", key, output).read_bytes()
    previous = json.loads(first)["digest"][7:]
    shutil.copy(output / "archives" / (previous + ".rtw"), work / "valid.rtw")
    feed = build_feed(repo, work / "3", key, output).read_bytes()
    assert json.loads(feed)["history"][-2]["behind"] == 27
    checksum = json.loads(feed)["digest"]
    archive = output / "archives" / (checksum[7:] + ".rtw")
    dev = build_feed(repo, work / "dev", extra, output).read_bytes()
    dev_archive = output / "archives" / (json.loads(dev)["digest"][7:] + ".rtw")
    extra.unlink()
    key.unlink()
    check_interruption(work)

    class Source(BaseHTTPRequestHandler):
        initial = True
        dev_ready = False

        def do_GET(self):
            if self.path == f"/main/{builds[3]['platform']}.json":
                self.send_response(200)
                self.end_headers()
                self.wfile.write(first if Source.initial else feed)
                Source.initial = False
                return
            if self.path == f"/dev/{builds['dev']['platform']}.json":
                if not Source.dev_ready:
                    Source.dev_ready = True
                    self.send_error(404)
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(dev)
                return
            part = re.fullmatch(r"bytes=(\d+)-(\d+)", self.headers.get("Range", ""))
            path = next((p for p in (archive,dev_archive) if self.path == f"/archives/{p.name}"), None)
            if not part or path is None:
                self.send_error(404)
                return
            start, end = map(int, part.groups())
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{path.stat().st_size}")
            self.send_header("Content-Length", str(end-start+1))
            self.end_headers()
            with path.open("rb") as file:
                file.seek(start)
                self.wfile.write(file.read(end-start+1))

    with ThreadingHTTPServer(("127.0.0.1", 0), Source) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run(["node", Path(__file__).with_name("launcher-smoke.mjs")], check=True,
                           env=dict(os.environ, RTW_SIGNED_FIXTURES=str(work), RINTAWA_BINARY=str(work / "1/rintawa"),
                                    RTW_TEST_FEED=f"http://127.0.0.1:{server.server_port}"))
        finally:
            server.shutdown()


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
