from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
import json
root=Path(__file__).resolve().parents[2];out=Path(__file__).parent/'build/rtw'
(out/'manifest.toml').write_text('id = "example.execution-weather"\nname = "Execution weather example"\nversion = "0.1.0"\nsdk = "^0.0"\n[[components]]\nid = "backend"\nkind = "runtime"\ntarget = "rintawa.runtime.wasm-component@1"\nentry = "backend.wasm"\n[components.permissions]\nruntime = ["background-task"]\n')
(out/'rtw.toml').write_text('format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
acl=next(p['schema'] for p in json.loads((root/'packages/execution/build/rtw/world-portability.json').read_text())['properties'] if p['key']=='rintawa.execution.admission@1')
schema={'type':'object','properties':{'revision':{'type':'string','pattern':'^[1-9][0-9]{0,19}$'},'text':{'type':'string','maxLength':1024}},'required':['revision','text'],'additionalProperties':False}
(out/'world-portability.json').write_text(json.dumps({'format':1,'properties':[{'key':key,'componentId':'backend','schema':s,'portable':True,'assetRefs':'native',**extra} for key,s,extra in [('example.weather.state@1',schema,{}),('example.weather.admission@1',acl,{'instanceRefs':['/entries/*/subject/instanceId']})]]}))
with ZipFile(out.parent/'weather.rtw','w',compression=ZIP_DEFLATED) as z:
 for p in sorted(out.iterdir()):
  i=ZipInfo(p.name,(1980,1,1,0,0,0));i.compress_type=ZIP_DEFLATED;i.external_attr=0o100644<<16;z.writestr(i,p.read_bytes())
print(out.parent/'weather.rtw')
