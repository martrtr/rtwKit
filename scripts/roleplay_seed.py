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


def execution_properties(slots, adapter=None, *, character_expressions=False, custom_expressions=()):
    """Native draft World, explicit selected-owner ACLs, and generic runner bindings."""
    bindings = []
    context = []

    def bind(key, slot, contract, operations, effect, input_schema, output_schema, version=1):
        bindings.append({'key': key, 'target': {**subject(slot), 'point': CALL,
                         'contract': {'id': contract, 'version': version}},
                         'operations': operations, 'effect': effect,
                         'inputSchema': input_schema, 'outputSchema': output_schema})

    bind('source', 'chat', 'rintawa.chat', ['capture', 'page', 'revalidate'], 'read',
         'rintawa.source.request@1', 'rintawa.source.result@1')
    tags = list(dict.fromkeys(custom_expressions))
    if len(tags) > 64 or any(not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', tag) for tag in tags):
        raise ValueError('expected up to 64 custom expression tags of 1-64 identifier characters')
    structured = character_expressions or bool(tags)
    publication = 'publish-expression' if structured else 'finalize'
    bind('output', 'chat', 'rintawa.chat', [publication], 'effect',
         'rintawa.output.expression@1' if structured else 'rintawa.output.request@1', 'rintawa.output.receipt@1')
    bind('direction', 'narrative-direction', 'rintawa.direction', ['choose'], 'effect',
         'rintawa.direction.request@1', 'rintawa.direction.selection@2')
    bind('inference', 'ai-provider', 'rintawa.inference.text', ['generate'], 'effect',
         'rintawa.inference.request@3', 'rintawa.inference.result@1', version=2)

    bind('preset', 'ai-provider', 'rintawa.inference.text', ['active-preset'], 'read',
         'rintawa.inference.request@3', 'rintawa.inference.preset@1', version=2)

    def contributor(key, slot, contract, phase, required, budget, *, history=False,
                    related=False, version=1, min_subjects=None):
        operations = ['collect', 'revalidate'] + (['page'] if phase in ('candidates', 'references') else [])
        bind(key, slot, contract, operations, 'read', CONTEXT_INPUT, CONTEXT, version)
        context.append({'binding': key, 'phase': phase, 'required': required,
                        'projection': {'capture': False, 'subjects': True, 'contextRefs': True,
                                       'relatedRefs': related, 'history': history}, 'budgetBytes': budget,
                        **({'minEligibleSubjects': min_subjects} if min_subjects is not None else {})})

    contributor('character-candidates', 'character', 'rintawa.character', 'candidates', True, 57344, version=2)
    contributor('scenes', 'scenes', 'rintawa.scenes', 'references', True, 16384, version=2)
    contributor('character-direction', 'character', 'rintawa.character', 'direction', True, 16384, version=2, min_subjects=2)
    contributor('character-output', 'character', 'rintawa.character', 'output', True, 57344, version=2)
    contributor('narrator-output', 'narrator', 'rintawa.narrator', 'output', True, 57344)
    if 'world-atlas' in slots:
        contributor('lore', 'world-atlas', 'rintawa.world-atlas', 'output', False, 24576,
                    history=True, related=True)
    if 'memory' in slots:
        contributor('memory', 'memory', 'rintawa.memory', 'output', False, 24576,
                    history=True)

    if 'events' in slots:
        contributor('events', 'events', 'rintawa.events', 'output', False, 8192)
        context[-1]['projection']['contextRefs'] = False

    policy = {'source': 'source', 'context': context, 'direction': 'direction',
              'preset': 'preset', 'inference': 'inference', 'output': 'output', 'modelChoice': None,
              'maxOutputs': 3, 'allowUnattributed': False}
    if 'world-discovery' in slots:
        bind('introductions', 'world-discovery', 'rintawa.discovery', ['introduce'], 'effect',
             'rintawa.discovery.introductions@1', 'rintawa.discovery.joined@1')
        bind('perspective', 'world-discovery', 'rintawa.discovery', ['perspective'], 'read',
             'rintawa.discovery.subject@1', 'rintawa.discovery.perspective@1')
        policy['introductions'] = {'binding': 'introductions', 'perspective': 'perspective', 'actorKind': 'rintawa.character.actor',
                                   'placeKind': 'rintawa.world-atlas.location'}
    if structured:
        policy['characterExpressions'] = True
    if tags:
        policy['customExpressions'] = tags
    profile = {'revision': '1', 'policy': {**subject('narrative-policy'),
               'point': 'rintawa/execution-policy/v1',
               'contract': {'id': 'rintawa.execution-policy', 'version': 1}},
               'bindings': bindings, 'limits': {'steps': 1024, 'batch': 8,
               'retainedBytes': 1048576, 'progressBytes': 262144, 'deadlineMillis': 900000}}
    narrator_ui = ['begin-analyze-card', 'begin-store-document', 'begin-import', 'begin-save-draft',
                   'begin-finalize', 'begin-configure']
    character_ui = ['allocate', 'begin-store-asset', 'discard-resource',
                    'begin-ensure-profile', 'begin-update-profile']
    chat_ui = ['allocate', 'begin-attributed-append']
    values = [
        ('execution', PROFILE, 'rintawa.execution.profile@2', profile),
        ('execution', ROOT, 'rintawa.execution.admission@1', acl([rule('chat', ['begin'], 'ui')] + ([rule('world-discovery', ['maintenance-acquire', 'maintenance-renew', 'maintenance-release'])] if 'world-discovery' in slots else []))),
        ('chat', ROOT, 'rintawa.chat.execution@1', {'revision': '1', 'profileId': PROFILE,
         'inputSchema': 'rintawa.narrative.request@1', 'config': policy}),
        ('chat', ROOT, 'rintawa.chat.admission@1', acl([
            rule('execution', ['capture', 'page', 'revalidate', publication]),
            rule('chat', chat_ui, 'ui'),
            rule('narrator', ['allocate', 'begin-ensure-create',
                              'begin-ensure-attributed-append', 'begin-ensure-fork', 'begin-select-opening'])])),
        ('character', ROOT, 'rintawa.character.admission@1', acl([
            rule('execution', ['collect', 'page', 'revalidate']),
            rule('character', character_ui, 'ui'),
            rule('narrator', ['begin-ensure-profile', 'begin-ensure-discovered']),
            rule('narrator', ['begin-store-asset', 'discard-resource', 'begin-update-profile'], 'ui')])),
        ('narrator', ROOT, 'rintawa.narrator.setup@1', {'revision': '0', 'phase': 'draft',
            'setupId': ROOT, 'draftRef': None, 'frozenSnapshotRef': None,
            'reservedIds': None, 'receipts': [], 'assets': []}),
        ('narrator', ROOT, 'rintawa.narrator.admission@1', acl([
            rule('execution', ['collect', 'revalidate']),
            rule('narrator', narrator_ui, 'ui'),
            rule('chat', ['begin-create', 'begin-fork', 'begin-select-opening'], 'ui')])),
        ('narrative-direction', ROOT, 'rintawa.direction.admission@1', acl([rule('execution', ['choose'])])),
        ('ai-provider', ROOT, 'rintawa.ai-provider.admission@2', acl([
            {'target': subject('ai-provider'), **rule('execution', ['generate'])},
            {'target': subject('ai-provider'), **rule('narrator', ['generate'])},
            {'target': subject('ai-provider'), **rule('narrative-direction', ['generate'])}] +
            [{'target': subject('ai-provider'), **rule(slot, ['generate'], 'ui')}
             for slot in ('character', 'world-atlas', 'narrator') if slot in slots] +
            ([{'target': subject('ai-provider'), **rule('memory', ['generate', 'generate-background'])}] if 'memory' in slots else []))),
        ('scenes', ROOT, 'rintawa.scenes.admission@1', acl([
            rule('execution', ['collect', 'page', 'revalidate']),
            rule('narrator', ['begin-ensure-context']),
            rule('scenes', ['allocate', 'begin-create-scene', 'begin-update-scene', 'begin-add-member',
                            'begin-remove-member', 'begin-set-selection'], 'ui')])),
    ]
    if 'events' in slots:
        readers = [rule('execution', ['collect', 'revalidate'])]
        if adapter:
            readers.append(rule(adapter[0], ['publish', 'subscribe', 'watch', 'read', 'unsubscribe'], adapter[1]))
        if 'initiative' in slots:
            readers.append(rule('initiative', ['subscribe', 'read', 'unsubscribe']))
            controllers = [rule(adapter[0], ['arm', 'status', 'disarm'], adapter[1])] if adapter else []
            values.append(('initiative', ROOT, 'rintawa.initiative.admission@1', acl(controllers)))
            for slot, _, key, value in values:
                if key == 'rintawa.execution.admission@1':
                    value['entries'].append(rule('initiative', ['begin']))
        values.append(('events', ROOT, 'rintawa.events.admission@1', acl(readers)))
    if 'translator' in slots:
        values.append(('translator', ROOT, 'rintawa.translation.admission@1', acl([
            rule(slot, ['begin-translate'], 'ui') for slot in ('narrator', 'world-atlas') if slot in slots])))
        provider = next(value for _, _, key, value in values if key == 'rintawa.ai-provider.admission@2')
        provider['entries'].append({'target': subject('ai-provider'), **rule('translator', ['generate'])})
        provider['entries'].append({'target': subject('ai-provider'), **rule('translator', ['model-options'], 'settings')})
    if 'world-atlas' in slots:
        values.append(('world-atlas', ROOT, 'rintawa.world-atlas.admission@1', acl([
            rule('execution', ['collect', 'revalidate']),
            rule('narrator', ['begin-ensure-discovered', 'begin-ensure-native-lore', 'get-lore', 'validate-native-lore']),
            rule('world-atlas', ['allocate', 'list-lore', 'get-lore', 'select-lore',
                 'begin-store-asset', 'discard-resource',
                 'begin-create-lore', 'begin-update-lore', 'begin-remove-lore', 'begin-create-location', 'begin-update-location'], 'ui')])))
    if 'memory' in slots:
        memory_ui = ['get-enrollment-policy', 'begin-set-enrollment-policy', 'get-cognition', 'list-cognition', 'begin-configure-cognition', 'get-extraction', 'begin-configure-extraction', 'begin-update-recollection',
                     'begin-set-automatic-policy', 'automatic-status', 'begin-set-automatic',
                     'begin-configure-cycles', 'get-affect', 'get-appraisal',
                     'begin-set-affect', 'begin-appraise', 'begin-advance-affect',
                     'begin-set-narration', 'describe', 'allocate', 'list-subscriptions',
                     'get-subscription', 'list-records', 'get-record', 'begin-create-subscription',
                     'begin-set-enabled', 'begin-process', 'begin-create-authored', 'begin-update-record']
        values.append(('memory', ROOT, 'rintawa.memory.enrollment-policy@2', {'revision':'1','enabled':True}))
        values.append(('memory', ROOT, 'rintawa.memory.admission@1', acl([
            rule('execution', ['collect', 'revalidate']), rule('narrator', ['begin-ensure-enrichment']), rule('memory', memory_ui, 'ui')])))
    if 'world-discovery' in slots:
        values.extend([
            ('world-discovery', ROOT, 'rintawa.discovery.policy@1', {'revision':'1','enabled':True}),
            ('world-discovery', ROOT, 'rintawa.discovery.admission@1', acl([rule('execution', ['introduce', 'perspective']), rule('world-discovery',['begin-set-enabled','begin-keep','begin-retire'],'ui')]))
        ])
        grants = {
            'character': rule('world-discovery',['begin-ensure-discovered']),
            'scenes': rule('world-discovery',['begin-add-member','begin-remove-member']),
            'world-atlas': rule('world-discovery',['begin-ensure-discovered']),
            'ai-provider': {'target':subject('ai-provider'),**rule('world-discovery',['generate-background'])},
        }
        for slot, item, key, value in values:
            if slot in grants and '.admission@' in key:
                value['entries'].append(grants[slot])
    return values


def make_seed(core, packages, adapter=None, *, character_expressions=False, custom_expressions=()):
    binary = shutil.which(str(core)) if core else None
    if binary is None:
        raise ValueError('provide --core (or RINTAWA_BINARY) to generate the seed with the actual Core format')
    values = execution_properties(set(packages), adapter, character_expressions=character_expressions,
                                  custom_expressions=custom_expressions)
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
