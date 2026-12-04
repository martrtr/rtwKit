#!/usr/bin/env python3
"""Add this example to an UNPUBLISHED stock template, never a running World.

Uses the existing exported four-table seed and each artifact's declared schemas.
No DDL, live writer, runner changes or narrative-policy changes are involved.
"""
from contextlib import closing
from io import BytesIO
import argparse,hashlib,json,sqlite3,tempfile,uuid
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
ROOT='d855f299-69ac-44a6-85b3-60145af62bdd'
WEATHER='c8381011-c26b-47ae-b960-c7df2575857c'
PROFILE='12c0a39c-7cba-4b90-bcbf-ceb446ac0788'
def extend(source, weather, output):
 if output.exists(): raise FileExistsError(output)
 with ZipFile(source) as z: files={name:z.read(name) for name in z.namelist()}
 data=weather.read_bytes();digest='sha256:'+hashlib.sha256(data).hexdigest()
 with ZipFile(BytesIO(data)) as z: definitions=json.loads(z.read('world-portability.json'))['properties']
 doc=json.loads(files['template.json'])
 doc['components'].append({'slot':'weather','artifact':digest,'packageId':'example.execution-weather','version':'0.1.0','enabled':True})
 doc['artifacts'].append({'digest':digest,'path':'extensions/weather.rtw'})
 doc['composition']['requestedGrants'].append({'slot':'weather','componentId':'backend','permission':'background-task'})
 files['extensions/weather.rtw']=data
 with tempfile.TemporaryDirectory(prefix='weather-template-') as temporary:
  seed=Path(temporary)/'seed.sqlite';seed.write_bytes(files[doc['seed']])
  with closing(sqlite3.connect(seed)) as db:
   db.execute('PRAGMA foreign_keys=ON')
   db.execute('INSERT INTO items(id,type,subject,object) VALUES(?,1,NULL,NULL)',(uuid.UUID(WEATHER).bytes,))
   def read(item,name,version=1): return json.loads(db.execute('SELECT data FROM properties WHERE item=? AND name=? AND version=?',(uuid.UUID(item).bytes,name,version)).fetchone()[0])
   def update(item,name,value,version=1):db.execute('UPDATE properties SET data=? WHERE item=? AND name=? AND version=?',(json.dumps(value,sort_keys=True,separators=(',',':')),uuid.UUID(item).bytes,name,version))
   for declaration in definitions:
    name=declaration['key'].removesuffix('@1')
    db.execute('INSERT INTO property_registry(name,version,schema) VALUES(?,1,?)',(name,json.dumps(declaration['schema'],sort_keys=True,separators=(',',':'))))
   db.execute('INSERT INTO properties(item,name,version,data) VALUES(?,?,1,?)',(uuid.UUID(WEATHER).bytes,'example.weather.state',json.dumps({'revision':'1','text':'WEATHER_SENTINEL: Cold rain outside.'})))
   db.execute('INSERT INTO properties(item,name,version,data) VALUES(?,?,1,?)',(uuid.UUID(ROOT).bytes,'example.weather.admission',json.dumps({'revision':'1','entries':[{'subject':{'instanceId':'execution','componentId':'backend'},'operations':['collect','revalidate']}]})))
   profile=read(PROFILE,'rintawa.execution.profile',2)
   profile['bindings'].append({'key':'weather','target':{'instanceId':'weather','componentId':'backend','point':'rintawa/execution-call/v1','contract':{'id':'example.weather','version':1}},'operations':['collect','revalidate'],'effect':'read','inputSchema':'rintawa.context.request@1','outputSchema':'rintawa.context.result@1'})
   update(PROFILE,'rintawa.execution.profile',profile,2)
   config=read(ROOT,'rintawa.chat.execution')
   config['config']['context'].append({'binding':'weather','phase':'output','required':True,'projection':{'capture':False,'subjects':False,'contextRefs':False,'relatedRefs':False,'history':False},'budgetBytes':4096})
   update(ROOT,'rintawa.chat.execution',config)
   db.commit()
   if db.execute('PRAGMA integrity_check').fetchone()!=('ok',) or list(db.execute('PRAGMA foreign_key_check')):raise ValueError('invalid seed')
   files[doc['seed']]=db.serialize()
 files['template.json']=json.dumps(doc,sort_keys=True,separators=(',',':')).encode()
 with ZipFile(output,'x',compression=ZIP_DEFLATED) as z:
  for name,data in sorted(files.items()):
   entry=ZipInfo(name,(1980,1,1,0,0,0));entry.compress_type=ZIP_DEFLATED;entry.external_attr=0o100644<<16;z.writestr(entry,data)
if __name__=='__main__':
 parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('source',type=Path);parser.add_argument('weather',type=Path);parser.add_argument('output',type=Path);args=parser.parse_args();extend(args.source,args.weather,args.output)
