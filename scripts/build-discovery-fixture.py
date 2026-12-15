#!/usr/bin/env python3
"""Add an independently-built named-entity contributor to an isolated test template."""
import argparse, hashlib, json, sqlite3, uuid, zipfile, shutil, tempfile
from pathlib import Path
from roleplay_seed import ROOT, acl, rule
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--artifacts',type=Path,required=True)
p.add_argument('--component',type=Path,required=True)
p.add_argument('--output',type=Path,required=True)
a=p.parse_args();a.output.mkdir(parents=True,exist_ok=True)
def encode(value):return (json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode()
def digest(data):return 'sha256:'+hashlib.sha256(data).hexdigest()
def write(path,files):
    if path.exists():raise FileExistsError(path)
    with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for name,data in sorted(files.items()):
            entry=zipfile.ZipInfo(name,(1980,1,1,0,0,0));entry.compress_type=zipfile.ZIP_DEFLATED;entry.external_attr=0o100644<<16;z.writestr(entry,data)
with zipfile.ZipFile(a.artifacts/'world-discovery.rtw') as archive:
    schema=next(row['schema'] for row in json.loads(archive.read('world-portability.json'))['properties'] if row['key']=='rintawa.discovery.admission@1')
package_id='example.discovery-relic';slot='relic-fixture'
manifest=f'''id = "{package_id}"
name = "Relic contributor fixture"
version = "0.1.0"
sdk = "^0.0"
[[components]]
id = "backend"
kind = "runtime"
target = "rintawa.runtime.wasm-component@1"
entry = "backend.wasm"
[components.permissions]
runtime = ["background-task"]
'''
portable={'format':1,'properties':[
    {'key':'example.relic.admission@1','componentId':'backend','schema':schema,'assetRefs':'native','portable':True,'instanceRefs':['/entries/*/subject/instanceId']},
    {'key':'example.relic.record@1','componentId':'backend','schema':{'type':'object'},'assetRefs':'native','portable':True}
]}
fixture=a.output/'relic-fixture.rtw'
write(fixture,{'rtw.toml':b'format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n','manifest.toml':manifest.encode(),'backend.wasm':a.component.read_bytes(),'world-portability.json':encode(portable),'LICENSE':Path('LICENSE').read_bytes()})
data=fixture.read_bytes()
with zipfile.ZipFile(a.artifacts/'TextRoleplay.rtw') as archive:files={name:archive.read(name) for name in archive.namelist()}
t=json.loads(files['template.json']);sha=digest(data)
t['artifacts'].append({'digest':sha,'path':'extensions/relic-fixture.rtw'})
t['components'].append({'slot':slot,'artifact':sha,'enabled':True,'packageId':package_id,'version':'0.1.0'})
t['composition']['requestedGrants'].append({'slot':slot,'componentId':'backend','permission':'background-task'})
with tempfile.TemporaryDirectory(prefix='rtw-discovery-fixture-') as temporary:
    seed=Path(temporary)/'seed.sqlite'
    seed.write_bytes(files['seed.sqlite'])
    db=sqlite3.connect(seed)
    db.execute('PRAGMA journal_mode=DELETE')
    db.execute('INSERT INTO property_registry(name,version,schema) VALUES(?,?,?)',('example.relic.admission',1,encode(schema).decode().strip()))
    db.execute('INSERT INTO properties(item,name,version,data) VALUES(?,?,?,?)',(uuid.UUID(ROOT).bytes,'example.relic.admission',1,encode(acl([rule('world-discovery',['begin-ensure-discovered']),rule('narrator',['begin-ensure-discovered'])])).decode().strip()))
    db.commit();assert db.execute('PRAGMA integrity_check').fetchone()==('ok',)
    files['seed.sqlite']=db.serialize();db.close()
files['extensions/relic-fixture.rtw']=data;files['template.json']=encode(t)
write(a.output/'TextRoleplay.rtw',files)
for package in a.artifacts.glob('*.rtw'):
    if package.name!='TextRoleplay.rtw':shutil.copy2(package,a.output/package.name)
print(sha, digest((a.output/'TextRoleplay.rtw').read_bytes()))
