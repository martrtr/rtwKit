#!/usr/bin/env python3
"""Build the offline Text Roleplay template from exact local RTWs.

This recipe starts Narrator's World setup UI with native characters, optional
Tavern card import, Chat and a configurable AI Provider.
"""

import argparse
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import tempfile
import tomllib
import zipfile
from roleplay_seed import make_seed


SOURCES = (
    ("chat", "rintawa.rtwkit.chat"),
    ("character", "rintawa.rtwkit.character"),
    ("web-runtime", "rintawa.rtwkit.web-runtime"),
    ("narrator", "rintawa.rtwkit.narrator"),
    ("tavern", "rintawa.rtwkit.tavern"),
    ("translator", "rintawa.rtwkit.translator"),
    ("execution", "rintawa.rtwkit.execution"),
    ("ai-provider", "rintawa.rtwkit.ai-provider"),
    ("settings-ui", "rintawa.rtwkit.settings-ui"),
    ("world-ui", "rintawa.rtwkit.world-ui"),
    ("narrative-policy", "rintawa.rtwkit.narrative-policy"),
    ("narrative-direction", "rintawa.rtwkit.narrative-direction"),
)
DOMAIN = ("chat", "character", "narrator", "tavern", "translator", "execution", "ai-provider", "narrative-policy", "narrative-direction")
CONTRACTS = {"chat":"rintawa.chat", "character":"rintawa.character", "narrator":"rintawa.narrator", "tavern":"rintawa.world-setup.source", "execution":"rintawa.execution", "ai-provider":"rintawa.inference.text"}
POINTS = {"chat":"rintawa/chat/v1", "character":"rintawa/character/v2", "narrator":"rintawa/narrator/v1", "execution":"rintawa/execution/v3"}
for slug in ("events", "initiative"):
    CONTRACTS[slug] = f"rintawa.{slug}"
    POINTS[slug] = f"rintawa/{slug}/v1"
CONTRACTS["translator"] = "rintawa.translation"
POINTS["translator"] = "rintawa/translation/v1"
CONTRACTS["world-atlas"] = "rintawa.world-atlas"
POINTS["world-atlas"] = "rintawa/world-atlas/v1"
CONTRACTS.update({"narrative-policy":"rintawa.execution-policy","narrative-direction":"rintawa.direction","memory":"rintawa.memory","scenes":"rintawa.scenes"})
POINTS.update({"memory":"rintawa/memory/v1","scenes":"rintawa/scenes/v2"})


def archive_entry(name: str, data: bytes) -> tuple[zipfile.ZipInfo, bytes]:
    entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    entry.compress_type = zipfile.ZIP_STORED
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    return entry, data


def source(artifacts: Path, slug: str, expected_id: str) -> tuple[bytes, dict]:
    path = artifacts / f"{slug}.rtw"
    data = path.read_bytes()
    with zipfile.ZipFile(BytesIO(data)) as package:
        if len(package.infolist()) != len(set(package.namelist())):
            raise ValueError(f"duplicate entries in {path}")
        root = tomllib.loads(package.read("rtw.toml").decode("utf-8"))
        if root != {"format": 1, "content": "rintawa.extension@1", "entry": "manifest.toml"}:
            raise ValueError(f"{path} is not an extension RTW")
        manifest = tomllib.loads(package.read("manifest.toml").decode("utf-8"))
        if manifest.get("id") != expected_id:
            raise ValueError(f"{path} has unexpected package ID")
        if not isinstance(manifest.get("version"), str) or not manifest["version"]:
            raise ValueError(f"{path} has no version")
    return data, manifest


def component(manifest: dict, component_id: str) -> dict:
    matches = [row for row in manifest.get("components", []) if row.get("id") == component_id]
    if len(matches) != 1:
        raise ValueError(f"expected one {component_id} component in {manifest['id']}")
    return matches[0]


