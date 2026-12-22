// Real Host + Chromium acceptance. Only isolated temporary homes are modified.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { CDP, eventually, pause, redact } from './browser-driver.mjs';
import { finishCustomSetup } from './native-setup-browser.mjs';

const core = process.env.RINTAWA_BINARY;
const artifacts = process.env.RTWKIT_SMOKE_ARTIFACTS;
const narratorTest = process.env.RTWKIT_TEST_NARRATOR_PIN === '1';
if (!core || !artifacts) throw new Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS (directory with three built RTWs)');
const root = await mkdtemp(join(tmpdir(), 'rtwkit-browser-'));
const home = join(root, 'home'); const checks = [];
const probePath=join(root,'panel-probe.rtw');const probeBuild=spawnSync('node',['scripts/build-panel-probe.mjs',probePath,'--large-bundle'],{encoding:'utf8'});assert.equal(probeBuild.status,0,probeBuild.stderr);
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
const runtime = install('web-runtime', 'runtime', ['background-task', 'loopback-listen']);
await appendFile(join(home, 'profiles/baseline.toml'), `\n[[preferences]]
scope-id = "host"
instance-id = ${JSON.stringify(runtime)}
component-id = "runtime"
key = "rintawa.web.port.v1"
value = "0"
`);
const shellInstance=install('web-ui', 'shell', ['background-task', 'world-session-read', 'world-session-write']);
cli('grant-runtime',shellInstance,'settings','background-task');
if (narratorTest) cli('grant-runtime', shellInstance, 'shell', 'runtime-policy-write');
for (const permission of ['background-task','world-session-read','asset-read']) cli('grant-runtime',shellInstance,'home',permission);
const settingsInstance=install('settings-ui','settings',['background-task']);
cli('grant-runtime',settingsInstance,'appearance','background-task');
cli('world-default','rintawa.rtwkit.settings-ui');
install('panel-probe', 'probe', ['background-task']);
cli('world-default', 'rintawa.test.panel-probe');
if (narratorTest) {
  const translator=install('translator', 'backend', ['background-task', 'published-preference-read', 'published-preference-write']);
  cli('grant-runtime',translator,'settings','background-task');
  cli('package-install', join(artifacts, 'TextRoleplay.rtw'));
}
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
  const homeContext = () => eventually(async () => (await cdp.panelContexts('.home-content'))[0], 'Home renderer');
  await cdp.waitShell(); let homePanel = await homeContext(); await cdp.waitText('Welcome to Rintawa', homePanel);
  assert.equal(await cdp.evaluate('getComputedStyle(document.body).backgroundColor'), 'rgb(0, 0, 0)', 'AMOLED background');
  assert.equal(await cdp.evaluate(`(()=>{const i=document.querySelector('button[aria-label="Home"] img');return !!i&&i.complete&&i.naturalWidth>0&&new URL(i.src).origin===location.origin})()`), true, 'local logo decoded');
  assert.equal(await cdp.evaluate('location.hash'), '', 'Bootstrap fragment removed');
  assert.equal(await cdp.evaluate('typeof sessionStorage.getItem("rintawa.session") === "string"'), true);
  assert.match(await cdp.evaluate('getComputedStyle(document.querySelector(".home-apps [aria-current=page]")).boxShadow'), /\b0px -2px\b/, 'Home uses a bottom indicator');
  checks.push('actual React shell and Root authentication');
  const openSnippets = async () => {
    await cdp.openSettingsSection('Appearance', 'general');
    const view = await eventually(async () => (await cdp.panelContexts('.css-snippets'))[0], 'CSS in Appearance');
    await eventually(() => cdp.evaluate('!document.querySelector(".css-snippets-heading button:last-child").disabled', view), 'snippet library loaded');
    return view;
  };
  const toggleSnippet = async (view, name, enabled) => {
    const label = JSON.stringify('Enable ' + name);
    await eventually(() => cdp.evaluate(`(() => {
      const control = [...document.querySelectorAll('.css-snippet-switch')].find(input => input.getAttribute('aria-label') === ${label});
      if (!control || control.disabled) return false;
      if (control.checked !== ${enabled}) { control.click(); return false; }
      return true;
    })()`, view, true), `toggle ${name} to ${enabled}`);
  };
  const css = `body { --theme-smoke: active; }
    [data-rtw-view="shell"] .world-rail { backdrop-filter: blur(7px); }
    [data-rtw-view="home"] .home-intro::after { content: ''; width: 11px; height: 7px; background: green; animation: theme-pulse 1s infinite; }
    @keyframes theme-pulse { to { opacity: .5; } }
    [data-rtw-view="world-overview"] { outline: 3px solid green; }`;
  let appearanceSnippets = await openSnippets();
  await cdp.evaluate(`(() => {
    const data = new DataTransfer(); data.items.add(new File([${JSON.stringify(css)}], 'Smoke.css', {type:'text/css'}));
    const file = document.querySelector('.css-snippets input[type=file]');
    file.files = data.files; file.dispatchEvent(new Event('change', {bubbles:true}));
  })()`, appearanceSnippets);
  await eventually(() => cdp.evaluate('document.querySelector(".css-snippet-filename input")?.value === "Smoke"', appearanceSnippets), 'CSS imported');
  assert.equal(await cdp.evaluate('!!document.querySelector("style[data-rtw-css-snippet]")'), false, 'imported snippets start disabled');
  await cdp.call('Page.setDownloadBehavior', {behavior:'allow', downloadPath:root});
  await cdp.click('Export CSS', appearanceSnippets);
  await eventually(async () => (await readFile(join(root, 'Smoke.css'), 'utf8').catch(() => null)) === css, 'CSS file round trip');
  await toggleSnippet(appearanceSnippets, 'Smoke', true);
  await cdp.click('New snippet', appearanceSnippets);
  await eventually(() => cdp.evaluate('document.querySelector(".css-snippet-filename input")?.value === ""', appearanceSnippets), 'new blank editor');
  await cdp.setInput('.css-snippet-filename input', 'Blur', appearanceSnippets);
  await cdp.setInput('.css-snippet-editor textarea', '[data-rtw-view="shell"] .world-rail { backdrop-filter: blur(12px); }', appearanceSnippets);
  await cdp.click('Save', appearanceSnippets);
  await toggleSnippet(appearanceSnippets, 'Blur', true);
  const blur = value => cdp.evaluate(`getComputedStyle(document.querySelector(".world-rail")).backdropFilter === "blur(${value}px)"`);
  await eventually(() => blur(12), 'both snippets apply in cascade order');
  await cdp.click('Move earlier', appearanceSnippets);
  await eventually(() => blur(7), 'moving one sheet updates the cascade');
  await toggleSnippet(appearanceSnippets, 'Smoke', false);
  await eventually(() => blur(12), 'disabling one snippet leaves the other applied');
  await toggleSnippet(appearanceSnippets, 'Smoke', true);
  await eventually(() => blur(7), 'reenabling retains the order');
  await writeFile(join(root, 'css-snippets-wide.png'), Buffer.from((await cdp.call('Page.captureScreenshot', { format:'png' })).data, 'base64'));
  await cdp.call('Emulation.setDeviceMetricsOverride', { width:540, height:760, deviceScaleFactor:1, mobile:false });
  await eventually(() => cdp.evaluate(`(() => {
    const list = document.querySelector('.css-snippet-list').getBoundingClientRect();
    const editor = document.querySelector('.css-snippet-editor').getBoundingClientRect();
    const save = document.querySelector('.css-snippet-filename button').getBoundingClientRect();
    return editor.top >= list.bottom && editor.right <= innerWidth && save.bottom <= innerHeight;
  })()`, appearanceSnippets), 'narrow settings stack the editor below the list and keep Save visible');
  await writeFile(join(root, 'css-snippets-narrow.png'), Buffer.from((await cdp.call('Page.captureScreenshot', { format:'png' })).data, 'base64'));
  await cdp.call('Emulation.setDeviceMetricsOverride', { width:1280, height:900, deviceScaleFactor:1, mobile:false });
  await cdp.click('Close dialog');
  await eventually(() => cdp.evaluate('getComputedStyle(document.querySelector(".home-intro"), "::after").animationName === "theme-pulse"', homePanel), 'custom pseudo-element and animation in Home');
  const themePage = await cdp.evaluate('location.href');
  await cdp.call('Page.navigate', {url: 'about:blank'});
  let page = await cdp.call('Page.navigate', {url: `${themePage}#safe-theme`}); cdp.rootFrame = page.frameId;
  await cdp.waitShell(); homePanel = await homeContext();
  assert.equal(await cdp.evaluate('!!document.querySelector("style[data-rtw-css-snippet]")'), false, 'safe mode bypasses snippets');
  assert.equal(await cdp.evaluate('!!document.querySelector("style[data-rtw-css-snippet]")', homePanel), false, 'safe mode also covers Home');
  appearanceSnippets = await openSnippets();
  await cdp.click('Resume CSS', appearanceSnippets);
  await eventually(() => blur(7), 'resume restores the CSS cascade');
  await cdp.click('Close dialog');
  await cdp.call('Page.navigate', {url: 'about:blank'});
  page = await cdp.call('Page.navigate', {url: themePage}); cdp.rootFrame = page.frameId;
  await cdp.waitShell(); homePanel = await homeContext();
  await eventually(() => cdp.evaluate('document.querySelectorAll("style[data-rtw-css-snippet]").length === 2', homePanel), 'both snippets survive reload in Home');
  await cdp.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", {code:"F9",ctrlKey:true,shiftKey:true}))', homePanel);
  await eventually(() => cdp.evaluate('!document.querySelector("style[data-rtw-css-snippet]")'), 'Home shortcut disables all snippets');
  appearanceSnippets = await openSnippets();
  await cdp.click('Blur', appearanceSnippets);
  await cdp.click('Delete snippet', appearanceSnippets);
  await cdp.click('Delete', appearanceSnippets);
  await toggleSnippet(appearanceSnippets, 'Smoke', true);
  await cdp.click('Close dialog');
  checks.push('Appearance CSS import/export, editor, ordered independent toggles, layout, reload, recovery and deletion');
  await cdp.click('New World'); await cdp.waitText('Create a world');
  await eventually(() => cdp.evaluate(`(() => {
    const form = document.querySelector('dialog:modal form');
    return !!(form?.querySelector('#world-template option[value="__file__"]') &&
      form.querySelector('input[type="file"][accept="image/png"]') && form.querySelector('#world-name'));
  })()`), 'World creation template, name and cover controls');
  await cdp.click('Cancel');
  await cdp.createEmptyWorld('Acceptance World A');
  assert.equal(await cdp.evaluate('getComputedStyle(document.querySelector("[data-rtw-view=world-overview]")).outlineWidth'), '3px');
  await eventually(() => cdp.evaluate(`(() => {
    const tabs = [...document.querySelectorAll('.dv-tab [data-world-tab][data-pinned="true"]')];
    return tabs.length === 2 && tabs.every(tab => !tab.textContent.trim());
  })()`), 'both World tabs are native pins and use icon-only labels');
  await cdp.openPanel('World settings'); await cdp.waitText('World details');
  await cdp.openPanel('World home');
  assert.equal(await cdp.click('Start World'), true); await cdp.waitText('Stop World');
  assert.equal(await cdp.openPanel('Panel Probe'), true);
  const first = await eventually(async () => (await cdp.panelContexts())[0], 'first Panel Probe iframe');
  await cdp.waitText('Contribution ready', first);
  const probeURL = await cdp.evaluate('location.href', first);
  const asset = await fetch(new URL('static/large.bin', probeURL));
  assert.equal(asset.status, 200);
  assert.ok(Buffer.from(await asset.arrayBuffer()).equals(Buffer.alloc(17 * 1024 * 1024, 16)));
  assert.equal((await fetch(new URL('manifest.toml', probeURL))).status, 403);
  checks.push('a 17 MiB bundle serves exact assets and keeps other RTW files private');
  assert.equal(await cdp.evaluate('getComputedStyle(document.body).getPropertyValue("--theme-smoke")', first), '', 'custom CSS stays out of extension panels');
  appearanceSnippets = await openSnippets();
  await cdp.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", {code:"F9",ctrlKey:true,shiftKey:true}))', appearanceSnippets);
  await eventually(() => cdp.evaluate('!document.querySelector("style[data-rtw-css-snippet]")'), 'Appearance shortcut clears the active CSS');
  await cdp.click('Close dialog');
  assert.equal(await cdp.evaluate('document.querySelector("iframe").getAttribute("sandbox")'), 'allow-scripts');
  assert.equal(await cdp.evaluate('(() => { try { void parent.document.body; return false; } catch { return true; } })()', first), true, 'Opaque iframe cannot read parent DOM');
  assert.equal(await cdp.evaluate('(() => { try { void sessionStorage.length; return false; } catch { return true; } })()', first), true, 'Opaque iframe has no Root storage access');
  checks.push('real opaque iframe module load and MessagePort handshake');
  assert.equal(await cdp.splitPanel('Panel Probe'),true);
  const second = await eventually(async () => { const contexts = await cdp.panelContexts(); return contexts.length === 2 && contexts.find(id => id !== first); }, 'second Panel Probe iframe');
  await cdp.waitText('Another panel provides this contribution.', second);
  await cdp.click('Ask contributions', second); await cdp.waitText('fixture.echo', second);
  checks.push('two panels share activation and exchange D8 query/reply');
  await cdp.openPanel('World home');
  await eventually(() => cdp.evaluate(`(() => {
    const desk = document.querySelector('.showing-world-home');
    return !!(desk && getComputedStyle(desk, '::before').width === desk.clientWidth + 'px' &&
      [...desk.querySelectorAll('.dv-tab [data-world-tab]')].filter(el => el.getClientRects().length &&
        getComputedStyle(el).visibility === 'visible').length === 2);
  })()`), 'one full-width pinned shelf over the split workspace');
  await cdp.click('Open workspace');
  checks.push('World creation controls and pinned overview/settings preserve Dockview splits');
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
  await eventually(() => cdp.evaluate('document.querySelectorAll(".dock-area .dv-tab").length === 2'), 'new World has only its two pinned tabs');
  assert.equal(await cdp.evaluate('document.body.innerText.includes("Another World")'),false);
  await cdp.click('Start World'); await cdp.waitText('Stop World'); await cdp.openPanel('Panel Probe');
  const worldB = await eventually(async () => (await cdp.panelContexts())[0], 'World B Panel Probe iframe');
  await cdp.waitText('Contribution ready', worldB); await cdp.click('Ask contributions', worldB); await cdp.waitText('fixture.echo', worldB);
  const secondURL = await cdp.evaluate('location.href', worldB);
  assert.notEqual(secondURL, probeURL);
  checks.push('World switch releases old frames and binds new World independently');
  await cdp.click('Stop World'); await cdp.waitText('Start World');
  await eventually(async () => (await fetch(new URL('static/large.bin', secondURL))).status === 403, 'stopped World assets revoked');
  await cdp.openSettingsSection('Appearance','general');
  const stoppedAppearance = await eventually(async () => (await cdp.panelContexts('#settings-tab-icons'))[0], 'Appearance tab styles');
  await eventually(() => cdp.evaluate(`(() => {
    const checkbox = document.querySelector('#settings-tab-icons'); if (checkbox.disabled) return false;
    if (checkbox.checked) checkbox.click();
    return true;
  })()`, stoppedAppearance), 'disable icon-only tabs');
  await eventually(() => cdp.evaluate('document.documentElement.style.getPropertyValue("--rtw-tab-labels") === "title"'), 'tab style saved');
  await cdp.click('Close dialog');
  await eventually(() => cdp.evaluate(`['World home', 'World settings', 'Panel Probe'].every(title =>
    [...document.querySelectorAll('.dv-tab .workspace-tab')].some(tab => tab.title === title && tab.textContent.trim() === title))`),
  'all tab names visible in the stopped world');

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
  if (narratorTest) {
    const createWorld = async name => {
      await cdp.click('New World');
      await cdp.setInput('#world-name', name);
      await eventually(() => cdp.evaluate(`(() => {
        const chooser = document.querySelector('#world-template');
        const option = [...chooser.options].find(option => option.textContent === 'Text Roleplay');
        if (!option) return false;
        if (chooser.value !== option.value) {
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(chooser,option.value);
          chooser.dispatchEvent(new Event('change',{bubbles:true}));
        }
        const consent = document.querySelector('.template-approval input');
        if (consent && !consent.checked) consent.click();
        return !document.querySelector('dialog:modal button[type=submit]').disabled;
      })()`), 'Narrator template and consent ready');
      await cdp.click('Create world');
    };
    await createWorld('Pinned Narrator');
    const narrator = () => eventually(async () => (await cdp.panelContexts('.narrator-app'))[0], 'Narrator tab', 45000);
    let setup = await narrator();
    await cdp.waitText('Create your story', setup);
    await eventually(() => cdp.evaluate(`!![...document.querySelectorAll('.workspace-tab[data-pinned=true]')].find(tab => tab.title === 'Narrator')`), 'extension descriptor pins the Narrator tab');
    await eventually(() => cdp.evaluate('document.querySelector(".setup-tabs [aria-current=step] span")?.dataset.number === "1"', setup), 'restored step navigation');
    const point = await cdp.panelTabPoint('Narrator');
    for (const [button, buttons] of [['middle', 4], ['right', 2]]) {
      await cdp.call('Input.dispatchMouseEvent', { type:'mousePressed', ...point, button, buttons, clickCount:1 });
      await cdp.call('Input.dispatchMouseEvent', { type:'mouseReleased', ...point, button, buttons:0, clickCount:1 });
    }
    assert.equal(await cdp.evaluate('!!document.querySelector(".dv-context-menu-item")'), false);
    await cdp.click('Workspace controls');
    assert.equal(await cdp.evaluate('[...document.querySelectorAll("#workspace-menu:popover-open button")].find(button => button.textContent.trim() === "Close active view")?.disabled'), true);
    await cdp.click('Workspace controls');
    await eventually(() => cdp.evaluate('document.querySelector(".dock-area")?.dataset.layoutStatus === "saved"'), 'pinned entry layout saved');
    await cdp.call('Page.reload'); await cdp.waitShell();
    setup = await narrator();
    await eventually(() => cdp.evaluate('!!document.querySelector("#story-title:not(:disabled)")', setup), 'restored Narrator form ready');
    await cdp.setInput('#story-title', 'Saved Harbor', setup);
    await cdp.click('Narrator', setup);
    await cdp.setInput('#narrator-name', 'Saved Guide', setup);
    const draftSaved = context => eventually(() => cdp.evaluate('document.querySelector(".narrator-app")?.dataset.draftState === "saved"', context), 'autosave committed');
    await draftSaved(setup);
    await cdp.click('Stop World'); await cdp.waitText('Start World');
    await eventually(async () => !(await cdp.panelContexts('.narrator-app')).length, 'stopped Narrator frame closed');
    await cdp.click('Start World'); await cdp.waitText('Stop World');
    setup = await narrator();
    await eventually(() => cdp.evaluate('document.querySelector("#story-title")?.value === "Saved Harbor"', setup), 'autosaved title after World restart');
    await cdp.click('Narrator', setup);
    assert.equal(await cdp.evaluate('document.querySelector("#narrator-name").value', setup), 'Saved Guide');
    await cdp.click('Opening', setup);
    assert.equal(await cdp.evaluate('!!document.querySelector("#start-with") || [...document.querySelectorAll("button")].some(b=>b.textContent === "Save draft")', setup), false);
    await cdp.click('Source', setup);
    await finishCustomSetup(cdp, setup, { title:'Harbor', narrator:'Narrator', player:'Visitor',
      playerDescription:'A traveller from the coast.', playerPortrait:await readFile('packages/narrator/logo.png', 'base64'),
      setting:'A quiet harbor', opening:'Welcome to the harbor.' });
    const chat = () => eventually(async () => (await cdp.panelContexts('.chat'))[0], 'Chat receives completed onboarding', 45000);
    await cdp.waitText('Welcome to the harbor.', await chat());
    await eventually(() => cdp.evaluate(`![...document.querySelectorAll('.workspace-tab')].some(tab => tab.title === 'Narrator')`), 'entry closes after handoff');
    checks.push('Narrator autosaves across a World restart and hides the greeting chooser for a custom story');

    await cdp.openPanel('Characters');
    const characters = await eventually(async () => (await cdp.panelContexts('.characters'))[0], 'Characters panel');
    await eventually(() => cdp.evaluate(`(() => {
      const badges = [...document.querySelectorAll('.character-card-toggle .character-role')];
      return badges.length === 2 && badges.every(badge =>
        badge.parentElement.querySelector('strong').textContent === (badge.textContent === 'Player' ? 'Visitor' : 'Narrator'))
        && badges.some(badge => badge.textContent === 'Narrator')
        && getComputedStyle(badges[0]).color !== getComputedStyle(badges[1]).color;
    })()`, characters), 'distinct player and narrator badges');
    checks.push('Character list identifies the player and Narrator by role');
    const selectRole = role => cdp.evaluate(`document.querySelector('.character-role[data-role=${JSON.stringify(role)}]').closest('button').click()`, characters, true);
    const detailTabs = () => cdp.evaluate(`[...document.querySelectorAll('.character-tabs button')].map(tab => tab.textContent)`, characters);
    await selectRole('player');
    await eventually(async () => (await detailTabs()).includes('Psychology'), 'Psychology available for the player');
    await cdp.click('Psychology', characters);
    const psychology = await eventually(async () => (await cdp.panelContexts('.psychology-dashboard'))[0], 'player overview');
    assert.deepEqual(await cdp.evaluate('[...document.querySelectorAll(".psy-navigation button")].map(tab => tab.textContent)', psychology), ['Overview']);
    assert.equal(await cdp.evaluate('!!document.querySelector(".emotion-map,.graph-scope")', psychology), false);
    const narratorTabs = await cdp.evaluate(`new Promise(resolve => {
      const seen = new Set();
      const read = () => {
        if (document.querySelector('.character-identity h2')?.textContent !== 'Narrator') return;
        for (const tab of document.querySelectorAll('.character-tabs button')) seen.add(tab.textContent);
      };
      const observer = new MutationObserver(read);
      observer.observe(document.body, {subtree:true,childList:true});
      document.querySelector('.character-role[data-role=narrator]').closest('button').click();
      setTimeout(() => { read(); observer.disconnect(); resolve([...seen]); }, 500);
    })`, characters, true);
    assert.deepEqual(narratorTabs, ['Profile']);
    checks.push('Psychology has only Overview for Player and never mounts for Narrator');
    await cdp.click('Add Character', characters);
    const characterName = '.profile-editor label input[maxlength="512"]:not(:disabled)';
    await eventually(() => cdp.evaluate(`!!document.querySelector(${JSON.stringify(characterName)})`, characters), 'NPC editor ready');
    await cdp.setInput(characterName, 'Harbor Keeper', characters);
    await cdp.click('Save Character', characters);
    await eventually(() => cdp.evaluate('document.querySelector(".character-identity h2")?.textContent === "Harbor Keeper"', characters), 'NPC selected');
    await cdp.click('Psychology', characters);
    const npcPsychology = await eventually(async () => (await cdp.panelContexts('.psychology-dashboard .emotion-map'))[0], 'NPC overview');
    assert.deepEqual(await cdp.evaluate('[...document.querySelectorAll(".psy-navigation button")].map(tab => tab.textContent)', npcPsychology),
      ['Overview', 'Personality', 'Mind', 'Memory']);
    checks.push('NPC Psychology keeps all four sections');
    await cdp.click('Stop World'); await cdp.waitText('Start World');
    const copyVisitor = async (target, worlds) => {
      await cdp.openPanel('Narrator');
      await cdp.click('Player', target);
      await cdp.click('Copy from another World', target);
      await eventually(() => cdp.evaluate(`(() => {
        const rows = [...document.querySelectorAll('.persona-list button')];
        return rows.length === 1 && rows[0].querySelector('.persona-name').textContent === 'Visitor'
          && ${JSON.stringify(worlds)}.every(world => rows[0].textContent.includes(world));
      })()`, target), 'one persona for the stopped source Worlds');
      await cdp.evaluate('document.querySelector(".persona-list button").click()', target, true);
      await cdp.waitText('A traveller from the coast.', target);
      await eventually(() => cdp.evaluate(`['.persona-thumbnail img', '.persona-preview .persona-avatar img']
        .every(selector => document.querySelector(selector)?.naturalWidth > 0)`, target), 'thumbnail and full persona portrait loaded');
      await cdp.click('Copy persona', target);
      await eventually(() => cdp.evaluate('document.querySelector("#player-name")?.value === "Visitor" && document.querySelector(".setup-section textarea")?.value === "A traveller from the coast."', target), 'name and profile text copied');
      await eventually(() => cdp.evaluate('document.querySelector(".character-fields[data-player=true] .portrait-preview")?.naturalWidth > 0', target), 'copied portrait displayed in the player form');
    };
    await createWorld('Duplicate Persona World');
    setup = await narrator();
    await copyVisitor(setup, ['Pinned Narrator']);
    await cdp.click('Opening', setup); await cdp.click('Start story', setup);
    await chat();
    await cdp.click('Stop World'); await cdp.waitText('Start World');

    await createWorld('Persona Copy World');
    setup = await narrator();
    const card = { spec:'chara_card_v2', spec_version:'2.0',
      data:{name:'Librarian', first_mes:'Welcome to the library.', alternate_greetings:['The library is closed.'],
        character_book:{entries:Array.from({length:69},(_,i)=>({
          name:'Archive '+(i+1), keys:['archive-'+(i+1)], secondary_keys:['coast-'+(i+1)],
          content:'The lighthouse register, volume '+(i+1)+'.', enabled:true, insertion_order:i,
          ...(i===34?{keys:[],selective:true}:{}),
        }))}} };
    await eventually(() => cdp.evaluate('!!document.querySelector("#story-card-file:not(:disabled)")', setup), 'Tavern importer ready');
    await cdp.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(JSON.stringify(card))}], 'Library.json', {type:'application/json'}));
      const input = document.querySelector('#story-card-file');
      input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles:true }));
    })()`, setup);
    await cdp.waitText('Analyze card', setup);
    await cdp.click('Narrator', setup);
    await eventually(() => cdp.evaluate('document.querySelector("#narrator-name")?.value === "Librarian"', setup), 'card imported');
    await cdp.click('Opening', setup);
    assert.equal(await cdp.evaluate('Array.from(document.querySelector("#start-with").options).map(row=>row.value).join(",")', setup), ',primary,alternate:0');
    await copyVisitor(setup, ['Pinned Narrator', 'Duplicate Persona World']);
    await cdp.setInput('#player-name','Local visitor',setup);
    await draftSaved(setup);
    await cdp.click('Copy from another World',setup);
    await eventually(() => cdp.evaluate('document.querySelector(".persona-name")?.textContent === "Visitor"', setup), 'local edits leave the source snapshots unchanged');
    await eventually(() => cdp.evaluate(`(() => {
      const dialog = document.querySelector('.rtw-dialog[open]');
      return dialog?.querySelector('.persona-detail') && dialog.getAnimations().every(animation => animation.playState !== 'running')
        && [...dialog.querySelectorAll('.persona-avatar img')].filter(image => image.naturalWidth > 0).length === 2;
    })()`, setup), 'finished persona preview ready for capture');
    await writeFile(join(root, 'persona-picker.png'), Buffer.from((await cdp.call('Page.captureScreenshot', { format:'png' })).data, 'base64'));
    checks.push('Without baseline Narrator, stopped Worlds share deduplicated personas with portraits and independent copies');
    await cdp.click('Close dialog',setup);
    await cdp.click('Story',setup);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".book-summary:not(:disabled)")',setup), 'setup lorebook');
    await cdp.evaluate('document.querySelector(".book-summary").click()',setup);
    await cdp.waitText('All entries',setup);
    await cdp.setInput('.book-search input','coast-35',setup);
    await eventually(()=>cdp.evaluate('document.querySelector(".book-open small")?.textContent==="coast-35"',setup),'setup displays secondary keywords without primary keys');
    await cdp.evaluate('document.querySelector(".book-filter input").click()',setup);
    await cdp.click('Keywords',setup);
    await cdp.setInput('.book-bulk textarea','northern archive',setup);
    await cdp.click('Apply · 1',setup);
    await cdp.click('Clear selection',setup);
    await cdp.click('New note',setup);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".book-options input[aria-label=Name]")',setup),'new draft note');
    await cdp.setInput('.book-options input[aria-label=Name]','Temporary draft note',setup);
    await cdp.setInput('.book-layout textarea','Temporary body',setup);
    await cdp.setInput('.book-search input','Temporary draft note',setup);
    await cdp.evaluate('document.querySelector(".book-cycle").click()',setup);
    await eventually(()=>cdp.evaluate('document.querySelector(".book-cycle .book-dot").dataset.mode==="keyword"',setup),'setup uses the same three-mode control');
    await cdp.evaluate('document.querySelector(".book-filter input").click()',setup);
    await cdp.click('Delete',setup);
    await cdp.click('Delete · 1',setup);
    await cdp.waitText('No matching entries.',setup);
    checks.push('Setup shares the Atlas editor, applies keyword batches and removes temporary draft notes');
    await cdp.click('Close dialog',setup);
    await cdp.click('Opening',setup);
    await cdp.click('Start story',setup);
    await cdp.waitText('Welcome to the library.',await chat());
    await cdp.openPanel('World Atlas');
    const atlas=await eventually(async()=>(await cdp.panelContexts('.world-atlas'))[0], 'Atlas panel');
    await cdp.click('Lorebook',atlas);
    await cdp.waitText('69 of 69 enabled',atlas);
    assert.equal(await cdp.evaluate('document.querySelectorAll(".book-list .book-open").length',atlas),20);
    await cdp.setInput('.book-search input','coast-35',atlas);
    await eventually(()=>cdp.evaluate('document.querySelector(".book-list .book-open:enabled strong")?.textContent==="Archive 35"',atlas),'secondary key lookup');
    assert.equal(await cdp.evaluate('document.querySelector(".book-open small").textContent',atlas),'northern archive · coast-35');
    await cdp.evaluate('document.querySelector(".book-list .book-open").click()',atlas);
    const text='.book-layout textarea:not(:disabled)';
    await eventually(()=>cdp.evaluate(`document.querySelector("${text}")?.value==="The lighthouse register, volume 35."`,atlas),'load selected lore');
    await cdp.click('Translate',atlas);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".card-translation [aria-label=Translator]")',atlas),'Translator admits World Atlas');
    await cdp.click('Close dialog',atlas);
    await cdp.setInput(text,'The lighthouse is closed.',atlas);
    await cdp.click('New note',atlas);
    await cdp.waitText('Discard unsaved changes?',atlas);
    await cdp.click('Cancel',atlas);
    await cdp.click('Save',atlas);
    await cdp.click('Reload',atlas);
    await eventually(()=>cdp.evaluate(`document.querySelector("${text}")?.value==="The lighthouse is closed."`,atlas),'saved lore after reload');
    await cdp.setInput('.book-search input','',atlas);
    await eventually(()=>cdp.evaluate('document.querySelector(".book-list [aria-current=true] strong")?.textContent==="Archive 35"',atlas),'clear search returns to the open note');
    await writeFile(join(root,'atlas.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await cdp.click('New note',atlas);
    await cdp.setInput('.book-options input[aria-label=Name]','Harbor schedule',atlas);
    await cdp.setInput(text,'The ferry leaves at dawn.',atlas);
    await cdp.setInput('.book-add input','ferry',atlas);
    await cdp.click('Add keyword',atlas);
    const setMode=async(selector,mode)=>cdp.evaluate(`(() => {
      const input=document.querySelector(${JSON.stringify(selector)});
      input.value=${JSON.stringify(mode)};
      input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`,atlas);
    await setMode('.book-title select','keyword');
    await cdp.click('Save',atlas);
    await cdp.waitText('70 of 70 enabled',atlas);
    await cdp.click('Preview',atlas);
    await cdp.setInput('.lore-preview textarea','When does the ferry leave?',atlas);
    await cdp.click('Preview selection',atlas);
    await cdp.waitText('The ferry leaves at dawn.',atlas);
    await cdp.click('Close dialog',atlas);
    for(const mode of ['always','disabled','keyword']) {
      await cdp.evaluate('document.querySelector(".book-cycle:enabled").click()',atlas);
      await eventually(()=>cdp.evaluate(`document.querySelector('.book-cycle:enabled .book-dot')?.dataset.mode==='${mode}' && document.querySelector('.book-title select')?.value==='${mode}'`,atlas),'toggle lore '+mode);
    }
    await cdp.evaluate('document.querySelector(".book-row:nth-child(2) input").click()',atlas);
    await cdp.evaluate('document.querySelector(".book-row:nth-child(5) input").dispatchEvent(new MouseEvent("click",{shiftKey:true,bubbles:true}))',atlas);
    await cdp.waitText('Selected: 4',atlas);
    await setMode('.book-actions select','always');
    await eventually(()=>cdp.evaluate('document.querySelectorAll(".book-cycle:enabled [data-mode=always]").length===4',atlas),'batch always mode');
    await cdp.click('Keywords',atlas);
    await cdp.setInput('.book-bulk textarea','harbour registry',atlas);
    await eventually(()=>cdp.evaluate(`(() => {
      const dialog=document.querySelector('dialog[open]:has(.book-bulk)');
      return dialog && dialog.scrollWidth<=dialog.clientWidth+1 &&
        dialog.getAnimations().every(animation=>animation.playState!=='running');
    })()`,atlas),'bulk editor fits the dialog');
    await writeFile(join(root,'atlas-keywords.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await cdp.click('Apply · 4',atlas);
    await cdp.click('Clear selection',atlas);
    await cdp.click('Reload',atlas);
    await cdp.setInput('.book-search input','harbour registry',atlas);
    await eventually(()=>cdp.evaluate('document.querySelectorAll(".book-cycle:enabled [data-mode=always]").length===4',atlas),'batch changes persisted');
    await cdp.evaluate('document.querySelector(".book-filter input").click()',atlas);
    await cdp.click('Delete',atlas);
    await cdp.waitText('Delete selected notes?',atlas);
    await cdp.click('Cancel',atlas);
    await cdp.click('Delete',atlas);
    await cdp.click('Delete · 4',atlas);
    await cdp.waitText('66 of 66 enabled',atlas);
    await cdp.click('Reload',atlas);
    await eventually(()=>cdp.evaluate('document.querySelector(".book-layout[aria-busy=false] .book-list")?.textContent.includes("No matching entries.")',atlas),'deleted notes absent after reload');
    await cdp.setInput('.book-search input','',atlas);
    await cdp.evaluate('document.querySelector(".book-filter input").click()',atlas);
    await cdp.waitText('Selected: 66',atlas);
    await writeFile(join(root,'atlas-selected.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await setMode('.book-actions select','disabled');
    await cdp.click('Clear selection',atlas);
    await cdp.click('Reload',atlas);
    await eventually(()=>cdp.evaluate(`document.querySelector('.atlas-lore-tools .atlas-count')?.textContent==='0 of 66 enabled'
      && !!document.querySelector('.book-layout[aria-busy=false] .book-open')`,atlas),'multi-batch edits survive reload');
    await cdp.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))',atlas);
    checks.push('Lore activation cycles, range selection, select all across pages, bulk keywords, modes and confirmed removal persist');
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:540,height:780,deviceScaleFactor:1,mobile:false});
    await eventually(()=>cdp.evaluate(`(() => {
      const panel=document.querySelector('.atlas-lore .book-layout > article');
      return document.querySelector('.book-back').offsetWidth>0 && panel.scrollWidth<=panel.clientWidth+1;
    })()`,atlas),'narrow lore editor fits the panel');
    await writeFile(join(root,'atlas-narrow.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await cdp.evaluate('document.querySelector(".book-back").click()',atlas);
    await eventually(()=>cdp.evaluate('document.querySelector(".book-list").offsetWidth>0 && !document.querySelector(".book-layout > article").offsetWidth',atlas),'narrow lore list');
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    checks.push('Setup and Atlas share lore search. Atlas supports translation access, draft protection, saves, selection preview and narrow navigation');
    checks.push('Narrator has the restored wizard, survives close attempts and reload, and gives way to Chat on completion');
  }
  const screenshot = await cdp.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(root, 'workspace.png'), Buffer.from(screenshot.data, 'base64'));
  assert.deepEqual(cdp.errors, [], 'No browser runtime/CSP errors');
  await writeFile(join(root, 'result.json'), JSON.stringify({ status: 'passed', checks, node: process.version }, null, 2));
  console.log(JSON.stringify({ status: 'passed', checks, artifacts: root }));
} catch (error) {
  const state = cdp ? await cdp.body().catch(() => '<unavailable>') : '<no browser>';
  await writeFile(join(root, 'failure.json'), JSON.stringify({ error: redact(String(error)), checks, body: state, panelBodies: cdp ? await Promise.all((await cdp.panelContexts("canvas,.world-atlas,.narrator-app")).map(context => cdp.body(context).catch(() => '<gone>'))) : [], browserErrors: cdp?.errors ?? [], worldCalls: cdp?.worldCalls ?? [] }, null, 2));
  console.error(`Browser smoke failed: ${redact(String(error))}; evidence ${root}`); process.exitCode = 1;
} finally {
  cdp?.socket.close(); cdp?.socket.unref?.();
  if (chrome && chrome.exitCode === null) chrome.kill('SIGTERM');
  await stopHost();
  await writeFile(join(root, 'host.log'), redact(hostOutput));
  await writeFile(join(root, 'chromium.log'), redact(chromeOutput));
}
