from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
out=Path(__file__).resolve().parent.parent/'build/ui'
(out/'manifest.toml').write_text('id = "example.execution-counter-ui"\nname = "Execution counter UI"\nversion = "0.1.0"\nsdk = "^0.0"\n[[components]]\nid = "ui"\nkind = "ui"\ntarget = "rintawa.runtime.web-bundle@2"\nentry = "web-bundle.toml"\n[components.permissions]\nruntime = ["background-task"]\n')
(out/'rtw.toml').write_text('format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n')
(out/'web-bundle.toml').write_text('entry = "web/index.html"\ntitle = "Execution counter"\n')
with ZipFile(out.parent/'artifacts/counter-ui.rtw','w',compression=ZIP_DEFLATED) as z:
 for p in sorted(out.rglob('*')):
  if not p.is_file():continue
  i=ZipInfo(p.relative_to(out).as_posix(),(1980,1,1,0,0,0));i.compress_type=ZIP_DEFLATED;i.external_attr=0o100644<<16;z.writestr(i,p.read_bytes())
print(out.parent/'artifacts/counter-ui.rtw')