def descriptor(artifacts: Path, world_atlas: bool = False, memory: bool = False, scenes: bool = False, core=None, *, events=False, initiative=False, event_adapter=None,
               character_expressions=False, custom_expressions=()) -> tuple[dict, dict[str, bytes]]:
    scenes = True  # Every stock conversation has a persistent editable scene.
    packages = {}
    optional = tuple((slug, f"rintawa.rtwkit.{slug}") for slug, enabled in [("world-atlas",world_atlas),("memory",memory),("scenes",scenes), ("events", events or initiative), ("initiative", initiative)] if enabled)
    sources = SOURCES + optional
    domains = DOMAIN + tuple(slug for slug,_ in optional)
    for slug, expected_id in sources:
        packages[slug] = source(artifacts, slug, expected_id)
    web_runtime, web_manifest = packages["web-runtime"]
    runtime = component(web_manifest, "runtime")
    if runtime.get("target") != "rintawa.runtime.wasm-component@1":
        raise ValueError("web-runtime has an unexpected execution target")

    slots = []
    grants = []
    embedded = []
    files = {}
    for slug in (*domains, "settings-ui", "world-ui"):
        data, manifest = packages[slug]
        digest = "sha256:" + hashlib.sha256(data).hexdigest()
        # Verified manifests own their component list; new settings panes must
        # receive the same declared lifecycle permissions as existing UI.
        for part in manifest['components']:
            component_id = part['id']
            permissions = part.get("permissions", {}).get("runtime", [])
            if not isinstance(permissions, list) or len(permissions) != len(set(permissions)):
                raise ValueError(f"{slug}/{component_id} has invalid runtime permissions")
            grants.extend({"slot": slug, "componentId": component_id, "permission": permission}
                          for permission in permissions)
        slots.append({"slot": slug, "artifact": digest, "enabled": True,
                      "packageId": manifest["id"], "version": manifest["version"]})
        path = f"extensions/{slug}.rtw"
        embedded.append({"digest": digest, "path": path})
        files[path] = data

    runtime_digest = "sha256:" + hashlib.sha256(web_runtime).hexdigest()
    runtime_path = "extensions/web-runtime.rtw"
    embedded.append({"digest": runtime_digest, "path": runtime_path})
    files[runtime_path] = web_runtime
    composition = {
        "preferredProviders": [
            {"contractId": CONTRACTS[slug], "contractVersion": 3 if slug == "execution" else 2 if slug in ("scenes", "character", "ai-provider") else 1,
             "provider": {"slot": slug, "componentId": "backend"}}
            for slug in domains if slug != "tavern"
        ] + [{"contractId":"rintawa.execution-maintenance","contractVersion":1,"provider":{"slot":"execution","componentId":"backend"}}, {"contractId":"rintawa.roleplay.workflow","contractVersion":2,
              "provider":{"slot":"narrator","componentId":"backend"}},
             {"contractId":"rintawa.ui.world.renderer","contractVersion":1,"provider":{"slot":"world-ui","componentId":"workspace"}},
             {"contractId":"rintawa.ui.settings.renderer","contractVersion":1,"provider":{"slot":"settings-ui","componentId":"settings"}}],
        "authoritativeProviders": [
            {"point": POINTS[slug],
             "provider": {"slot": slug, "componentId": "backend"}}
            for slug in domains if slug in POINTS
        ] + [{"point":"rintawa/execution-maintenance/v1","provider":{"slot":"execution","componentId":"backend"}}, {"point":"rintawa/roleplay/v2", "provider":{"slot":"narrator","componentId":"backend"}}],
        "requestedGrants": grants,
    }
    adapter = None
    if event_adapter:
        slot, _, part = event_adapter.partition("/")
        if "events" not in domains or slot not in domains or slot in ("events", "initiative", "execution"):
            raise ValueError("--event-adapter requires --events or --initiative and an independent World slot/component")
        component(packages[slot][1], part)
        adapter = (slot, part)
    files["seed.sqlite"] = make_seed(core, packages, adapter, character_expressions=character_expressions,
                                    custom_expressions=custom_expressions)
    result = {
        "format": 1,
        "name": "Text Roleplay",
        "description": "Narrator-led roleplay with native Characters, editable scenes and configurable AI.",
        "components": slots,
        "composition": composition,
        "entry": {"slot": "narrator", "componentId": "ui"},
        "hostRequirements": [{"artifact": runtime_digest, "componentId": "runtime",
                              "target": "rintawa.runtime.web-bundle@2"}],
        "seed": "seed.sqlite",
        "assets": [],
        "artifacts": embedded,
    }
    return result, files


def build(artifacts: Path, output: Path, world_atlas: bool = False, memory: bool = False, scenes: bool = False, core=None, *, events=False, initiative=False, event_adapter=None,
               character_expressions=False, custom_expressions=()) -> None:
    if output.exists():
        raise FileExistsError(f"refusing to replace {output}")
    document, files = descriptor(artifacts, world_atlas, memory, scenes, core, events=events, initiative=initiative, event_adapter=event_adapter,
                                 character_expressions=character_expressions, custom_expressions=custom_expressions)
    manifest = b'format = 1\ncontent = "rintawa.world-template@1"\nentry = "template.json"\n'
    body = json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    if len(body) > 1024 * 1024:
        raise ValueError("template.json exceeds 1 MiB")
    files = {"rtw.toml": manifest, "template.json": body, **files}
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix=".roleplay-", suffix=".rtw", dir=output.parent,
                                         delete=False) as created:
            temporary = Path(created.name)
        with zipfile.ZipFile(temporary, "w") as package:
            for name, data in sorted(files.items()):
                package.writestr(*archive_entry(name, data))
        with temporary.open("rb") as ready:
            os.fsync(ready.fileno())
        os.link(temporary, output)  # Fails if another process published this path.
        directory = os.open(output.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    print(f"{output} (Text Roleplay, configurable AI replies)")
    for slot in document["components"]:
        print(f"  {slot['packageId']} sourceVersion={slot['version']} artifact={slot['artifact']}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path, required=True, help="directory with exact local RTWs")
    parser.add_argument("--output", type=Path, required=True, help="new template RTW path; never overwritten")
    parser.add_argument("--world-atlas", action="store_true", help="include optional World Atlas and its exact contract/transport provider pins")
    parser.add_argument("--memory", action="store_true", help="include private Memory and Psychology")
    parser.add_argument("--scenes", action="store_true", help="include generic scene context and membership")
    parser.add_argument("--events", action="store_true", help="include bounded external event context")
    parser.add_argument("--initiative", action="store_true", help="include Events and opt-in autonomous turns")
    parser.add_argument("--event-adapter", metavar="SLOT/COMPONENT", help="trust this component to publish, subscribe, read and control installed Initiative")
    parser.add_argument("--character-expressions", action="store_true", help="request structured presentation cues with a JSON Schema capable model")
    parser.add_argument("--custom-expression", action="append", default=[], metavar="TAG",
                        help="suggest a custom expression tag (repeatable, enables character expressions)")
    parser.add_argument("--core", default=os.environ.get("RINTAWA_BINARY"), help="Core executable used to author the current storage format in a temporary home")
    args = parser.parse_args()
    build(args.artifacts, args.output, args.world_atlas, args.memory, args.scenes, args.core, events=args.events, initiative=args.initiative, event_adapter=args.event_adapter,
          character_expressions=args.character_expressions, custom_expressions=args.custom_expression)


if __name__ == "__main__":
    main()
