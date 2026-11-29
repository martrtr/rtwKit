"""Author unpublished stock seed using the supplied Core's actual storage format.

No copied DDL or alternate World writer is used. Core creates an empty temporary
World, exits, then this offline authoring step inserts only declared template data.
Host validates/remaps the seed and separately approves runtime capabilities on use.
"""
from io import BytesIO
from contextlib import closing
import json
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
import uuid
import zipfile

ROOT = 'd855f299-69ac-44a6-85b3-60145af62bdd'
PROFILE = '12c0a39c-7cba-4b90-bcbf-ceb446ac0788'
CALL = 'rintawa/execution-call/v1'
CONTEXT_INPUT = 'rintawa.context.request@1'
CONTEXT = 'rintawa.context.result@1'


def subject(slot, component='backend'):
    return {'instanceId': slot, 'componentId': component}


def rule(slot, operations, component='backend'):
    return {'subject': subject(slot, component), 'operations': operations}


def acl(entries):
    return {'revision': '1', 'entries': entries}


def execution_properties(slots):
    bindings = []

    def bind(key, slot, contract, operations, effect, input_schema, output_schema, version=1):
        bindings.append({'key': key, 'target': {**subject(slot), 'point': CALL,
                         'contract': {'id': contract, 'version': version}},
                         'operations': operations, 'effect': effect,
                         'inputSchema': input_schema, 'outputSchema': output_schema})

    bind('source', 'chat', 'rintawa.chat', ['capture', 'page', 'revalidate'], 'read',
         'rintawa.source.request@1', 'rintawa.source.result@1')
    bind('output', 'chat', 'rintawa.chat', ['finalize'], 'effect',
         'rintawa.output.request@1', 'rintawa.output.receipt@1')
    bind('direction', 'narrative-direction', 'rintawa.direction', ['choose'], 'effect',
         'rintawa.direction.request@1', 'rintawa.direction.selection@1')
    bind('inference', 'ai-provider', 'rintawa.inference.text', ['generate'], 'effect',
         'rintawa.inference.request@1', 'rintawa.inference.result@1')
    context = []

    def contributor(key, slot, contract, phase, required, budget, history=False, related=False, version=1):
        bind(key, slot, contract, ['collect', 'revalidate'] + (['page'] if phase == 'references' else []),
             'read', CONTEXT_INPUT, CONTEXT, version)
        context.append({'binding': key, 'phase': phase, 'required': required,
                        'projection': {'capture': False, 'subjects': True, 'contextRefs': True,
                                       'relatedRefs': related, 'history': history}, 'budgetBytes': budget})

    if 'scenes' in slots:
        contributor('scenes', 'scenes', 'rintawa.scenes', 'references', True, 16384, version=2)
    contributor('character', 'character', 'rintawa.character', 'output', True, 57344)
    if 'world-atlas' in slots:
        contributor('lore', 'world-atlas', 'rintawa.world-atlas', 'output', False, 24576,
                    history=True, related=True)
    if 'memory' in slots:
        contributor('memory', 'memory', 'rintawa.memory', 'output', False, 24576)
    policy = {'source': 'source', 'context': context, 'direction': 'direction',
              'inference': 'inference', 'output': 'output', 'modelChoice': None,
              'maxOutputs': 4, 'allowUnattributed': False}
    profile = {'revision': '1', 'policy': {**subject('narrative-policy'),
               'point': 'rintawa/execution-policy/v1',
               'contract': {'id': 'rintawa.execution-policy', 'version': 1}},
               'bindings': bindings, 'limits': {'steps': 64, 'batch': 8,
               'retainedBytes': 1048576, 'progressBytes': 262144, 'deadlineMillis': 120000}}
    chat_ui = ['allocate', 'begin-create', 'begin-create-context', 'begin-select-persona',
               'begin-choose-greeting', 'begin-send', 'begin-fork', 'begin-set-participants', 'begin-attributed-append']
    character_ui = ['allocate', 'begin-import', 'discard-resource', 'begin-extract-greetings',
                    'begin-create-persona', 'begin-update-persona', 'begin-duplicate-persona', 'begin-delete-persona']
    values = [
        ('narrator', PROFILE, 'rintawa.execution.profile@1', profile),
        ('narrator', ROOT, 'rintawa.execution.admission@1', acl([rule('chat', ['begin'], 'ui')])),
        ('chat', ROOT, 'rintawa.chat.execution@1', {'revision': '1', 'profileId': PROFILE,
         'inputSchema': 'rintawa.narrative.request@1', 'config': policy}),
        ('chat', ROOT, 'rintawa.chat.admission@1', acl([
            rule('narrator', ['capture', 'page', 'revalidate', 'finalize']),
            rule('chat', chat_ui, 'ui'),
            rule('character', ['allocate', 'begin-create', 'begin-create-context', 'begin-choose-greeting'], 'story')])),
        ('character', ROOT, 'rintawa.character.admission@1', acl([
            rule('narrator', ['collect', 'revalidate']), rule('character', character_ui, 'ui'),
            rule('character', character_ui, 'story')])),
        ('narrative-direction', ROOT, 'rintawa.direction.admission@1', acl([rule('narrator', ['choose'])])),
        ('ai-provider', ROOT, 'rintawa.ai-provider.admission@2', acl([
            {'target': subject('ai-provider'), **rule('narrator', ['generate'])},
            {'target': subject('ai-provider'), **rule('narrative-direction', ['generate'])}] +
            ([{'target': subject('ai-provider'), **rule('memory', ['generate'])}] if 'memory' in slots else []))),
    ]
    if 'scenes' in slots:
        values.append(('scenes', ROOT, 'rintawa.scenes.admission@1', acl([
            rule('narrator', ['collect', 'page', 'revalidate']),
            rule('scenes', ['allocate', 'begin-create-scene', 'begin-update-scene', 'begin-add-member',
                            'begin-remove-member', 'begin-set-selection'], 'ui')])))
    if 'world-atlas' in slots:
        values.append(('world-atlas', ROOT, 'rintawa.world-atlas.admission@1', acl([
            rule('narrator', ['collect', 'revalidate']),
            rule('world-atlas', ['allocate', 'list-lore', 'get-lore', 'select-lore',
                 'begin-create-lore', 'begin-update-lore', 'begin-create-location', 'begin-update-location',
                 'begin-create-scene', 'begin-update-scene'], 'ui')])))
    if 'memory' in slots:
        memory_ui = ['get-extraction', 'begin-configure-extraction', 'begin-update-recollection',
                     'begin-set-automatic-policy', 'automatic-status', 'begin-set-automatic',
                     'get-cycles', 'begin-configure-cycles', 'get-affect', 'get-appraisal',
                     'begin-set-affect', 'begin-appraise', 'begin-advance-affect',
                     'begin-set-narration', 'describe', 'allocate', 'list-subscriptions',
                     'get-subscription', 'list-records', 'get-record', 'begin-create-subscription',
                     'begin-set-enabled', 'begin-process', 'begin-create-authored', 'begin-update-record']
        values.append(('memory', ROOT, 'rintawa.memory.admission@1', acl([
            rule('narrator', ['collect', 'revalidate']), rule('memory', memory_ui, 'ui')])))
    return values


