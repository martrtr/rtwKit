#!/usr/bin/env python3
"""Trusted local development launch: current Core plus the complete local rtwKit."""
import argparse
from contextlib import ExitStack, contextmanager
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BASELINE = {
    'web-runtime': {'runtime': ['background-task', 'loopback-listen']},
    'web-ui': {'shell': ['background-task', 'world-session-read', 'composition-read', 'world-session-write', 'runtime-policy-write', 'secret-manage', 'asset-read', 'asset-import'], 'home': ['background-task', 'world-session-read', 'asset-read'], 'settings': ['background-task']},
    'settings-ui': {'settings': ['background-task'], 'appearance': ['background-task']},
    'package-manager': {
        "backend": ["background-task", "composition-read", "composition-write",
                    "runtime-policy-read", "world-session-read", "world-session-write",
                    "asset-import", "native-action", "http-request",
                    "websocket-connect", "component-secret"],
        "ui": ["background-task", "asset-read"], "hub": ["background-task", "asset-read"],
        "settings": ["background-task"], "storage": ["background-task"],
    },
    'ai-provider': {'backend': ['background-task', 'shared-credential-read'], 'settings': ['background-task', 'secret-prompt', 'credential-manage']},
    'translator': {'backend': ['background-task', 'published-preference-read', 'published-preference-write', 'shared-credential-read'], 'settings': ['background-task', 'credential-manage']},
}


def run(args, *, cwd=None, env=None, capture=False):
    return subprocess.run(list(map(str, args)), cwd=cwd, env=env, check=True,
                          text=True, stdout=subprocess.PIPE if capture else None).stdout


def environment(root):
    env = os.environ.copy()
    env['RUSTUP_TOOLCHAIN'] = tomllib.loads((root / 'rust-toolchain.toml').read_text())['toolchain']['channel']
    return env


def build_environment(root):
    """Separate browser production compilation from the UI preview/runtime environment."""
    env = environment(root)
    env['NODE_ENV'] = 'production'
    return env


def build_variables(env):
    # Only compilation-affecting overrides belong to the cache key. In particular,
    # RUST_LOG and RUST_BACKTRACE configure the running application, not its bytes.
    return {key: value for key, value in env.items()
            if key.startswith(('CARGO_BUILD_', 'CARGO_PROFILE_', 'CARGO_TARGET_',
                               'CC_', 'CFLAGS_', 'CXX_', 'CXXFLAGS_', 'AR_'))
            or key in ('CARGO_HOME', 'CARGO_TARGET_DIR', 'CARGO_INCREMENTAL',
                       'CARGO_ENCODED_RUSTFLAGS', 'RUSTFLAGS', 'RUSTC', 'RUSTC_WRAPPER',
                       'RUSTC_WORKSPACE_WRAPPER', 'RUSTDOCFLAGS', 'RUSTUP_TOOLCHAIN',
                       'CC', 'CXX', 'CFLAGS', 'CXXFLAGS', 'AR', 'NODE_ENV')}


def digest(path):
    return 'sha256:' + hashlib.sha256(path.read_bytes()).hexdigest()


