#!/usr/bin/env python3
"""Regressions for the trusted local launcher, using synthetic profiles only."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import tomllib
import unittest
from unittest.mock import Mock, patch
import zipfile

spec = importlib.util.spec_from_file_location('local_run', Path(__file__).with_name('local-run.py'))
local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local)


class LocalRunTests(unittest.TestCase):
    def test_watch_detects_new_changed_and_deleted_sources_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            local.run(['git', 'init', '-q'], cwd=root)
            (root / 'target').mkdir()
            (root / 'packages').mkdir()
            initial = local.watch_snapshot(root)
            (root / 'target/output').touch()
            self.assertEqual(initial, local.watch_snapshot(root))
            source = root / 'packages/new.ts'
            source.touch()
            added = local.watch_snapshot(root)
            self.assertNotEqual(initial, added)
            source.write_text('export const value = 1;')
            self.assertNotEqual(added, local.watch_snapshot(root))
            source.unlink()
            self.assertEqual(initial, local.watch_snapshot(root))

    def test_shell_update_respects_disabled_and_replaced_selections(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(local, 'run') as run:
            home = Path(directory)
            (home / 'profiles').mkdir()
            profile = home / 'profiles/baseline.toml'
            for selection in ('', 'artifact="other"', 'artifact="old"\nenabled=false', 'artifact="old"'):
                profile.write_text('[[activations]]\nsubject="rintawa.rtwkit.web-ui"\n' + selection if selection else '')
                local.update_shell('core', home, home, 'old')
            run.assert_called_once_with(['core', '--home', home, 'install', home / 'web-ui.rtw'], capture=True)

    def test_watch_recovers_after_build_failure_and_stops_child(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            host = Mock()
            host.poll.return_value = None
            snapshots = iter([0, 0, 1, 1, 1, 2, 2, 2])
            def snapshot(path):
                if path == root:
                    return 0
                return next(snapshots)
            def build(*args):
                if build.calls == 1:
                    build.calls += 1
                    raise RuntimeError('compile failed')
                (root / 'sources.json').write_text(json.dumps({'artifacts': {'web-ui.rtw': str(build.calls)}}))
                build.calls += 1
                return root
            build.calls = 0
            with (patch.dict(local.os.environ), patch.object(local.signal, 'signal'),
                  patch.object(local.time, 'sleep'), patch.object(local, 'ROOT', root / 'kit'),
                  patch.object(local, 'watch_snapshot', side_effect=snapshot),
                  patch.object(local, 'build_core', return_value='core') as cargo,
                  patch.object(local, 'build_kit', side_effect=build),
                  patch.object(local, 'sync_home') as sync,
                  patch.object(local.subprocess, 'Popen', return_value=host) as launch,
                  patch.object(local, 'update_shell', side_effect=KeyboardInterrupt) as update):
                local.watch_app(root, 'app-dev', root)
            cargo.assert_called_once()
            sync.assert_called_once()
            launch.assert_called_once()
            update.assert_called_once_with('core', root, root, '0')
            host.send_signal.assert_called_once_with(local.signal.SIGINT)
            host.wait.assert_called_once()

    def test_runtime_environment_does_not_invalidate_production_build(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'rust-toolchain.toml').write_text('[toolchain]\nchannel = "test"\n')
            with patch.dict(local.os.environ, {'NODE_ENV': 'development', 'RUST_LOG': 'info'}, clear=True):
                preview = local.build_environment(root)
            with patch.dict(local.os.environ, {'NODE_ENV': 'production', 'RUST_LOG': 'debug', 'RUST_BACKTRACE': '1'}, clear=True):
                runtime = local.build_environment(root)
            self.assertEqual(preview['NODE_ENV'], 'production')
            self.assertEqual(local.build_variables(preview), local.build_variables(runtime))
            self.assertNotEqual(local.build_variables(runtime),
                                local.build_variables({**runtime, 'RUSTFLAGS': '-C target-cpu=native'}))

    def test_package_fingerprints_follow_local_dependencies(self):
        with tempfile.TemporaryDirectory() as directory:
            kit = Path(directory).resolve()
            locations = ['packages/chat', 'packages/web-ui', 'packages/tavern', 'crates/tavern',
                         'crates/shared', 'crates/leaf', 'tools/registry-tool']
            for location in locations:
                (kit / location).mkdir(parents=True)
            for location in ('packages/chat', 'crates/tavern'):
                (kit / location / 'Cargo.toml').touch()
            for location in ('packages/chat', 'packages/web-ui'):
                (kit / location / 'package.json').touch()
            configs = [kit / f'packages/{slug}/rtwkit.toml' for slug in ('chat', 'web-ui', 'tavern')]
            metadata = {'packages': [
                {'manifest_path': str(kit / location / 'Cargo.toml'),
                 'dependencies': [{'path': str(kit / dependency)} for dependency in dependencies]}
                for location, dependencies in (
                    ('packages/chat', ['crates/shared']), ('crates/shared', ['crates/leaf']),
                    ('crates/leaf', []), ('crates/tavern', []), ('tools/registry-tool', []))]}
            files = {'packages/chat/src/main.tsx': 'a', 'packages/web-ui/src/App.tsx': 'b',
                     'crates/leaf/src/lib.rs': 'c', 'web/ui/src/style.css': 'd',
                     'scripts/preview/Preview.tsx': 'e', 'Cargo.lock': 'f'}
            baseline = local.package_inputs(kit, configs, metadata, files, {})
            for name, affected in (
                    ('packages/chat/src/main.tsx', {'chat.rtw'}),
                    ('crates/tavern/src/lib.rs', {'tavern.rtw'}),
                    ('packages/web-ui/src/App.tsx', {'web-ui.rtw'}),
                    ('crates/leaf/src/lib.rs', {'chat.rtw'}),
                    ('web/ui/src/style.css', {'chat.rtw', 'web-ui.rtw'}),
                    ('scripts/preview/Preview.tsx', set()),
                    ('Cargo.lock', {'chat.rtw', 'web-ui.rtw', 'tavern.rtw'})):
                updated = local.package_inputs(kit, configs, metadata, {**files, name: 'new'}, {})
                self.assertEqual({slug for slug in baseline if baseline[slug] != updated[slug]}, affected)

    def test_build_kit_reuses_artifacts_and_rebuilds_corrupt_output(self):
        with tempfile.TemporaryDirectory() as directory:
            kit = Path(directory)
            (kit / 'rust-toolchain.toml').write_text('[toolchain]\nchannel = "test"\n')
            for slug in ('chat', 'web-ui'):
                package = kit / 'packages' / slug
                package.mkdir(parents=True)
                (package / 'rtwkit.toml').write_text('[package]\nversion = "0.1.0"\n')
            files = {'packages/chat/src/main.tsx': 'a', 'packages/web-ui/src/App.tsx': 'b'}
            builds = []
            fail = False

            def run(args, **kwargs):
                args = list(map(str, args))
                if args[1:2] == ['metadata']:
                    return json.dumps({'target_directory': str(kit / 'target'), 'packages': []})
                if args[1:2] == ['build-package']:
                    slug, output = args[3:5]
                    builds.append(slug)
                    (Path(output) / (slug + '.rtw')).write_bytes(files[f'packages/{slug}/src/' +
                                                                  ('main.tsx' if slug == 'chat' else 'App.tsx')].encode())
                    if fail:
                        raise RuntimeError('failed build')
                return 'test-toolchain'

            with patch.object(local, 'run', side_effect=run), patch.object(local, 'source_files', side_effect=lambda _: dict(files)):
                output = local.build_kit(None, kit, selected='chat')
                local.build_kit(None, kit, selected='web-ui')
                local.build_kit(None, kit, selected='chat')
                self.assertEqual(builds, ['chat', 'web-ui'])
                state = (output / 'sources.json').read_bytes()
                self.assertEqual((output / 'chat.rtw').read_bytes(), b'a')

                files['packages/chat/src/main.tsx'] = 'changed'
                fail = True
                with self.assertRaisesRegex(RuntimeError, 'failed build'):
                    local.build_kit(None, kit, selected='chat')
                self.assertEqual((output / 'chat.rtw').read_bytes(), b'a')
                self.assertEqual((output / 'sources.json').read_bytes(), state)
                fail = False
                local.build_kit(None, kit, selected='chat')
                local.build_kit(None, kit, selected='web-ui')
                self.assertEqual(builds, ['chat', 'web-ui', 'chat', 'chat'])
                self.assertEqual((output / 'chat.rtw').read_bytes(), b'changed')
                (output / 'chat.rtw').write_bytes(b'corrupt')
                local.build_kit(None, kit, selected='chat')
                self.assertEqual(builds[-1], 'chat')
                self.assertEqual((output / 'chat.rtw').read_bytes(), b'changed')
                self.assertFalse((output / 'TextRoleplay.rtw').exists())

    def package(self, home, subject, name, components=''):
        path = home / (name + '.rtw')
        with zipfile.ZipFile(path, 'w') as archive:
            archive.writestr('rtw.toml', 'format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
            archive.writestr('manifest.toml', f'id = "{subject}"\nname = "{name}"\nversion = "0.1.0"\n' + components)
        digest = local.digest(path)
        stored = home / 'artifacts/sha256' / (digest[7:] + '.rtw')
        stored.parent.mkdir(parents=True, exist_ok=True)
        stored.write_bytes(path.read_bytes())
        return digest

    def test_packages_has_network_and_signing_access_at_bootstrap(self):
        manifest = tomllib.loads((local.ROOT / 'packages/package-manager/manifest.toml').read_text())
        backend = next(c for c in manifest['components'] if c['id'] == 'backend')
        rights = set(local.BASELINE['package-manager']['backend'])
        self.assertTrue({'http-request', 'websocket-connect', 'component-secret'} <= rights)
        self.assertTrue(rights <= set(backend['permissions']['runtime']))

    def test_shared_catalog_owners_are_available_in_general_settings(self):
        for slug in ('ai-provider', 'translator'):
            with self.subTest(slug=slug):
                manifest = tomllib.loads((local.ROOT / 'packages' / slug / 'manifest.toml').read_text())
                components = {row['id']: row for row in manifest['components']}
                self.assertIn('published-preference', components['backend'])
                grants = local.BASELINE[slug]
                for component, permission in [('backend', 'background-task'), ('backend', 'shared-credential-read'),
                                               ('settings', 'background-task'), ('settings', 'credential-manage')]:
                    self.assertIn(permission, grants[component])
                    self.assertIn(permission, components[component]['permissions']['runtime'])
                self.assertNotIn('http-request', grants['backend'])

    def test_existing_profile_does_not_reinstall_removed_baseline_packages(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            old = self.package(home, 'rintawa.rtwkit.web-ui', 'old-ui')
            new = self.package(home, 'rintawa.rtwkit.web-ui', 'web-ui')
            self.package(home, 'rintawa.rtwkit.package-manager', 'package-manager')
            self.package(home, 'rintawa.rtwkit.web-runtime', 'web-runtime')
            (home / 'sources.json').write_text(json.dumps({'artifacts': {
                slug + '.rtw': '' for slug in ('web-ui', 'package-manager', 'web-runtime')}}))
            profile = home / 'profiles/baseline.toml'
            profile.parent.mkdir()
            profile.write_text(f'''schema = 8
[[activations]]
subject = "rintawa.rtwkit.web-ui"
artifact = "{old}"
instance-id = "rintawa.rtwkit.web-ui"
scope-id = "host"
enabled = false
''')
            calls = []
            def cli(args, **kwargs):
                calls.append(args[3:])
                return 'instance = fixture\n'
            with patch.object(local, 'run', side_effect=cli), patch.object(local, 'refuse_running_host'), patch.object(local, 'archive_stock_templates'):
                local.sync_home('fixture-core', home, home)
            self.assertEqual([Path(args[1]).stem for args in calls if args[0] == 'install'], ['web-ui'])
            saved = tomllib.loads(profile.read_text())['activations']
            self.assertEqual(len(saved), 1)
            self.assertEqual(saved[0]['artifact'], new)
            self.assertFalse(saved[0]['enabled'])

    def test_first_bootstrap_installs_stock_packages_but_empty_saved_profile_does_not(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            self.package(home, 'rintawa.rtwkit.package-manager', 'package-manager', '\n[[components]]\nid = "backend"\n[components.permissions]\nruntime = ["background-task"]\n')
            (home / 'sources.json').write_text(json.dumps({'artifacts': {'package-manager.rtw': ''}}))
            calls = []
            def cli(args, **kwargs):
                calls.append(args[3:])
                return 'instance = fixture\n'
            with patch.object(local, 'run', side_effect=cli), patch.object(local, 'refuse_running_host'), patch.object(local, 'archive_stock_templates'):
                local.sync_home('fixture-core', home, home)
                self.assertEqual([Path(args[1]).stem for args in calls if args[0] == 'install'], ['package-manager'])
                profile = home / 'profiles/baseline.toml'
                profile.parent.mkdir(exist_ok=True)
                profile.write_text('schema = 8\n')
                calls.clear()
                local.sync_home('fixture-core', home, home)
                self.assertFalse(any(args[0] == 'install' for args in calls))
                self.assertEqual(tomllib.loads(profile.read_text()), {'schema': 8})

    def test_repoint_preserves_named_copies_settings_and_world_data(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            components = '\n[[components]]\nid = "runtime"\n[components.permissions]\nsecret-read = ["fixture.keep.*"]\n'
            old = self.package(home, 'fixture.ai', 'old', components)
            new = self.package(home, 'fixture.ai', 'new', components)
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
scope-id = "world:fixture"
enabled = false
[[activations]]
subject = "fixture.ai"
artifact = "{old}"
slot = "two"
instance-id = "stable-two"
scope-id = "world:fixture"
enabled = true
[[activations]]
subject = "third.party"
artifact = "{other}"
instance-id = "custom"
scope-id = "world:fixture"
[[preferences]]
value = '{{"source":"{old}"}}'
[[secret_read_grants]]
scope-id = "world:fixture"
instance-id = "stable-one"
component-id = "runtime"
path = "fixture.keep.key"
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

    def test_refresh_prunes_only_unrequested_permissions_and_repairs_prior_refresh(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            old_policy = """