def make_seed(core, packages):
    binary = shutil.which(str(core)) if core else None
    if binary is None:
        raise ValueError('provide --core (or RINTAWA_BINARY) to generate the seed with the actual Core format')
    values = execution_properties(set(packages))
    definitions = {}
    for slot, (data, _) in packages.items():
        with zipfile.ZipFile(BytesIO(data)) as archive:
            if 'world-portability.json' not in archive.namelist():
                continue
            for prop in json.loads(archive.read('world-portability.json'))['properties']:
                if prop['componentId'] == 'backend' and prop.get('portable') is True:
                    definitions[slot, prop['key']] = prop['schema']
    with tempfile.TemporaryDirectory(prefix='rtwkit-roleplay-seed-') as temporary:
        home = Path(temporary)
        result = subprocess.run([binary, '--home', str(home), 'world-create'], check=True,
                                text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        match = re.search(r'^world = ([0-9a-f-]{36})$', result.stdout, re.MULTILINE)
        if match is None:
            raise ValueError('Core did not return a canonical World ID')
        path = home / 'worlds' / str(uuid.UUID(match.group(1))) / 'world.sqlite'
        with closing(sqlite3.connect(f'{path.as_uri()}?mode=rw', uri=True)) as database:
            database.execute('PRAGMA foreign_keys = ON')
            tables = {row[0] for row in database.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if tables != {'world', 'items', 'property_registry', 'properties'}:
                raise ValueError('unsupported Core storage format')
            manifest = json.loads(database.execute('SELECT manifest FROM world').fetchone()[0])
            if not isinstance(manifest.get('metadata', {}).get('title'), str):
                raise ValueError('Core-created World has unsupported metadata')
            manifest['metadata']['title'] = 'Text Roleplay'
            database.execute('UPDATE world SET id=?,manifest=?',
                             (uuid.UUID('00000000-0000-7000-8000-000000000000').bytes, json.dumps(manifest, sort_keys=True, separators=(',', ':'))))
            for item in [ROOT, PROFILE]:
                database.execute('INSERT INTO items(id,type,subject,object) VALUES(?,1,NULL,NULL)', (uuid.UUID(item).bytes,))
            for slot, item, key, data in sorted(values):
                schema = definitions.get((slot, key))
                if schema is None:
                    raise ValueError(f'{slot} must declare portable schema {key}; rebuild its artifact')
                name, version = key.rsplit('@', 1)
                database.execute('INSERT INTO property_registry(name,version,schema) VALUES(?,?,?)',
                                 (name, int(version), json.dumps(schema, separators=(',', ':'), sort_keys=True)))
                database.execute('INSERT INTO properties(item,name,version,data) VALUES(?,?,?,?)',
                                 (uuid.UUID(item).bytes, name, int(version), json.dumps(data, separators=(',', ':'), sort_keys=True)))
            database.commit()
            if database.execute('PRAGMA integrity_check').fetchone() != ('ok',) or list(database.execute('PRAGMA foreign_key_check')):
                raise ValueError('invalid generated seed')
            return database.serialize()