def source_files(root):
    """Snapshot tracked and unignored source bytes, including deletions and new files."""
    names = subprocess.check_output(['git', 'ls-files', '-co', '--exclude-standard', '-z'], cwd=root).split(b'\0')
    paths = {os.fsdecode(name) for name in set(names) - {b''}}
    paths.update(('.cargo/config', '.cargo/config.toml'))
    return {name: digest(root / name) for name in sorted(paths) if (root / name).is_file()}


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def package_inputs(kit, packages, metadata, files, env_key):
    """Use Cargo's local path dependency graph; web workspaces share browser sources."""
    by_dir = {Path(row['manifest_path']).parent.resolve(): row for row in metadata['packages']}

    def closure(directory):
        found = set()
        pending = [directory.resolve()]
        while pending:
            path = pending.pop()
            if path in found:
                continue
            if not path.is_relative_to(kit):
                raise RuntimeError(f'Local build dependency outside the kit: {path}')
            found.add(path)
            for dependency in by_dir.get(path, {}).get('dependencies', []):
                if dependency.get('path'):
                    pending.append(Path(dependency['path']).resolve())
        return {path.relative_to(kit).as_posix() + '/' for path in found}

    # Every package goes through the registry tool and shares the Cargo lockfile.
    common = closure(kit / 'tools/registry-tool')
    root_files = {'Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'LICENSE', 'registry.toml',
                  'flake.nix', 'flake.lock', 'scripts/local-run.py'}
    result = {}
    for config in packages:
        directory = config.parent
        prefixes = common | {directory.relative_to(kit).as_posix() + '/', '.cargo/'}
        names = set(root_files)
        # Some RTWs wrap a workspace crate instead of owning a Cargo manifest.
        crate = directory if (directory / 'Cargo.toml').is_file() else kit / 'crates' / directory.name
        if (crate / 'Cargo.toml').is_file():
            prefixes |= closure(crate) | closure(kit / 'tools/componentize') | {'wit/'}
        if (directory / 'package.json').is_file():
            prefixes |= {'web/bridge/src/', 'web/domain/src/', 'web/ui/src/'}
            names |= {'web/bridge/package.json', 'web/domain/package.json', 'web/ui/package.json', 'web/bridge/build.mjs'}
            names |= {'package.json', 'package-lock.json', 'tsconfig.json', 'scripts/assemble-web-package.mjs'}
        selected = {name: value for name, value in files.items()
                    if name in names or any(name.startswith(prefix) for prefix in prefixes)}
        if directory.name == 'web-ui':
            selected['browser-target'] = os.environ.get('RTWKIT_BROWSER_TARGET', '')
            selected['watch-shell'] = os.environ.get('VITE_RTWKIT_WATCH', '')
        result[config.parent.name + '.rtw'] = fingerprint([selected, env_key])
    return result


