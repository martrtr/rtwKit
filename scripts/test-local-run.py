#!/usr/bin/env python3
"""Regressions for the trusted local launcher, using synthetic profiles only."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import tomllib
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('local_run', Path(__file__).with_name('local-run.py'))
local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local)


class LocalRunTests(unittest.TestCase):
    def package(self, home, subject, name):
        path = home / (name + '.rtw')
        with zipfile.ZipFile(path, 'w') as archive:
            archive.writestr('rtw.toml', 'format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
            archive.writestr('manifest.toml', f'id = "{subject}"\nname = "{name}"\nversion = "0.1.0"\n')
        digest = local.digest(path)
        stored = home / 'artifacts/sha256' / (digest[7:] + '.rtw')
        stored.parent.mkdir(parents=True, exist_ok=True)
        stored.write_bytes(path.read_bytes())
        return digest

    def test_repoint_preserves_named_copies_settings_and_world_data(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            old = self.package(home, 'fixture.ai', 'old')
            new = self.package(home, 'fixture.ai', 'new')
            other = self.package(home, 'third.party', 'custom')
            path = home / 'composition.toml'
            path.write_text(f'''schema = 8
[[execution_requirements]]
artifact = "{old}"
component-id = "runtime"
target = "fixture@1"
[[activations]]
subject = "fixture.ai"
artifact = "{old}"
slot = "one"
instance-id = "stable-one"
enabled = false
[[activations]]
subject = "fixture.ai"
artifact = "{old}"
slot = "two"
instance-id = "stable-two"
enabled = true
[[activations]]
subject = "third.party"
artifact = "{other}"
instance-id = "custom"
[[preferences]]
value = '{{"source":"{old}"}}'
[[secret_read_grants]]
entry-id = "synthetic-credential-reference"
''')
            before = tomllib.loads(path.read_text())
            database = home / 'world.sqlite'
            database.write_bytes(b'synthetic committed World data')
            self.assertTrue(local.refresh_profile(path, home, {'fixture.ai': new}))
            expected = copy.deepcopy(before)
            expected['execution_requirements'][0]['artifact'] = new
            for row in expected['activations'][:2]:
                row['artifact'] = new
            self.assertEqual(tomllib.loads(path.read_text()), expected)
            self.assertEqual(database.read_bytes(), b'synthetic committed World data')
            self.assertFalse(local.refresh_profile(path, home, {'fixture.ai': new}))

    def test_unknown_schema_and_mismatched_identity_never_write(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            artifact = self.package(home, 'actual.package', 'old')
            for source in ['schema = 99\n', f'schema = 8\n[[activations]]\nsubject="other.package"\nartifact="{artifact}"\n']:
                path = home / 'composition.toml'
                path.write_text(source)
                with self.assertRaises(RuntimeError):
                    local.refresh_profile(path, home, {'actual.package': artifact})
                self.assertEqual(path.read_text(), source)

    def test_only_new_stock_ui_gets_basic_background_lifecycle(self):
        old = {'components': [{'id': 'existing', 'kind': 'ui'}]}
        ui = {'kind': 'ui', 'target': 'rintawa.runtime.web-bundle@2',
              'permissions': {'runtime': ['background-task', 'http-request']}}
        current = {'components': [dict(ui, id='existing'), dict(ui, id='new'),
                                   dict(ui, id='backend', kind='runtime'),
                                   dict(ui, id='other', target='another.runtime@1')]}
        self.assertEqual(local.new_ui_background_components(old, current), ['new'])
        self.assertEqual(local.new_ui_background_components(current, current), [])

    def test_new_shell_read_grant_is_only_for_new_declaration(self):
        old = {'components': [{'id': 'shell', 'permissions': {'runtime': ['background-task']}}]}
        new = copy.deepcopy(old)
        new['components'][0]['permissions']['runtime'].append('composition-read')
        self.assertTrue(local.new_shell_composition_read(old, new))
        self.assertFalse(local.new_shell_composition_read(new, new))
        self.assertFalse(local.new_shell_composition_read(old, old))

    def test_superseded_stock_templates_are_archived_without_touching_other_artifacts(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            store = home / 'artifacts/sha256'
            store.mkdir(parents=True)
            slots = {'chat', 'character', 'narrator', 'ai-provider', 'narrative-policy',
                     'narrative-direction', 'settings-ui', 'scenes', 'world-atlas', 'memory'}
            stock = {
                'format': 1,
                'name': 'Text Roleplay',
                'description': 'Narrator-led roleplay with native Characters, editable scenes and configurable AI.',
                'entry': {'slot': 'narrator', 'componentId': 'ui'},
                'assets': [],
                'components': [
                    {'slot': slot, 'packageId': 'rintawa.rtwkit.' + slot, 'enabled': True}
                    for slot in sorted(slots | {'execution', 'tavern'})
                ],
            }

            def template(document, seed):
                path = home / 'template.rtw'
                with zipfile.ZipFile(path, 'w') as archive:
                    archive.writestr('rtw.toml', 'format = 1\ncontent = "rintawa.world-template@1"\nentry = "template.json"\n')
                    archive.writestr('template.json', json.dumps(document))
                    archive.writestr('seed.sqlite', seed)
                destination = store / (local.digest(path)[7:] + '.rtw')
                destination.write_bytes(path.read_bytes())
                return destination

            current_stock = dict(stock, components=stock['components'] + [
                {'slot': 'world-discovery', 'packageId': 'rintawa.rtwkit.world-discovery', 'enabled': True}])
            current = template(current_stock, b'current')
            superseded = template(stock, b'older')
            character_first = dict(stock,
                description='A character-first story with independent Characters, Chat, Narrator and configurable AI.',
                entry={'slot': 'character', 'componentId': 'story'},
                components=[row for row in stock['components'] if row['slot'] in slots])
            old = template(character_first, b'oldest')
            custom = dict(stock, components=stock['components'] + [
                {'slot': 'custom', 'packageId': 'other.extension', 'enabled': True}])
            extension = store / (self.package(home, 'fixture.ai', 'extension')[7:] + '.rtw')
            keep = [current, extension, template(custom, b'custom'),
                    template(dict(stock, description='My story'), b'custom description'),
                    template(dict(stock, name='Other template'), b'unrelated'),
                    template(dict(stock, assets=['custom asset']), b'custom asset')]
            original = {path: path.read_bytes() for path in keep + [superseded, old]}
            local.archive_stock_templates(home, current)
            local.archive_stock_templates(home, current)
            self.assertEqual(set(store.glob('*.rtw')), set(keep))
            for path in keep:
                self.assertEqual(path.read_bytes(), original[path])
            history = home / 'artifacts/local-template-history'
            self.assertEqual({path.name for path in history.glob('*.rtw')}, {superseded.name, old.name})
            for path in (superseded, old):
                self.assertEqual((history / path.name).read_bytes(), original[path])

    def test_cli_arguments_do_not_turn_other_commands_into_run(self):
        self.assertEqual(local.command_name(['run', '--once']), 'run')
        self.assertEqual(local.command_name(['--home', 'run', 'list']), 'list')
        self.assertEqual(local.command_name(['install', 'run']), 'install')
        self.assertEqual(local.command_name(['--home=/tmp/test', 'run']), 'run')
        self.assertIsNone(local.command_name(['--help']))

    def test_native_world_lock_is_respected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'runtime.lock'
            with local.lock(path):
                with self.assertRaisesRegex(RuntimeError, 'Already running'):
                    with local.lock(path):
                        self.fail('active World lock was ignored')


if __name__ == '__main__':
    unittest.main()
