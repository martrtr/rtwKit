"""Read exact enabled builds for the disposable World used by browser smoke tests."""
import json
from pathlib import Path
import re
import sys
import tomllib
import zipfile

from recommended import local, parse_contracts, read_contracts


def world_builds(home, world):
    profile = home / "worlds" / world / "composition.toml"
    for row in tomllib.loads(profile.read_text())["activations"]:
        if not row["enabled"]:
            continue
        digest = row["artifact"]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError(f"Invalid artifact digest: {digest}")
        path = home / "artifacts/sha256" / (digest[7:] + ".rtw")
        if local["digest"](path) != digest:
            raise ValueError(f"Wrong stored build for {digest}")
        manifest = local["package_manifest"](path)
        if row["subject"] != manifest["id"]:
            raise ValueError(f"Wrong subject for {digest}")
        with zipfile.ZipFile(path) as archive:
            data = read_contracts(archive, digest)
        yield dict(subject=row["subject"], slot=row.get("slot"), digest=digest,
                   instanceId=row["instance-id"], components=[c["id"] for c in manifest["components"]],
                   contracts=parse_contracts(data, digest) if data is not None else None)


if __name__ == "__main__":
    print(json.dumps(list(world_builds(Path(sys.argv[1]), sys.argv[2]))))