@contextmanager
def lock(path, *, blocking=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        yield fd
    except BlockingIOError:
        raise RuntimeError(f'Already running or being updated: {path}') from None
    finally:
        os.close(fd)


def atomic_write(path, data):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.' + path.name, delete=False) as output:
            temporary = Path(output.name)
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


def package_manifest(path):
    with zipfile.ZipFile(path) as archive:
        root = tomllib.loads(archive.read('rtw.toml').decode())
        if root['content'] != 'rintawa.extension@1':
            raise RuntimeError(f'Not an extension: {path}')
        return tomllib.loads(archive.read(root['entry']).decode())


def build_kit(core, kit, selected=None, *, output=None):
    """Build changed RTWs only. A single-package build never refreshes the template/home."""
    kit = kit.resolve()
    output = output or kit / 'target' / 'local-kit'
    output.mkdir(parents=True, exist_ok=True)
    state = output / 'sources.json'
    saved = json.loads(state.read_text()) if state.exists() else {}
    if saved.get('schema') != 2:
        saved = {}
    artifacts = saved.get('artifacts', {})
    inputs = saved.get('inputs', {})
    packages = sorted((kit / 'packages').glob('*/rtwkit.toml'))
    expected = {p.parent.name + '.rtw' for p in packages}
    if selected is not None and selected + '.rtw' not in expected:
        raise RuntimeError(f'Unknown package {selected!r}. Choose: ' + ', '.join(sorted(p[:-4] for p in expected)))

    env = build_environment(kit)
    metadata = json.loads(run(['cargo', 'metadata', '--locked', '--no-deps', '--format-version', '1'], cwd=kit, env=env, capture=True))
    # Toolchain and explicit build overrides can affect output independently of sources.
    toolchain = {'rust': run(['rustc', '-Vv'], cwd=kit, env=env, capture=True),
                 'cargo': run(['cargo', '--version'], cwd=kit, env=env, capture=True),
                 'node': run(['node', '--version'], cwd=kit, env=env, capture=True),
                 'npm': run(['npm', '--version'], cwd=kit, env=env, capture=True),
                 'environment': build_variables(env)}
    files = source_files(kit)
    current = package_inputs(kit, packages, metadata, files, toolchain)

    def valid(name, key):
        path = output / name
        return inputs.get(name) == key and path.is_file() and digest(path) == artifacts.get(name)

    changed = [config for config in packages if (selected is None or config.parent.name == selected)
               and not valid(config.parent.name + '.rtw', current[config.parent.name + '.rtw'])]
    if changed:
        run(['cargo', 'build', '--locked', '-p', 'rtwkit-registry-tool'], cwd=kit, env=env)
        builder = Path(metadata['target_directory']) / 'debug' / 'rtwkit-registry-tool'
        revision = run(['git', 'rev-parse', 'HEAD'], cwd=kit, capture=True).strip()
        for config in changed:
            slug = config.parent.name
            name = slug + '.rtw'
            version = tomllib.loads(config.read_text())['package']['version']
            print(f'rtwKit: building {slug}…', flush=True)
            # The registry builder also emits presentation sidecars. Stage all output;
            # a failed build must not destroy the last verified archive.
            with tempfile.TemporaryDirectory(dir=output, prefix='package-') as staging:
                run([builder, 'build-package', kit, slug, staging, 'local/development', f'pkg-{slug}-v{version}', revision], cwd=kit, env=env)
                for path in Path(staging).iterdir():
                    os.replace(path, output / path.name)
            artifacts[name] = digest(output / name)
            inputs[name] = current[name]
    print(f'rtwKit: {len(changed)} rebuilt; {(1 if selected else len(packages)) - len(changed)} verified cached.', flush=True)

    if selected is None:
        # The template embeds these packages, not the independent Host shell or manager.
        template_sources = {name: artifacts[name] for name in expected if name not in ('web-ui.rtw', 'package-manager.rtw', 'studio.rtw')}
        template_key = fingerprint([template_sources, digest(core),
                                    {name: files.get(name) for name in ('scripts/build-roleplay-template.py', 'scripts/roleplay_seed.py')}])
        if not valid('TextRoleplay.rtw', template_key):
            print('rtwKit: building TextRoleplay template…', flush=True)
            with tempfile.TemporaryDirectory(dir=output, prefix='template-') as staging:
                template = Path(staging) / 'TextRoleplay.rtw'
                run([sys.executable, kit / 'scripts/build-roleplay-template.py', '--artifacts', output,
                     '--output', template, '--world-atlas', '--memory', '--scenes', '--core', core], cwd=kit, env=env)
                os.replace(template, output / template.name)
            artifacts['TextRoleplay.rtw'] = digest(output / 'TextRoleplay.rtw')
            inputs['TextRoleplay.rtw'] = template_key

    if source_files(kit) != files:
        raise RuntimeError('rtwKit source changed during the build; run again before starting.')
    allowed = expected | {'TextRoleplay.rtw'}
    atomic_write(state, json.dumps({'schema': 2,
        'inputs': {name: key for name, key in inputs.items() if name in allowed},
        'artifacts': {name: value for name, value in artifacts.items() if name in allowed}},
        indent=2).encode())
    return output


def refuse_running_host(home):
    for entry in Path('/proc').iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            if Path(os.readlink(entry / 'exe')).name != 'rintawa':
                continue
            argv = (entry / 'cmdline').read_bytes().decode().split('\0')
            if 'run' not in argv:
                continue
            env = dict(part.split('=', 1) for part in (entry / 'environ').read_bytes().decode().split('\0') if '=' in part)
            other = next((argv[i + 1] for i, arg in enumerate(argv[:-1]) if arg == '--home'), None)
            other = other or next((arg.split('=', 1)[1] for arg in argv if arg.startswith('--home=')), None)
            other = other or env.get('RINTAWA_HOME') or str(Path(env.get('XDG_DATA_HOME', str(Path.home() / '.local/share'))) / 'rintawa')
            path = Path(other)
            if not path.is_absolute():
                path = Path(os.readlink(entry / 'cwd')) / path
            if path.resolve() == home:
                raise RuntimeError(f'Stop the running Host (PID {entry.name}) before refreshing {home}.')
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue


def refresh_profile(path, home, replacements):
    original = path.read_text()
    before = tomllib.loads(original)
    if before.get('schema') != 8:
        raise RuntimeError(f'Unsupported profile schema in {path}; no automatic migration.')
    candidate = copy.deepcopy(before)
    edits = {}
    removed = set()
    manifests = {}
    owners = {}

    def verified_manifest(artifact):
        if artifact not in manifests:
            if not re.fullmatch(r'sha256:[0-9a-f]{64}', artifact):
                raise RuntimeError(f'Invalid artifact digest in {path}')
            stored = home / 'artifacts' / 'sha256' / (artifact[7:] + '.rtw')
            if digest(stored) != artifact:
                raise RuntimeError(f'Invalid stored artifact in {path}')
            manifests[artifact] = package_manifest(stored)
        return manifests[artifact]

    for table in ('activations', 'execution_requirements'):
        for index, row in enumerate(candidate.get(table, [])):
            old = row['artifact']
            manifest = verified_manifest(old)
            subject = manifest['id']
            if table == 'activations' and row['subject'] != subject:
                raise RuntimeError(f'Artifact/package mismatch in {path}')
            selected = replacements.get(subject, old)
            if selected != old:
                manifest = verified_manifest(selected)
                if manifest['id'] != subject:
                    raise RuntimeError(f'Replacement artifact/package mismatch in {path}')
                row['artifact'] = selected
                edits[(table, index)] = selected
            if table == 'activations':
                owners[(row['scope-id'], row['instance-id'])] = {
                    component['id']: component.get('permissions', {})
                    for component in manifest.get('components', [])
                }

    def owner(grant):
        return (grant['scope-id'], grant['instance-id'])

    def permissions(grant):
        return owners.get(owner(grant), {}).get(grant['component-id'], {})

    def retain(table, allowed):
        if table not in candidate:
            return
        rows = candidate[table]
        kept = []
        for index, grant in enumerate(rows):
            if allowed(grant):
                kept.append(grant)
            else:
                removed.add((table, index))
        if kept or not rows:
            candidate[table] = kept
        else:
            del candidate[table]

    # Mirror native activation replacement: retain existing approvals only if
    # the selected exact manifest still requests them. Also reconcile profiles
    # that already point at the new artifact after an earlier interrupted refresh.
    retain('runtime_permissions', lambda grant: grant['permission'] in permissions(grant).get('runtime', []))
    http_owners = {(owner(grant), grant['component-id']) for grant in candidate.get('runtime_permissions', [])
                   if grant['permission'] == 'http-request'}
    retain('http_loopback_origins', lambda grant: (owner(grant), grant['component-id']) in http_owners)

    def secret_requested(grant):
        secret_path = grant['path']
        return any(pattern == secret_path
                   or (pattern.endswith('.*') and secret_path.startswith(pattern[:-1]))
                   for pattern in permissions(grant).get('secret-read', []))

    retain('secret_read_grants', secret_requested)
    if not edits and not removed:
        return False
    # Preserve all unrelated profile bytes, including preferences and identities.
    # Remove only invalid approval records, never secret values or World data.
    section = None
    indexes = {}
    lines = []
    applied = set()
    for line in original.splitlines(keepends=True):
        header = re.fullmatch(r'\[\[([a-z_]+)\]\]\s*', line.strip())
        if header:
            section = header.group(1)
            indexes[section] = indexes.get(section, -1) + 1
        elif line.lstrip().startswith('['):
            section = None
        key = (section, indexes.get(section, -1))
        if key in removed:
            applied.add(key)
            continue
        if key in edits and re.match(r'^artifact\s*=', line):
            line = re.sub(r'"sha256:[0-9a-f]{64}"', json.dumps(edits[key]), line, count=1)
            applied.add(key)
        lines.append(line)
    updated = ''.join(lines)
    if applied != set(edits) | removed or tomllib.loads(updated) != candidate:
        raise RuntimeError(f'Cannot safely refresh profile {path}')
    atomic_write(path, updated.encode())
    print(f'rtwKit: refreshed {path.relative_to(home)} ({len(edits)} selections, {len(removed)} obsolete approvals).', flush=True)
    return True


def new_ui_background_components(previous, current):
    """The local kit installer enables the basic lifecycle of newly added stock UI.

    Existing components, including revoked permissions, are never re-granted.
    Network, storage and all other capabilities remain explicit Host approvals.
    """
    old_ids = {c['id'] for c in previous.get('components', [])}
    return [c['id'] for c in current.get('components', [])
            if c['id'] not in old_ids and c.get('kind') == 'ui'
            and c.get('target') == 'rintawa.runtime.web-bundle@2'
            and 'background-task' in c.get('permissions', {}).get('runtime', [])]


def new_shell_composition_read(previous, current):
    """Only newly declared read access of the trusted stock shell; never re-grant revocations."""
    def requested(manifest):
        return any(c['id'] == 'shell' and 'composition-read' in c.get('permissions', {}).get('runtime', [])
                   for c in manifest.get('components', []))
    return not requested(previous) and requested(current)


def stock_roleplay_template(path):
    """Recognize stock catalog entries only; never load their World seed."""
    try:
        with zipfile.ZipFile(path) as archive:
            if len(archive.namelist()) != len(set(archive.namelist())):
                return False
            root = tomllib.loads(archive.read('rtw.toml').decode())
            if root != {'format': 1, 'content': 'rintawa.world-template@1', 'entry': 'template.json'}:
                return False
            document = json.loads(archive.read('template.json'))
        if document['format'] != 1 or document['name'] != 'Text Roleplay' or document['assets'] != []:
            return False
        base = {'chat', 'character', 'narrator', 'ai-provider', 'narrative-policy',
                'narrative-direction', 'settings-ui', 'scenes'}
        if (document['description'], document['entry']) == (
                'Narrator-led roleplay with native Characters, editable scenes and configurable AI.',
                {'slot': 'narrator', 'componentId': 'ui'}):
            base |= {'execution', 'tavern'}
        elif (document['description'], document['entry']) != (
                'A character-first story with independent Characters, Chat, Narrator and configurable AI.',
                {'slot': 'character', 'componentId': 'story'}):
            return False
        slots = {row['slot'] for row in document['components']}
        return (len(slots) == len(document['components'])
                and base <= slots <= base | {'world-ui', 'world-atlas', 'memory', 'dice', 'package-manager', 'translator'}
                and all(row['packageId'] == 'rintawa.rtwkit.' + row['slot']
                        and row['enabled'] is True for row in document['components']))
    except (zipfile.BadZipFile, KeyError, ValueError, TypeError):
        return False


def archive_stock_templates(home, current):
    store = home / 'artifacts/sha256'
    history = home / 'artifacts/local-template-history'
    current_digest = digest(current)
    installed = store / (current_digest.removeprefix('sha256:') + '.rtw')
    if (installed.is_symlink() or not installed.is_file()
            or not stock_roleplay_template(installed) or digest(installed) != current_digest):
        raise RuntimeError('Current stock template was not installed correctly.')
    for path in sorted(store.glob('*.rtw')):
        if (path == installed or not re.fullmatch(r'[0-9a-f]{64}\.rtw', path.name)
                or path.is_symlink() or not path.is_file() or not stock_roleplay_template(path)):
            continue
        expected = 'sha256:' + path.stem
        if digest(path) != expected:
            continue
        history.mkdir(exist_ok=True)
        # A newly created history directory must itself be durable before the
        # last catalog link can be removed.
        directory = os.open(history.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        destination = history / path.name
        try:
            os.link(path, destination)  # Preserve exact bytes; never overwrite history.
        except FileExistsError:
            if destination.is_symlink() or digest(destination) != expected:
                raise RuntimeError(f'Conflicting template history: {destination}') from None
        # Persist the archive entry before removing its catalog alias.
        directory = os.open(history, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        path.unlink()
        print(f'rtwKit: archived superseded Text Roleplay template {path.stem}.', flush=True)


def sync_home(core, home, artifacts):
    refuse_running_host(home)
    # A saved baseline, including an empty one, is the user's composition.
    # Bootstrap only a new home; never repair intentionally removed selections.
    bootstrap = not (home / 'profiles/baseline.toml').exists()
    def cli(*args):
        return run([core, '--home', home, *args], capture=True)
    # Native import validates every RTW before a profile can reference it.
    packages = {}
    names = json.loads((artifacts / 'sources.json').read_text())['artifacts']
    for path in sorted(artifacts / name for name in names):
        cli('package-install', path)
        if path.name != 'TextRoleplay.rtw':
            manifest = package_manifest(path)
            packages[manifest['id']] = (path, digest(path), manifest)
    # World locks precede every selection update, including native baseline install.
    # CAS imports above are immutable and safe even when an active World blocks refresh.
    world_paths = sorted((home / 'worlds').glob('*/composition.toml'))
    new_ui_grants = set()
    with ExitStack() as locks:
        for path in world_paths:
            locks.enter_context(lock(path.parent / 'runtime.lock'))
        # Inspect the previously selected verified manifests before replacing them.
        for profile_path in sorted((home / 'profiles').glob('*.toml')) + world_paths:
            for activation in tomllib.loads(profile_path.read_text()).get('activations', []):
                package = packages.get(activation['subject'])
                if package is None:
                    continue
                old = home / 'artifacts/sha256' / (activation['artifact'].removeprefix('sha256:') + '.rtw')
                previous = package_manifest(old)
                for component in new_ui_background_components(previous, package[2]):
                    new_ui_grants.add((activation.get('scope-id', 'host'), activation['instance-id'], component, 'background-task'))
                if (activation.get('scope-id', 'host') == 'host' and activation.get('slot') is None
                        and activation['subject'] == 'rintawa.rtwkit.web-ui'
                        and new_shell_composition_read(previous, package[2])):
                    new_ui_grants.add(('host', activation['instance-id'], 'shell', 'composition-read'))
        baseline = home / 'profiles/baseline.toml'
        existing = tomllib.loads(baseline.read_text()).get('activations', []) if baseline.exists() else []
        installed = {row['subject'] for row in existing}
        defaults = {row['subject']: row for row in existing if row.get('slot') is None}
        for subject, (path, _, manifest) in packages.items():
            slug = path.stem
            if subject in defaults or (bootstrap and subject not in installed and slug in BASELINE):
                if subject in defaults and defaults[subject]['artifact'] == packages[subject][1]:
                    continue
                output = cli('install', path)
                if subject not in installed:
                    instance = re.search(r'^instance = (.+)$', output, re.MULTILINE).group(1)
                    components = {c['id']: c for c in manifest['components']}
                    for component, grants in BASELINE.get(slug, {}).items():
                        requested = components.get(component, {}).get('permissions', {}).get('runtime', [])
                        for permission in grants:
                            if permission in requested:
                                cli('grant-runtime', instance, component, permission)
        replacements = {subject: entry[1] for subject, entry in packages.items()}
        paths = sorted((home / 'profiles').glob('*.toml')) + world_paths
        for path in paths:
            locks.enter_context(lock(path.with_suffix('.toml.lock')))
        for path in paths:
            refresh_profile(path, home, replacements)
        archive_stock_templates(home, artifacts / 'TextRoleplay.rtw')
    # The native CLI acquires profile locks itself, so grant after releasing ours.
    for scope, instance, component, permission in sorted(new_ui_grants):
        cli('grant-runtime', instance, component, permission, '--scope', scope)
    print(f'rtwKit: {len(packages)} current packages available in {home}; saved composition respected.', flush=True)


def command_name(arguments):
    values = iter(arguments)
    for arg in values:
        if arg == '--home':
            next(values, None)
        elif arg.startswith('--home='):
            continue
        elif arg.startswith('-'):
            return None
        else:
            return arg
    return None


def build_core(core_root, profile):
    env = environment(core_root)
    # Native development uses Cargo's normal incremental caches. Release remains available.
    run(['cargo', 'build', '--profile', profile, '--locked', '--manifest-path', core_root / 'Cargo.toml', '-p', 'rintawa', '--bin', 'rintawa'], env=env, cwd=core_root)
    metadata = json.loads(run(['cargo', 'metadata', '--locked', '--no-deps', '--format-version', '1'], cwd=core_root, env=env, capture=True))
    core = Path(metadata['target_directory']) / ('debug' if profile == 'dev' else profile) / 'rintawa'
    return core


def watch_snapshot(root):
    # Git supplies the same ignore rules as the package cache, including new files.
    # Stat inputs only, so an idle watcher never hashes archives or reads World data.
    names = subprocess.check_output(['git', 'ls-files', '-co', '--exclude-standard', '-z'], cwd=root)
    paths = {os.fsdecode(name) for name in names.split(b'\0') if name}
    paths.update(('.cargo/config', '.cargo/config.toml'))
    snapshot = {}
    for name in paths:
        if not name.startswith(('apps/', 'crates/', 'packages/', 'web/', 'tools/', 'wit/', '.cargo/')) and name not in (
                'Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'package.json', 'package-lock.json',
                'tsconfig.json', 'LICENSE', 'registry.toml', 'scripts/assemble-web-package.mjs',
                'scripts/build-roleplay-template.py', 'scripts/roleplay_seed.py'):
            continue
        try:
            info = (root / name).stat()
        except FileNotFoundError:
            continue
        snapshot[name] = (info.st_mtime_ns, info.st_size, info.st_ino)
    return snapshot


def stop_host(host):
    if host is not None and host.poll() is None:
        host.send_signal(signal.SIGINT)
        host.wait()


def update_shell(core, home, artifacts, previous):
    # Only replace the default shell we launched. Never reactivate a removed
    # package or overwrite a different build selected in Package Manager.
    baseline = tomllib.loads((home / 'profiles/baseline.toml').read_text())
    selected = next((row for row in baseline.get('activations', [])
                     if row['subject'] == 'rintawa.rtwkit.web-ui' and row.get('slot') is None), None)
    if not selected or selected['artifact'] != previous or not selected.get('enabled', True):
        print('rtwKit: shell selection changed. Use Package Manager to select the new build.', flush=True)
        return
    run([core, '--home', home, 'install', artifacts / 'web-ui.rtw'], capture=True)
    print('rtwKit: shell updated. Reloading the browser on activation.', flush=True)


def watch_app(core_root, profile, home):
    """Serialize builds and keep the running Host alive until a build succeeds."""
    home.mkdir(parents=True, exist_ok=True)
    os.environ['RINTAWA_HOME'] = str(home)
    os.environ['VITE_RTWKIT_WATCH'] = '1'
    host = None
    applied = None
    observed = None

    def snapshot():
        return watch_snapshot(core_root), watch_snapshot(ROOT)

    def interrupt(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    with lock(home / '.local-kit-run.lock') as run_lock:
        refuse_running_host(home)
        print(f'rtwKit: watching Core and Kit sources. Home: {home}', flush=True)
        try:
            while True:
                if host is not None and host.poll() is not None:
                    raise SystemExit(host.returncode)
                current = snapshot()
                if current == observed:
                    time.sleep(0.7)
                    continue
                if observed is not None:
                    time.sleep(0.3)
                    if snapshot() != current:
                        continue
                observed = current
                building = True
                try:
                    with lock(ROOT / 'target/local-kit/build.lock', blocking=True):
                        if applied is None or current[0] != applied[0]:
                            core = build_core(core_root, profile)
                        artifacts = build_kit(core, ROOT)
                        building = False
                        if snapshot() != current:
                            print('rtwKit: inputs changed during build. Retrying.', flush=True)
                            observed = None
                            continue
                        built = json.loads((artifacts / 'sources.json').read_text())['artifacts']
                        if applied is not None and current[0] == applied[0]:
                            changed = {name for name in built.keys() | installed.keys()
                                       if built.get(name) != installed.get(name)}
                            if not changed:
                                applied = current
                                continue
                            if changed == {'web-ui.rtw'} and 'web-ui.rtw' in built:
                                update_shell(core, home, artifacts, installed.get('web-ui.rtw'))
                                installed = built
                                applied = current
                                continue
                        if host is not None:
                            print('rtwKit: restarting Host for updated Core or package composition.', flush=True)
                            stop_host(host)
                            host = None
                        sync_home(core, home, artifacts)
                        host = subprocess.Popen([core, '--home', home, 'run'], pass_fds=(run_lock,),
                                                start_new_session=True)
                        installed = built
                        applied = current
                except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
                    if snapshot() != current:
                        observed = None
                        continue
                    if host is None and (not building or not isinstance(error, subprocess.CalledProcessError)):
                        raise
                    print(f'rtwKit: update failed: {error}. Watching for the next edit.', file=sys.stderr)
        except KeyboardInterrupt:
            pass
        finally:
            stop_host(host)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--core-source', type=Path, required=True)
    parser.add_argument('arguments', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    arguments = args.arguments
    if arguments[:1] == ['--']:
        arguments = arguments[1:]
    arguments = arguments or ['run']
    command = command_name(arguments)
    if command == 'kit-package':
        if any(arg in ('--help', '-h') for arg in arguments):
            print('Usage: kit-package SLUG — build one immutable RTW without Core or home changes.')
            return
        if len(arguments) != 2:
            parser.error('kit-package requires exactly one package slug')
        with lock(ROOT / 'target/local-kit/build.lock', blocking=True):
            artifacts = build_kit(None, ROOT, selected=arguments[1])
        print(f'RTW: {artifacts / (arguments[1] + ".rtw")}', flush=True)
        return
    if command in ('kit-install', 'kit-build') and any(arg in ('--help', '-h') for arg in arguments):
        print('Usage: kit-build — build Core, changed RTWs and stock template; no installation.' if command == 'kit-build'
              else 'Usage: kit-install [--home PATH] — build and install the complete kit in a stopped home.')
        return
    core_root = args.core_source.resolve()
    profile = os.environ.get('RINTAWA_CORE_PROFILE', 'app-dev')
    if profile not in ('dev', 'app-dev', 'release'):
        parser.error('RINTAWA_CORE_PROFILE must be dev, app-dev or release')
    if command == 'watch':
        options = argparse.ArgumentParser(prog='npm run dev:app --')
        options.add_argument('--home', type=Path, default=Path(os.environ['RINTAWA_HOME']))
        options.add_argument('--once', action='store_true', help='Run one Host tick and exit')
        options.add_argument('--no-watch', action='store_true', help='Launch once without watching sources')
        settings = options.parse_args(arguments[1:])
        if not settings.once and not settings.no_watch:
            watch_app(core_root, profile, settings.home.resolve())
            return
        arguments = ['run', '--home', str(settings.home)] + (['--once'] if settings.once else [])
        command = 'run'
    core = build_core(core_root, profile)
    if command == 'kit-build':
        if arguments != ['kit-build']:
            parser.error('kit-build takes no arguments')
        with lock(ROOT / 'target/local-kit/build.lock', blocking=True):
            artifacts = build_kit(core, ROOT)
        print(f'RTWs: {artifacts}', flush=True)
        return
    if command in ('run', 'kit-install') and not any(arg in ('--help', '-h') for arg in arguments):
        selected = next((arguments[i + 1] for i, arg in enumerate(arguments[:-1]) if arg == '--home'), None)
        selected = selected or next((arg.split('=', 1)[1] for arg in arguments if arg.startswith('--home=')), None)
        if command == 'kit-install':
            install_args = argparse.ArgumentParser(prog='kit-install', description='Install the complete local kit into a stopped development home.')
            install_args.add_argument('--home')
            parsed = install_args.parse_args([arg for i, arg in enumerate(arguments) if i != arguments.index('kit-install')])
            selected = parsed.home
        home = Path(selected or os.environ.get('RINTAWA_HOME', str(Path.home() / '.local/share/rintawa-rp-2026-11-30'))).resolve()
        home.mkdir(parents=True, exist_ok=True)
        with lock(home / '.local-kit-run.lock') as run_lock:
            refuse_running_host(home)
            with lock(ROOT / 'target/local-kit/build.lock', blocking=True):
                artifacts = build_kit(core, ROOT)
                sync_home(core, home, artifacts)
            if command == 'kit-install':
                print(f'Installed kit into {home}', flush=True)
                return
            os.set_inheritable(run_lock, True)
            os.environ['RINTAWA_HOME'] = str(home)
            os.execv(core, [str(core), *arguments])
    os.execv(core, [str(core), *arguments])


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        sys.exit(f'Local launch stopped: {error}')