[[components]]
id = "backend"
[components.permissions]
runtime = ["background-task", "http-request"]
secret-read = ["old.*", "keep.*", "exact.key"]
"""
            new_policy = """
[[components]]
id = "backend"
[components.permissions]
runtime = ["background-task"]
secret-read = ["keep.*", "exact.key", "new.*"]
"""
            old = self.package(home, 'fixture.ai', 'old', old_policy)
            new = self.package(home, 'fixture.ai', 'new', new_policy)
            path = home / 'composition.toml'
            owner = 'scope-id = "world:fixture"\ninstance-id = "stable"\ncomponent-id = "backend"\n'
            source = f'schema = 8\n[[activations]]\nsubject = "fixture.ai"\nartifact = "{old}"\nscope-id = "world:fixture"\ninstance-id = "stable"\n'
            source += ''.join('\n[[runtime_permissions]]\n' + owner + f'permission = "{permission}"\n'
                              for permission in ['background-task', 'http-request'])
            source += '\n[[http_loopback_origins]]\n' + owner + 'origin = "http://127.0.0.1:5000"\n'
            source += ''.join('\n[[secret_read_grants]]\n' + owner + f'path = "{key}"\nentry-id = "synthetic-reference"\n'
                              for key in ['old.key', 'keep.key', 'keep_backup.key', 'keep', 'exact.key', 'exact.key.child'])
            source += '\n[[preferences]]\n' + owner + 'key = "fixture.settings"\nvalue = "unchanged"\n'
            for already_updated in [False, True]:
                path.write_text(source.replace(old, new) if already_updated else source)
                self.assertTrue(local.refresh_profile(path, home, {'fixture.ai': new}))
                result = tomllib.loads(path.read_text())
                self.assertEqual(result['activations'][0]['artifact'], new)
                self.assertEqual([g['permission'] for g in result['runtime_permissions']], ['background-task'])
                self.assertNotIn('http_loopback_origins', result)
                self.assertEqual([g['path'] for g in result['secret_read_grants']], ['keep.key', 'exact.key'])
                self.assertEqual(result['preferences'][0]['value'], 'unchanged')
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

    def test_invalid_replacement_identity_never_writes(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            old = self.package(home, 'fixture.ai', 'old')
            wrong = self.package(home, 'other.package', 'wrong')
            path = home / 'composition.toml'
            source = f'schema = 8\n[[activations]]\nsubject = "fixture.ai"\nartifact = "{old}"\nscope-id = "host"\ninstance-id = "fixture"\n'
            path.write_text(source)
            with self.assertRaisesRegex(RuntimeError, 'Replacement artifact/package mismatch'):
                local.refresh_profile(path, home, {'fixture.ai': wrong})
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
                {'slot': 'world-ui', 'packageId': 'rintawa.rtwkit.world-ui', 'enabled': True},
                {'slot': 'translator', 'packageId': 'rintawa.rtwkit.translator', 'enabled': True}])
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
