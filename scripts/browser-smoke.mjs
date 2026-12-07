// Real Host + Chromium acceptance. Only isolated temporary homes are modified.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { CDP, eventually, pause, redact } from './browser-driver.mjs';

const core = process.env.RINTAWA_BINARY;
const artifacts = process.env.RTWKIT_SMOKE_ARTIFACTS;
if (!core || !artifacts) throw new Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS (directory with three built RTWs)');
const root = await mkdtemp(join(tmpdir(), 'rtwkit-browser-'));
const home = join(root, 'home'); const checks = [];
const probePath=join(root,'panel-probe.rtw');const probeBuild=spawnSync('node',['scripts/build-panel-probe.mjs',probePath],{encoding:'utf8'});assert.equal(probeBuild.status,0,probeBuild.stderr);
function cli(...args) {
  const result = spawnSync(core, ['--home', home, ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`CLI ${args[0]} failed: ${result.stderr}`);
  return result.stdout;
}
function install(slug, component, permissions) {
  const result = cli('install', slug==='panel-probe'?probePath:join(artifacts, `${slug}.rtw`));
  const instance = /^instance = (.+)$/m.exec(result)?.[1]; assert.ok(instance, 'Installed instance ID');
  for (const permission of permissions) cli('grant-runtime', instance, component, permission);
  return instance;
}
install('web-runtime', 'runtime', ['background-task', 'loopback-listen']);
const shellInstance=install('web-ui', 'shell', ['background-task', 'world-session-read', 'world-session-write']);
for (const permission of ['background-task','world-session-read','asset-read']) cli('grant-runtime',shellInstance,'home',permission);
const settingsInstance=install('settings-ui','settings',['background-task']);
cli('grant-runtime',settingsInstance,'appearance','background-task');
cli('world-default','rintawa.rtwkit.settings-ui');
install('panel-probe', 'probe', ['background-task']);
cli('world-default', 'rintawa.test.panel-probe');
let host, chrome, cdp; let hostOutput = ''; let chromeOutput = ''; let launch;
async function startHost() {
  let phase = '';
  host = spawn(core, ['--home', home, 'run'], { env: { ...process.env, RUST_LOG: 'info' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const consume = data => { const value = data.toString(); phase += value; hostOutput += value; };
  host.stdout.on('data', consume); host.stderr.on('data', consume);
  return eventually(() => {
    if (host.exitCode !== null) throw new Error('Host exited before launch');
    return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(phase)?.[1];
  }, 'Host browser ready', 20000);
}
async function stopHost() {
  if (!host || host.exitCode !== null) return;
  host.kill('SIGINT');
  await Promise.race([new Promise(resolve => host.once('exit', resolve)), pause(8000)]);
  if (host.exitCode === null) { host.kill('SIGKILL'); await new Promise(resolve => host.once('exit', resolve)); }
}
try {
  launch = await startHost();
  chrome = spawn(process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${join(root, 'chromium')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  chrome.stderr.on('data', data => { chromeOutput += data.toString(); });
  const port = await eventually(async () => { try { return (await readFile(join(root, 'chromium/DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { return null; } }, 'Chromium debugger');
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  cdp = await CDP.connect(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await cdp.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }); await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await cdp.call('Network.enable'); await cdp.call('Runtime.enable'); await cdp.call('Page.enable'); await cdp.call('Log.enable');
  const navigation = await cdp.call('Page.navigate', { url: launch }); cdp.rootFrame = navigation.frameId;
  await cdp.waitShell(); const homePanel=await eventually(async()=> (await cdp.panelContexts('.home-content'))[0],'Home renderer'); await cdp.waitText('Welcome to Rintawa',homePanel);
  assert.equal(await cdp.evaluate('getComputedStyle(document.body).backgroundColor'), 'rgb(0, 0, 0)', 'AMOLED background');
  assert.equal(await cdp.evaluate(`(()=>{const i=document.querySelector('button[aria-label="Home"] img');return !!i&&i.complete&&i.naturalWidth>0&&new URL(i.src).origin===location.origin})()`), true, 'local logo decoded');
  assert.equal(await cdp.evaluate('location.hash'), '', 'Bootstrap fragment removed');
  assert.equal(await cdp.evaluate('typeof sessionStorage.getItem("rintawa.session") === "string"'), true);
  checks.push('actual React shell and Root authentication');
  await cdp.createEmptyWorld('Acceptance World A');
  assert.equal(await cdp.click('Start World'), true); await cdp.waitText('Stop World');
  assert.equal(await cdp.openPanel('Panel Probe'), true);
  const first = await eventually(async () => (await cdp.panelContexts())[0], 'first Panel Probe iframe');
  await cdp.waitText('Contribution ready', first);
  assert.equal(await cdp.evaluate('document.querySelector("iframe").getAttribute("sandbox")'), 'allow-scripts');
  assert.equal(await cdp.evaluate('(() => { try { void parent.document.body; return false; } catch { return true; } })()', first), true, 'Opaque iframe cannot read parent DOM');
  assert.equal(await cdp.evaluate('(() => { try { void sessionStorage.length; return false; } catch { return true; } })()', first), true, 'Opaque iframe has no Root storage access');
  checks.push('real opaque iframe module load and MessagePort handshake');
  assert.equal(await cdp.splitPanel('Panel Probe'),true);
  const second = await eventually(async () => { const contexts = await cdp.panelContexts(); return contexts.length === 2 && contexts.find(id => id !== first); }, 'second Panel Probe iframe');
  await cdp.waitText('Another panel provides this contribution.', second);
  await cdp.click('Ask contributions', second); await cdp.waitText('fixture.echo', second);
  checks.push('two panels share activation and exchange D8 query/reply');
  const sash = await cdp.evaluate(`(() => { const element = [...document.querySelectorAll('.dv-sash')].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }); if (!element) return null; const r = element.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 }; })()`);
  assert.ok(sash, 'Split has a real draggable sash');
  const widthBefore = await cdp.evaluate('document.querySelector("iframe").getBoundingClientRect().width');
  await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...sash, button: 'left', clickCount: 1 });
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sash.x + 80, y: sash.y, buttons: 1 });
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sash.x + 80, y: sash.y, button: 'left', clickCount: 1 });
  await eventually(async () => Math.abs(await cdp.evaluate('document.querySelector("iframe").getBoundingClientRect().width') - widthBefore) > 30, 'real split resize');
  checks.push('Dockview split resizes through real browser pointer input');
  const before = await cdp.evaluate('Array.from(document.querySelector("canvas").getContext("2d").getImageData(0,0,1,1).data)', first);
  await cdp.openSettingsSection('Appearance','general');const appearance=await eventually(async()=> (await cdp.panelContexts('#settings-theme'))[0],'Appearance renderer');await eventually(()=>cdp.evaluate('!document.querySelector("#settings-theme").disabled',appearance),'Appearance connected');await cdp.evaluate('(()=>{const e=document.querySelector("#settings-theme");Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(e,"light");e.dispatchEvent(new Event("change",{bubbles:true}));})()',appearance);await eventually(()=>cdp.evaluate('getComputedStyle(document.body).backgroundColor==="rgb(255, 255, 255)"'),'root light theme');await cdp.click('Close dialog');
  await eventually(async () => JSON.stringify(await cdp.evaluate('Array.from(document.querySelector("canvas").getContext("2d").getImageData(0,0,1,1).data)', first)) !== JSON.stringify(before), 'Canvas theme update');
  checks.push('theme reaches Canvas through bound MessagePort');
  if(process.env.RTWKIT_TEST_SLOW_PANEL==='1'){
    // Capture insertion before the intentionally delayed SDK handshake.
    await cdp.evaluate(`(()=>{window.__themeMounts=[];const seen=new WeakSet();const observe=f=>{if(seen.has(f))return;seen.add(f);window.__themeMounts.push({initial:f.style.visibility,scheme:f.style.colorScheme});};new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes){if(node instanceof HTMLIFrameElement)observe(node);if(node instanceof Element)node.querySelectorAll('iframe').forEach(observe);}}).observe(document.body,{childList:true,subtree:true});})()`);
    await cdp.click('Home');await cdp.openWorld('Acceptance World A');
    await eventually(async()=> (await cdp.panelContexts()).length===2,'light restored Probe iframes');
    const lightPanels=await cdp.panelContexts();
    for(const context of lightPanels){
      await eventually(()=>cdp.evaluate('document.documentElement.style.colorScheme==="light"&&getComputedStyle(document.body).backgroundColor==="rgb(255, 255, 255)"',context),'new Probe document is light');
    }
    await eventually(()=>cdp.evaluate('[...document.querySelectorAll(".dock-area iframe")].every(f=>f.style.visibility!=="hidden")'),'themed frames revealed');
    await cdp.openSettingsSection('Appearance','general');
    const nested=await eventually(async()=> (await cdp.panelContexts('#settings-theme'))[0],'new nested Appearance');
    await eventually(()=>cdp.evaluate('document.documentElement.style.colorScheme==="light"&&document.documentElement.style.getPropertyValue("--rtw-radius-dialog")==="12px"',nested),'nested appearance received same presentation');
    await cdp.click('Close dialog');
    const mounts=await cdp.evaluate('window.__themeMounts');
    assert.ok(mounts.length>=5,JSON.stringify(mounts));
    assert.ok(mounts.every(m=>m.initial==='hidden'&&m.scheme==='light'),JSON.stringify(mounts));
    checks.push('light theme is applied before newly mounted documents, including nested Settings and deliberately slow panels, are revealed');
  }
  await eventually(()=>cdp.evaluate('document.querySelector(".dock-area")?.dataset.layoutStatus==="saved"'),'layout saved');
  await cdp.call('Page.reload'); await cdp.waitShell();
  await eventually(async () => (await cdp.panelContexts()).length === 2, 'two restored panels after reload');
  await eventually(async () => { const contexts = await cdp.panelContexts(); return (await Promise.all(contexts.map(id => cdp.body(id)))).some(text => text.includes('Contribution ready')); }, 'restored channel ready');
  checks.push('session reauthentication and saved Dockview layout restoration');
  await cdp.createEmptyWorld('Acceptance World B');
  await eventually(async () => await cdp.evaluate('document.querySelectorAll("iframe").length') === 0, 'old World frames unmounted');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".dock-area .dv-tab").length'),0,'new World has no old tabs');
  assert.equal(await cdp.evaluate('document.body.innerText.includes("Another World")'),false);
  await cdp.click('Start World'); await cdp.waitText('Stop World'); await cdp.openPanel('Panel Probe');
  const worldB = await eventually(async () => (await cdp.panelContexts())[0], 'World B Panel Probe iframe');
  await cdp.waitText('Contribution ready', worldB); await cdp.click('Ask contributions', worldB); await cdp.waitText('fixture.echo', worldB);
  checks.push('World switch releases old frames and binds new World independently');
  await cdp.click('Stop World'); await cdp.waitText('Start World');
  await eventually(async () => await cdp.evaluate('document.querySelectorAll("iframe").length') === 0, 'stopped component frames released');
  await cdp.click('Start World'); await cdp.waitText('Stop World');
  const restarted = await eventually(async () => (await cdp.panelContexts())[0], 'restarted component restores stable panel');
  await cdp.waitText('Contribution ready', restarted);
  checks.push('stop and reactivation recreate channels under stable panel identity');
  await cdp.evaluate('location.reload()', restarted);
  await eventually(async () => await cdp.evaluate('document.querySelectorAll("iframe").length') === 0, 'navigated iframe channel retired');
  await cdp.waitText('View disconnected'); await cdp.click('Reopen view');
  const reopened = await eventually(async () => (await cdp.panelContexts())[0], 'fresh channel after iframe navigation');
  await cdp.waitText('Contribution ready', reopened);
  checks.push('iframe navigation retires its channel and explicit reopen creates a fresh binding');
  // Global postMessage is never an API entry point, including from a real panel.
  const worldsBefore = await cdp.evaluate('document.querySelectorAll(".world-button").length');
  const worldListReadsBefore = cdp.worldCommands.filter(call => call.method === 'world-sessions.list-worlds').length;
  await cdp.evaluate('parent.postMessage({v:1,id:"forged",method:"world-sessions.create",args:{}}, new URL(location.href).origin)', reopened);
  await eventually(() => cdp.worldCommands.filter(call => call.method === 'world-sessions.list-worlds').length > worldListReadsBefore, 'normal Home catalog reread after rejected panel message');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".world-button").length'), worldsBefore);
  checks.push('panel global postMessage cannot invoke Root World operations');
  await stopHost();
  launch = await startHost();
  const restartedNavigation = await cdp.call('Page.navigate', { url: launch }); cdp.rootFrame = restartedNavigation.frameId;
  await cdp.waitText('Start World');
  await eventually(async () => await cdp.evaluate('document.querySelectorAll("iframe").length') === 0, 'inactive World placeholders after Host restart');
  await cdp.click('Start World'); await cdp.waitText('Stop World');
  await eventually(async () => (await cdp.panelContexts()).length === 1, 'B saved panel restored after Host restart');
  await eventually(async () => { const contexts = await cdp.panelContexts(); return (await Promise.all(contexts.map(context => cdp.body(context)))).some(text => text.includes('Contribution ready')); }, 'fresh runtime service after Host restart');
  checks.push('Host restart preserves layout and exact instance keys; explicit World activation restores panels');
  const screenshot = await cdp.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(root, 'workspace.png'), Buffer.from(screenshot.data, 'base64'));
  assert.deepEqual(cdp.errors, [], 'No browser runtime/CSP errors');
  await writeFile(join(root, 'result.json'), JSON.stringify({ status: 'passed', checks, node: process.version }, null, 2));
  console.log(JSON.stringify({ status: 'passed', checks, artifacts: root }));
} catch (error) {
  const state = cdp ? await cdp.body().catch(() => '<unavailable>') : '<no browser>';
  await writeFile(join(root, 'failure.json'), JSON.stringify({ error: redact(String(error)), checks, body: state, panelBodies: cdp ? await Promise.all((await cdp.panelContexts()).map(context => cdp.body(context).catch(() => '<gone>'))) : [], browserErrors: cdp?.errors ?? [], worldCalls: cdp?.worldCalls ?? [] }, null, 2));
  console.error(`Browser smoke failed: ${redact(String(error))}; evidence ${root}`); process.exitCode = 1;
} finally {
  cdp?.socket.close(); cdp?.socket.unref?.();
  if (chrome && chrome.exitCode === null) chrome.kill('SIGTERM');
  await stopHost();
  await writeFile(join(root, 'host.log'), redact(hostOutput));
  await writeFile(join(root, 'chromium.log'), redact(chromeOutput));
}
