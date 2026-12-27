// Private, non-stock UI fixture for transport/theme/packaging browser tests.
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { browserSdk } from '../web/bridge/build.mjs';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
const output=resolve(process.argv[2]??'target/test-fixtures/panel-probe.rtw');
const sdk=await browserSdk();
const files={
 'rtw.toml':'format = 1\ncontent = "rintawa.extension@1"\nentry = "manifest.toml"\n',
 'manifest.toml':'id = "rintawa.test.panel-probe"\nname = "Panel Probe"\nversion = "0.1.0"\nsdk = "^0.0"\n[[components]]\nid = "probe"\nkind = "ui"\ntarget = "rintawa.runtime.web-bundle@2"\nentry = "web-bundle.toml"\n[components.permissions]\nruntime = ["background-task"]\n',
 'web-bundle.toml': 'entry = "web/index.html"\ntitle = "Panel Probe"\n',
 'web-bundle.toml.offers.toml': '[[offers]]\npoint = "rintawa/ui/context-views/v1"\npayload = \'{"context":"rintawa.chat.composer@1","id":"probe","label":"Panel Probe","order":10}\'\n',
 'web/index.html':'<!doctype html><html><head><style>body{background:var(--rtw-background,#000);color:var(--rtw-text,#fff)}</style></head><body><h1>Panel Probe</h1><p id="status">Connecting…</p><canvas width="320" height="260"></canvas><button id="ask">Ask contributions</button><pre id="result"></pre><script type="module" src="./main.js"></script></body></html>',
 'web/bridge.js':sdk,
 'web/main.js':`import {connectPanel,BridgeError} from './bridge.js';
const point='fixture/panel-probe/v1',enc=new TextEncoder(),dec=new TextDecoder(),status=document.querySelector('#status');
${process.env.RTWKIT_TEST_SLOW_PANEL==='1'?'await new Promise(resolve=>setTimeout(resolve,400));':''}
const client=await connectPanel((_theme,palette)=>{const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');ctx.fillStyle=palette.background;ctx.fillRect(0,0,canvas.width,canvas.height);});
${process.env.RTWKIT_TEST_VIEW_PRESENTATION==='1'?'window.fixturePresentation=client;':''}
try {const service=await client.serve(point,()=>enc.encode(JSON.stringify({actions:[{id:'fixture.echo',label:'Echo'}]})));status.textContent='Contribution ready';void service.done.catch(()=>{});}
catch(e){status.textContent=e instanceof BridgeError&&e.code==='duplicate'?'Another panel provides this contribution.':String(e);}
document.querySelector('#ask').onclick=async()=>{document.querySelector('#result').textContent=(await client.query(point,enc.encode('{}'))).map(x=>dec.decode(x)).join('\\n');};`
};
const temp=await mkdtemp(join(tmpdir(),'rtwk-probe-'));
const manifest=join(temp,'files.json');
await writeFile(manifest,JSON.stringify(files));
const py=spawnSync('python3',['-c',`import json,sys,pathlib,zipfile
p=pathlib.Path(sys.argv[1]);p.parent.mkdir(parents=True,exist_ok=True)
with zipfile.ZipFile(p,'w',compression=zipfile.ZIP_DEFLATED) as z:
 for k,v in json.loads(pathlib.Path(sys.argv[2]).read_text()).items():z.writestr(k,v)
 if '--large-bundle' in sys.argv:
  z.writestr('web/static/large.bin',bytes([16])*(17*1024*1024))
`,output,manifest,...process.argv.slice(3)],{encoding:'utf8'});
await rm(temp,{recursive:true,force:true});
if(py.status!==0)throw Error(py.stderr);
console.log(output);
