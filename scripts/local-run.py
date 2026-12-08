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
import subprocess
import sys
import tempfile
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BASELINE = {
    'web-runtime': {'runtime': ['background-task', 'loopback-listen']},
    'web-ui': {'shell': ['background-task', 'world-session-read', 'composition-read', 'world-session-write', 'runtime-policy-write', 'secret-manage', 'asset-read', 'asset-import'], 'home': ['background-task', 'world-session-read', 'asset-read']},
    'settings-ui': {'settings': ['background-task'], 'appearance': ['background-task']},
    'package-manager': {'ui': ['background-task'], 'backend': ['background-task'], 'settings': ['background-task']},
    'ai-provider': {'backend': ['background-task', 'shared-credential-read'], 'settings': ['background-task', 'secret-prompt', 'credential-manage']},
}


def run(args, *, cwd=None, env=None, capture=False):
    return subprocess.run(list(map(str, args)), cwd=cwd, env=env, check=True,
                          text=True, stdout=subprocess.PIPE if capture else None).stdout


def environment(root):
    env = os.environ.copy()
    env['RUSTUP_TOOLCHAIN'] = tomllib.loads((root / 'rust-toolchain.toml').read_text())['toolchain']['channel']
    return env


def digest(path):
    return 'sha256:' + hashlib.sha256(path.read_bytes()).hexdigest()


def source_hash(root):
    names = subprocess.check_output(['git', 'ls-files', '-co', '--exclude-standard', '-z'], cwd=root).split(b'\0')
    result = hashlib.sha256()
    for name in sorted(set(names) - {b''}):
        path = root / os.fsdecode(name)
        if path.is_file():
            result.update(name + b'\0' + path.read_bytes() + b'\0')
    return result.hexdigest()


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


def build_kit(core, kit):
    output = kit / 'target' / 'local-kit'
    output.mkdir(parents=True, exist_ok=True)
    state = output / 'sources.json'
    fingerprint = {'kit': source_hash(kit), 'core': digest(core)}
    packages = sorted((kit / 'packages').glob('*/rtwkit.toml'))
    expected = [p.parent.name + '.rtw' for p in packages] + ['TextRoleplay.rtw']
    if state.exists():
        saved = json.loads(state.read_text())
        if saved.get('source') == fingerprint and set(saved.get('artifacts', {})) == set(expected) and all(
            (output / name).is_file() and digest(output / name) == saved['artifacts'][name] for name in expected
        ):
            print(f'rtwKit: {len(packages)} current packages (verified local build).', flush=True)
            return output
    env = environment(kit)
    run(['cargo', 'build', '--locked', '-p', 'rtwkit-registry-tool'], cwd=kit, env=env)
    metadata = json.loads(run(['cargo', 'metadata', '--no-deps', '--format-version', '1'], cwd=kit, env=env, capture=True))
    builder = Path(metadata['target_directory']) / 'debug' / 'rtwkit-registry-tool'
    revision = run(['git', 'rev-parse', 'HEAD'], cwd=kit, capture=True).strip()
    for config in packages:
        slug = config.parent.name
        version = tomllib.loads(config.read_text())['package']['version']
        print(f'rtwKit: building {slug}…', flush=True)
        run([builder, 'build-package', kit, slug, output, 'local/development', f'pkg-{slug}-v{version}', revision], cwd=kit, env=env)
    # The stock template embeds these exact packages, including optional stock tools.
    with tempfile.TemporaryDirectory(dir=output, prefix='template-') as staging:
        template = Path(staging) / 'TextRoleplay.rtw'
        run([sys.executable, kit / 'scripts/build-roleplay-template.py', '--artifacts', output,
             '--output', template, '--world-atlas', '--memory', '--scenes', '--core', core], cwd=kit, env=env)
        os.replace(template, output / template.name)
    if source_hash(kit) != fingerprint['kit']:
        raise RuntimeError('rtwKit source changed during the build; run again before starting.')
    atomic_write(state, json.dumps({'source': fingerprint, 'artifacts': {name: digest(output / name) for name in expected}}, indent=2).encode())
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
                and base <= slots <= base | {'world-atlas', 'memory', 'dice', 'package-manager', 'world-discovery'}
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--core-source', type=Path, required=True)
    parser.add_argument('arguments', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    arguments = args.arguments
    if arguments[:1] == ['--']:
        arguments = arguments[1:]
    arguments = arguments or ['run']
    core_root = args.core_source.resolve()
    env = environment(core_root)
    # The launcher is the user-facing app, not a native debug session.
    # Cranelift itself must be optimized as well as the generated guest code.
    run(['cargo', 'build', '--release', '--locked', '--manifest-path', core_root / 'Cargo.toml', '-p', 'rintawa', '--bin', 'rintawa'], env=env, cwd=core_root)
    metadata = json.loads(run(['cargo', 'metadata', '--no-deps', '--format-version', '1'], cwd=core_root, env=env, capture=True))
    core = Path(metadata['target_directory']) / 'release/rintawa'
    if command_name(arguments) == 'run' and not any(arg in ('--help', '-h') for arg in arguments):
        selected = next((arguments[i + 1] for i, arg in enumerate(arguments[:-1]) if arg == '--home'), None)
        selected = selected or next((arg.split('=', 1)[1] for arg in arguments if arg.startswith('--home=')), None)
        home = Path(selected or os.environ.get('RINTAWA_HOME', str(Path.home() / '.local/share/rintawa-rp-2026-11-30'))).resolve()
        home.mkdir(parents=True, exist_ok=True)
        run_lock = os.open(home / '.local-kit-run.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(run_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(run_lock)
            raise RuntimeError(f'Already running: {home}') from None
        refuse_running_host(home)
        with lock(ROOT / 'target/local-kit/build.lock', blocking=True):
            artifacts = build_kit(core, ROOT)
            sync_home(core, home, artifacts)
        os.set_inheritable(run_lock, True)
        os.environ['RINTAWA_HOME'] = str(home)
    os.execv(core, [str(core), *arguments])


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        sys.exit(f'Local launch stopped: {error}')
