// Exercise real pointer capture across the Home iframe and the shell's World routes.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {appendFile, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installDesktop, openBrowser} from './launcher-fixture.mjs';
import {eventually} from './browser-driver.mjs';

const root = await mkdtemp(join(tmpdir(), 'rtwkit-orbit-'));
const {core, home, cli, runtime, install} = await installDesktop(root);
install('settings-ui', {settings:['background-task'], appearance:['background-task']});
cli('world-create');
cli('world-create');
await appendFile(join(home, 'profiles/baseline.toml'), `
[[preferences]]
scope-id = "host"
instance-id = "${runtime}"
component-id = "runtime"
key = "rintawa.web.port.v1"
value = "0"
`);
const host = spawn(core, ['--home', home, 'run'], {env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
let chrome, output = '';
for (const stream of [host.stdout,host.stderr]) stream.on('data', chunk => output += chunk);
try {
  const url = await eventually(() => {
    if (host.exitCode !== null) throw Error('Host exited before launch');
    return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output)?.[1];
  }, 'Host launch', 30000);
  const browser = await openBrowser(root);
  chrome = browser.chrome;
  const {cdp} = browser;
  await cdp.call('Emulation.setDeviceMetricsOverride', {width:1280,height:800,mobile:false,deviceScaleFactor:1});
  cdp.rootFrame = (await cdp.call('Page.navigate', {url})).frameId;
  await cdp.waitShell();
  const panel = selector => eventually(async () => (await cdp.panelContexts(selector))[0], selector);
  const homeFrame = await panel('#space .node');
  const read = expression => cdp.evaluate(expression, homeFrame);
  await eventually(() => read('!!document.querySelector(".orbit-guide")'), 'first use');
  assert(await read(`['#space','canvas'].every(selector=>{
    const el=document.querySelector(selector),r=el.getBoundingClientRect();
    return r.width===innerWidth && r.height===innerHeight && getComputedStyle(el).clipPath==='none';
  })`));
  await cdp.click('List',homeFrame);
  await cdp.click('Skip',homeFrame);
  await cdp.click('How to use the planet',homeFrame);
  await eventually(() => read('!!document.querySelector(".shelf") && !!document.querySelector(".orbit-guide")'), 'list guide');
  await cdp.click('Graph',homeFrame);
  await eventually(() => read('document.querySelector(".node")?.offsetWidth>0'), 'graph ready');
  const id = await read('document.querySelector(".node").dataset.id');
  const point = selector => read(`(()=>{
    const r=document.querySelector('${selector}').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  async function drop(target) {
    const origin = await cdp.evaluate(`(()=>{
      const r=[...document.querySelectorAll('iframe')].find(f=>f.offsetWidth).getBoundingClientRect();
      return {x:r.x,y:r.y};
    })()`);
    const mouse = (type,p) => cdp.call('Input.dispatchMouseEvent', {
      type, x:origin.x+p.x, y:origin.y+p.y, button:'left', buttons:type==='mouseReleased'?0:1, clickCount:1,
    });
    await mouse('mousePressed',await point('.node'));
    await mouse('mouseMoved',await point('.planet'));
    await eventually(() => read('!!document.querySelector(".carry")'), 'dragging World');
    const end = await point('.drop.'+target);
    await mouse('mouseMoved',end);
    await mouse('mouseReleased',end);
  }
  for (const next of ['stop','start']) {
    await drop('power');
    await eventually(() => read(`document.querySelector('.node[data-id="${id}"]').dataset.power==='${next}'`), next);
    assert.equal(await read('document.querySelectorAll(".node[data-power=start]").length'),next==='stop'?1:2);
  }
  await drop('remove');
  await cdp.waitText('Delete World');
  await cdp.click('Cancel');
  await eventually(() => cdp.evaluate("!document.querySelector('dialog:modal')"), 'delete review dismissed');
  // Let the compositor return hit testing to the embedded Home frame.
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  await drop('configure');
  const manage = await panel('.managed-world');
  assert.equal(await cdp.evaluate('document.querySelector(".managed-world").dataset.id',manage),id);
  assert.deepEqual(cdp.errors,[]);
  console.log('Orbit guide, viewport, World power, delete review and scoped settings passed.');
} finally {
  chrome?.kill();
  host.kill('SIGINT');
}
