#!/usr/bin/env python3
"""Check native World composition and seed bindings without a running Core."""

from pathlib import Path
import importlib.util
import json
import recommended
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from roleplay_seed import ROOT, execution_properties
from smoke_contracts import world_builds

source = Path(__file__).with_name("build-roleplay-template.py")
spec = importlib.util.spec_from_file_location("build_roleplay_template", source)
template = importlib.util.module_from_spec(spec)
spec.loader.exec_module(template)


class RoleplayTemplateTest(unittest.TestCase):
    def test_world_smoke_reads_only_exact_enabled_builds(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            profile = home / "worlds/test/composition.toml"
            profile.parent.mkdir(parents=True)
            store = home / "artifacts/sha256"
            store.mkdir(parents=True)
            rows = ['[[activations]]\nenabled = false']
            for major in (1, 2, None):
                path = home / "build.rtw"
                with zipfile.ZipFile(path, "w") as package:
                    package.writestr("rtw.toml", 'content="rintawa.extension@1"\nentry="manifest.toml"')
                    package.writestr("manifest.toml", 'id="garden"\n[[components]]\nid="soil"')
                    if major:
                        package.writestr("contracts.json", json.dumps({"provides": [f"garden.soil@{major}"]}))
                digest = recommended.local["digest"](path)
                stored = path.rename(store / (digest[7:] + ".rtw"))
                rows.append(f'[[activations]]\nenabled=true\nsubject="garden"\n'
                            f'instance-id="copy-{major}"\nartifact="{digest}"')
            profile.write_text("\n".join(rows))
            builds = list(world_builds(home, "test"))
            self.assertEqual([b["contracts"] for b in builds], [
                {"provides": ["garden.soil@1"]}, {"provides": ["garden.soil@2"]}, None])
            self.assertEqual(builds[1]["components"], ["soil"])
            stored.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "Wrong stored build"):
                list(world_builds(home, "test"))

    def test_recommended_contract_declaration_boundaries(self):
        name = "provider.rtw"
        self.assertEqual(recommended.parse_contracts(b"{}", name), {})
        longest = "a" * 128 + "@4294967295"
        valid = json.dumps({"provides": [longest], "requires": [f"c{i}@1" for i in range(63)]}).encode()
        self.assertEqual(len(recommended.parse_contracts(valid, name)["requires"]), 63)
        invalid = [
            b"\xff", b"[]", b'{"other":[]}', b'{"provides":[],"provides":[]}',
            b'{"provides":"actor@1"}', b'{"requires":[1]}',
            b'{"provides":["actor@1"],"requires":["actor@1"]}',
            json.dumps({"provides": [f"c{i}@1" for i in range(65)]}).encode(),
            json.dumps({"provides": ["a" * 129 + "@1"]}).encode(),
            b'{"provides":["actor@0"]}', b'{"provides":["actor@01"]}',
            b'{"provides":["actor@4294967296"]}', b'{"provides":["actor@1.0"]}',
            b'{"provides":["\xc3\xa9@1"]}',
        ]
        for data in invalid:
            with self.subTest(data=data), self.assertRaisesRegex(ValueError, r"Invalid contracts\.json in provider\.rtw"):
                recommended.parse_contracts(data, name)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / name
            for size in (8192, 8193):
                with zipfile.ZipFile(path, "w") as archive:
                    archive.writestr("contracts.json", b"{}" + b" " * (size - 2))
                with zipfile.ZipFile(path) as archive:
                    if size == 8192:
                        self.assertEqual(len(recommended.read_contracts(archive, name)), size)
                    else:
                        with self.assertRaisesRegex(ValueError, r"provider\.rtw exceeds 8192 bytes"):
                            recommended.read_contracts(archive, name)
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("rtw.toml", "")
            with zipfile.ZipFile(path) as archive:
                self.assertIsNone(recommended.read_contracts(archive, name))

    def test_atlas_does_not_add_automatic_introductions(self):
        for slots in (set(), {"world-atlas"}):
            data = {key: value for _, _, key, value in execution_properties(slots)}
            self.assertNotIn("introductions", data["rintawa.chat.execution@1"]["config"])

    def test_expression_binding_and_acl_with_initiative(self):
        for opts, operation, schema in [
            ({}, "finalize", "rintawa.output.request@1"),
            ({"character_expressions": True}, "publish-expression", "rintawa.output.expression@1"),
            ({"custom_expressions": ["wave", "wave"]}, "publish-expression", "rintawa.output.expression@1"),
        ]:
            rows = execution_properties({"events","initiative"}, ("chat","ui"), **opts)
            data = {key:value for _, _, key, value in rows}
            config = data["rintawa.chat.execution@1"]["config"]
            self.assertEqual(config.get("characterExpressions", False), bool(opts))
            self.assertEqual(config.get("customExpressions"), ["wave"] if "custom_expressions" in opts else None)
            output = next(b for b in data["rintawa.execution.profile@2"]["bindings"] if b["key"] == "output")
            self.assertEqual(output["operations"], [operation])
            self.assertEqual(output["inputSchema"], schema)
            acl = data["rintawa.chat.admission@1"]["entries"]
            self.assertEqual(next(r for r in acl if r["subject"]["instanceId"] == "execution")["operations"],
                             ["capture","page","revalidate",operation])
            self.assertTrue(any(b["binding"] == "events" for b in config["context"]))
        with self.assertRaises(ValueError):
            execution_properties(set(), custom_expressions=["bad tag"])

    def test_optional_autonomous_turns(self):
        def properties(extra, adapter=None):
            return {key: data for _, _, key, data in execution_properties({"chat", "scenes"} | extra, adapter)}
        stock = properties(set())
        self.assertNotIn("rintawa.events.admission@1", stock)
        events = properties({"events"})
        self.assertNotIn("rintawa.initiative.admission@1", events)
        self.assertEqual(events["rintawa.events.admission@1"]["entries"], [
            {"subject": {"instanceId": "execution", "componentId": "backend"}, "operations": ["collect", "revalidate"]}])
        both = {"events", "initiative"}
        self.assertEqual(properties(both)["rintawa.initiative.admission@1"]["entries"], [])
        configured = properties(both, ("chat", "ui"))
        self.assertEqual(configured["rintawa.initiative.admission@1"]["entries"], [
            {"subject": {"instanceId": "chat", "componentId": "ui"}, "operations": ["arm", "status", "disarm"]}])
        self.assertIn({"subject":{"instanceId":"initiative","componentId":"backend"},"operations":["begin"]},
                      configured["rintawa.execution.admission@1"]["entries"])
        facts = next(x for x in configured["rintawa.chat.execution@1"]["config"]["context"] if x["binding"] == "events")
        self.assertEqual(facts["phase"], "output")
        self.assertFalse(facts["required"])
        self.assertTrue(facts["projection"]["subjects"])

    def test_translation_without_atlas(self):
        values = {key: data for _, _, key, data in execution_properties({"chat", "scenes", "translator", "narrator"})}
        self.assertEqual(values["rintawa.translation.admission@1"]["entries"], [
            {"subject": {"instanceId": "narrator", "componentId": "ui"}, "operations": ["begin-translate"]}])

    def test_recommended_contracts_match_sources_and_active_compositions(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = {"reader": {}, "provider": {}}
            artifacts = {}

            def write_extension(slug, declaration):
                path = root / "packages" / slug / "contracts.json"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(declaration))
                package = root / f"{slug}.rtw"
                with zipfile.ZipFile(package, "w") as archive:
                    archive.writestr("rtw.toml", 'content = "rintawa.extension@1"\nentry = "manifest.toml"')
                    archive.writestr("manifest.toml", f'id = "{slug}"\nversion = "1.0.0"\ncomponents = []')
                    archive.write(path, "contracts.json")
                artifacts[package.name] = recommended.local["digest"](package)

            def write_template(provider_enabled):
                components = [dict(artifact=digest, enabled=name != "provider.rtw" or provider_enabled)
                              for name, digest in artifacts.items()]
                packages = [dict(path=f"extensions/{name}", digest=digest)
                            for name, digest in artifacts.items()]
                path = root / "TextRoleplay.rtw"
                with zipfile.ZipFile(path, "w") as archive:
                    archive.writestr("template.json", json.dumps(dict(components=components, hostRequirements=[], artifacts=packages)))
                    for row in packages:
                        archive.write(root / Path(row["path"]).name, row["path"])
                indexed = artifacts | {path.name: recommended.local["digest"](path)}
                (root / "sources.json").write_text(json.dumps(dict(artifacts=indexed)))

            write_extension("reader", {"requires": ["example@2"]})
            write_extension("provider", {"provides": ["example@2"]})
            write_extension("older", {"provides": ["example@1"]})
            with patch.object(recommended, "ROOT", root), patch.dict(recommended.local, {"BASELINE": baseline}):
                write_template(True)
                self.assertEqual(len(recommended.package_index(root)), 4)
                write_template(False)
                with self.assertRaisesRegex(ValueError, r"Text Roleplay for reader\.rtw: example@2"):
                    recommended.package_index(root)
                write_template(True)
                del baseline["provider"]
                with self.assertRaisesRegex(ValueError, r"General for reader\.rtw: example@2"):
                    recommended.package_index(root)
                (root / "packages/provider/contracts.json").write_text('{"provides": ["example@3"]}')
                with self.assertRaisesRegex(ValueError, r"contracts\.json in provider\.rtw differs"):
                    recommended.package_index(root)
                write_extension("provider", {"provides": ["example@02"]})
                baseline["provider"] = {}
                write_template(True)
                with self.assertRaisesRegex(ValueError, r"Invalid contracts\.json in provider\.rtw"):
                    recommended.package_index(root)

    def test_native_composition_and_seed(self):
        names = template.SOURCES + tuple(
            (slug, f"rintawa.rtwkit.{slug}")
            for slug in ("world-atlas", "memory", "scenes")
        )
        with tempfile.TemporaryDirectory() as directory:
            artifacts = Path(directory)
            for slug, package_id in names:
                components = ["backend"] if slug != "settings-ui" else ["settings", "appearance"]
                if slug in ("chat", "character", "narrator", "world-atlas", "memory", "scenes"):
                    components.append("ui")
                if slug in ("ai-provider", "execution", "translator"):
                    components.append("settings")
                if slug == "world-ui":
                    components = ["workspace"]
                if slug == "web-runtime":
                    components = ["runtime"]
                body = [f'id = "{package_id}"', 'version = "0.1.0"']
                for component in components:
                    target = "rintawa.runtime.wasm-component@1" if component in ("backend", "runtime") else "rintawa.runtime.web-bundle@2"
                    body.extend(("[[components]]", f'id = "{component}"', f'target = "{target}"', '[components.permissions]', 'runtime = ["background-task"]'))
                with zipfile.ZipFile(artifacts / f"{slug}.rtw", "w") as archive:
                    archive.writestr("rtw.toml", 'format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
                    archive.writestr("manifest.toml", "\n".join(body) + "\n")

            with patch.object(template, "make_seed", return_value=b"seed"):
                document, files = template.descriptor(artifacts, True, True, True)
            with zipfile.ZipFile(artifacts / "TextRoleplay.rtw", "w") as archive:
                archive.writestr("template.json", json.dumps(document))
                for path, data in files.items():
                    archive.writestr(path, data)
            rows = [dict(file=slug + ".rtw", id=subject,
                         digest=recommended.local["digest"](artifacts / (slug + ".rtw")))
                    for slug, subject in names]
            shared = next(row for row in rows if row["file"] == "translator.rtw")
            shared["runtime"] = {}
            self.assertEqual(recommended.verify_template(artifacts / "TextRoleplay.rtw", rows, {}),
                             {shared["id"]: shared["digest"]})
            for row in rows:
                with self.subTest(stale=row["file"]):
                    original = row["digest"]
                    row["digest"] = "sha256:" + "0" * 64
                    with self.assertRaisesRegex(ValueError, "Stale template dependency"):
                        recommended.verify_template(artifacts / "TextRoleplay.rtw", rows, {})
                    row["digest"] = original

        self.assertEqual(document["entry"], {"slot": "narrator", "componentId": "ui"})
        self.assertEqual(files["seed.sqlite"], b"seed")
        slots = {row["slot"] for row in document["components"]}
        self.assertIn("execution", slots)
        self.assertIn("tavern", slots)
        self.assertEqual(slots, {slug for slug, _ in names} - {"web-runtime"})
        self.assertNotIn("extensions/dice.rtw", files)
        self.assertNotIn("extensions/package-manager.rtw", files)
        composition = document["composition"]
        self.assertIn({"slot":"execution","componentId":"settings","permission":"background-task"},composition["requestedGrants"])
        self.assertNotIn({"slot": "package-manager", "componentId": "ui", "permission": "background-task"}, composition["requestedGrants"])
        for key in ("preferredProviders", "authoritativeProviders"):
            self.assertFalse(any(row["provider"]["slot"] in {"package-manager"} for row in composition[key]))
        selected = {row["contractId"]: row for row in composition["preferredProviders"]}
        self.assertEqual(selected["rintawa.ui.world.renderer"], {
            "contractId": "rintawa.ui.world.renderer", "contractVersion": 1,
            "provider": {"slot": "world-ui", "componentId": "workspace"}})
        self.assertNotIn("web-ui", slots)
        self.assertEqual(selected["rintawa.roleplay.workflow"], {
            "contractId": "rintawa.roleplay.workflow", "contractVersion": 2,
            "provider": {"slot": "narrator", "componentId": "backend"}})
        self.assertEqual(selected["rintawa.character"]["contractVersion"], 2)
        self.assertEqual(selected["rintawa.execution"]["contractVersion"], 3)
        self.assertEqual(selected["rintawa.inference.text"]["contractVersion"], 2)
        self.assertNotIn("rintawa.world-setup.source", selected)  # Multiple source adapters.
        points = {row["point"]: row["provider"]["slot"] for row in composition["authoritativeProviders"]}
        self.assertEqual(points["rintawa/roleplay/v2"], "narrator")
        self.assertEqual(points["rintawa/character/v2"], "character")
        self.assertNotIn("rintawa/character/v1", points)

        values = {(slot, item, key): data for slot, item, key, data in execution_properties(slots)}
        setup = values["narrator", ROOT, "rintawa.narrator.setup@1"]
        self.assertEqual((setup["phase"], setup["revision"]), ("draft", "0"))
        self.assertEqual(setup["assets"], [])
        profile = next(data for (slot, _, key), data in values.items() if key == "rintawa.execution.profile@2")
        inference = next(row for row in profile["bindings"] if row["key"] == "inference")
        self.assertEqual(inference["target"]["contract"], {"id":"rintawa.inference.text","version":2})
        self.assertEqual(inference["inputSchema"], "rintawa.inference.request@3")
        self.assertEqual(inference["outputSchema"], "rintawa.inference.result@1")
        candidates = next(row for row in profile["bindings"] if row["key"] == "character-candidates")
        self.assertEqual(candidates["target"]["contract"], {"id": "rintawa.character", "version": 2})
        config = values["chat", ROOT, "rintawa.chat.execution@1"]["config"]
        preset = next(row for row in profile["bindings"] if row["key"] == config["preset"])
        self.assertEqual(preset["target"], inference["target"])
        self.assertEqual(preset["operations"], ["active-preset"])
        self.assertEqual(preset["effect"], "read")
        self.assertEqual(preset["outputSchema"], "rintawa.inference.preset@1")
        direction = next(row for row in profile["bindings"] if row["key"] == "character-direction")
        self.assertEqual(direction["target"], candidates["target"])
        direction_context = next(row for row in config["context"] if row["binding"] == "character-direction")
        self.assertEqual(direction_context["minEligibleSubjects"], 2)
        self.assertNotIn("minEligibleSubjects", next(row for row in config["context"] if row["binding"] == "character-output"))
        self.assertGreaterEqual(profile["limits"]["steps"], 128)
        self.assertEqual(profile["limits"]["deadlineMillis"], 900000)
        self.assertEqual(values["chat", ROOT, "rintawa.chat.execution@1"]["config"]["maxOutputs"], 3)
        self.assertEqual(values["memory", ROOT, "rintawa.memory.enrollment-policy@2"], {"revision":"1","enabled":True})
        provider_acl = values["ai-provider", ROOT, "rintawa.ai-provider.admission@2"]["entries"]
        self.assertEqual(points["rintawa/translation/v1"], "translator")
        self.assertEqual(values["translator", ROOT, "rintawa.translation.admission@1"]["entries"],
                         [{"subject": {"instanceId": slot, "componentId": "ui"}, "operations": ["begin-translate"]}
                          for slot in ("narrator", "world-atlas")])
        self.assertIn({"target": {"instanceId": "ai-provider", "componentId": "backend"},
                       "subject": {"instanceId": "translator", "componentId": "backend"},
                       "operations": ["generate"]}, provider_acl)
        self.assertIn({"target": {"instanceId": "ai-provider", "componentId": "backend"},
                       "subject": {"instanceId": "translator", "componentId": "settings"},
                       "operations": ["model-options"]}, provider_acl)
        ui_access = {row["subject"]["instanceId"]: row["operations"] for row in provider_acl
                     if row["subject"]["componentId"] == "ui"}
        self.assertEqual(ui_access, {slot: ["generate"] for slot in ("character", "world-atlas", "narrator")})
        memory_acl=values["memory", ROOT, "rintawa.memory.admission@1"]["entries"]
        self.assertIn({"subject": {"instanceId": "narrator", "componentId": "backend"},
                       "operations": ["begin-ensure-enrichment"]}, memory_acl)
        self.assertTrue(any("get-enrollment-policy" in row["operations"] and "begin-set-enrollment-policy" in row["operations"] for row in memory_acl))
        atlas_acl = values["world-atlas", ROOT, "rintawa.world-atlas.admission@1"]["entries"]
        self.assertEqual([row["subject"] for row in atlas_acl if "begin-remove-lore" in row["operations"]],
                         [{"instanceId":"world-atlas","componentId":"ui"}])
        self.assertFalse(any("scene" in op for row in atlas_acl for op in row["operations"]))
        chat_acl = values["chat", ROOT, "rintawa.chat.admission@1"]["entries"]
        narrator = next(row for row in chat_acl if row["subject"]["instanceId"] == "narrator")
        self.assertIn("begin-ensure-fork", narrator["operations"])
        narrator_acl = values["narrator", ROOT, "rintawa.narrator.admission@1"]["entries"]
        runner = next(row for row in narrator_acl if row["subject"]["instanceId"] == "execution")
        self.assertEqual(set(runner["operations"]), {"collect", "revalidate"})


if __name__ == "__main__":
    unittest.main()
