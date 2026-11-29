"""Offline test fixture; schema/UUID rules are checked independently of the guest."""
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
from io import BytesIO
from contextlib import closing
import hashlib,json,sqlite3,tempfile,uuid,argparse
SCENE='d40cb2dc-05b9-4b52-8afc-04724ad26351'
def fixture(source,output,count):
 with ZipFile(source) as z:files={n:z.read(n) for n in z.namelist()}
 with ZipFile(BytesIO(files['extensions/scenes.rtw'])) as z:definitions=json.loads(z.read('world-portability.json'))['properties']
 keys=[p for p in definitions if p['key'] in ('rintawa.scenes.context@1','rintawa.scenes.member@1')]
 assert len(keys)==2,[p['key'] for p in definitions]
 doc=json.loads(files['template.json'])
 with tempfile.TemporaryDirectory(prefix='large-scene-') as tmp:
  p=Path(tmp)/'seed.sqlite';p.write_bytes(files[doc['seed']])
  with closing(sqlite3.connect(p)) as db:
   db.execute('PRAGMA foreign_keys=ON')
   for prop in keys:
    name,version=prop['key'].rsplit('@',1)
    db.execute('INSERT INTO property_registry(name,version,schema) VALUES(?,?,?)',(name,int(version),json.dumps(prop['schema'],sort_keys=True,separators=(',',':'))))
   scene=uuid.UUID(SCENE);db.execute('INSERT INTO items(id,type,subject,object) VALUES(?,1,NULL,NULL)',(scene.bytes,))
   db.execute('INSERT INTO properties(item,name,version,data) VALUES(?,?,1,?)',(scene.bytes,'rintawa.scenes.context',json.dumps({'revision':'1','title':'Heterogeneous context','description':'Hundreds of unrelated objects; no extra cast members.'})))
   for i in range(count):
    item=uuid.UUID(int=0x10000000000000000000000000000000+i)
    db.execute('INSERT INTO items(id,type,subject,object) VALUES(?,1,NULL,NULL)',(item.bytes,))
    digest=bytearray(hashlib.sha256(b'rintawa.scenes.member@1\n'+scene.bytes+item.bytes).digest()[:16]);digest[6]=(digest[6]&15)|128;digest[8]=(digest[8]&63)|128
    db.execute('INSERT INTO items(id,type,subject,object) VALUES(?,2,?,?)',(bytes(digest),scene.bytes,item.bytes))
    db.execute('INSERT INTO properties(item,name,version,data) VALUES(?,?,1,?)',(bytes(digest),'rintawa.scenes.member','{}'))
   db.commit();assert db.execute('PRAGMA integrity_check').fetchone()==('ok',);assert not list(db.execute('PRAGMA foreign_key_check'))
   files[doc['seed']]=db.serialize()
 with ZipFile(output,'x',compression=ZIP_DEFLATED) as z:
  for name,data in sorted(files.items()):
   e=ZipInfo(name,(1980,1,1,0,0,0));e.compress_type=ZIP_DEFLATED;e.external_attr=0o100644<<16;z.writestr(e,data)
if __name__=='__main__':
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('source',type=Path);p.add_argument('output',type=Path);p.add_argument('--count',type=int,default=700);a=p.parse_args();assert 0<a.count<=10000;fixture(a.source,a.output,a.count)
