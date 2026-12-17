// Linux desktop acceptance with a disposable Home, private port and a fake desktop opener.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, stat, copyFile, appendFile, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CDP, eventually, redact } from './browser-driver.mjs';

const source = process.env.RINTAWA_BINARY, kit = process.env.RTWKIT_SMOKE_ARTIFACTS;
assert(source && kit, 'Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root = await mkdtemp(join(tmpdir(), 'rtw-launch-')), home = join(root, 'home');
// Never replace the supplied executable, even in signed-update mode.
const core = join(root, 'rintawa'), release = process.env.RTW_SIGNED_FIXTURES;
for (const suffix of ['', '-launcher']) await copyFile(source + suffix, core + suffix);
await chmod(core,0o700);
await chmod(core + "-launcher",0o750);
function cli(...args) {
  const result = spawnSync(core, ['--home', home, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, redact(result.stderr));
  return result.stdout;
}
function install(name, grants) {
  const instance = /^instance = (.+)$/m.exec(cli('install', join(kit, name + '.rtw')))[1];
  for (const [component, permissions] of Object.entries(grants))
    for (const permission of permissions) cli('grant-runtime', instance, component, permission);
  return instance;
}
const runtime = install('web-runtime', { runtime: ['background-task', 'loopback-listen'] });
const web = install('web-ui', { shell: ['background-task', 'world-session-read', 'world-session-write', 'runtime-policy-write', 'composition-read'], home: ['background-task', 'world-session-read'] });
for (const [key, value] of [['port', '0'], ['access', 'private']]) {
  await appendFile(join(home, 'profiles/baseline.toml'), `
[[preferences]]
scope-id = "host"
instance-id = "${runtime}"
component-id = "runtime"
key = "rintawa.web.${key}.v1"
value = "${value}"
`);
}
const browser = web + '/browser';
cli('launcher', 'approve', web,'browser', '--trust-native-code');
const manager = install('package-manager', {
  backend:['background-task','composition-read','composition-write','runtime-policy-read','world-session-read','world-session-write','asset-import','native-action'],
  ui:['background-task','asset-read'], settings:['background-task'],
});
const grant = ['native', 'grant', manager, 'backend', 'rintawa.application.replace'];
const releases = new Map();
function checkBuild(number) {
  for (const suffix of ['', '-launcher']) {
    const expected = join(release, String(number), 'rintawa' + suffix);
    assert.equal(spawnSync('cmp', ['-s', core + suffix, expected]).status, 0, expected);
  }
}
if (release) {
  install('settings-ui',{settings:['background-task'],appearance:['background-task']});
  cli(...grant);
  cli('grant-runtime',manager,'backend','http-request');
  cli('grant-http-origin',manager,'backend',process.env.RTW_TEST_FEED);
  await appendFile(join(home,'profiles/baseline.toml'), `
[[preferences]]
scope-id = "host"
instance-id = "${manager}"
component-id = "backend"
key = "update-source"
value = "${process.env.RTW_TEST_FEED}"
`);
  for (const name of ['invalid','equal','foreign','mixed','valid'])
    releases.set(name, /^digest = (.+)$/m.exec(cli('package-install', join(release, name + '.rtw')))[1]);
} else {
  assert.notEqual(spawnSync(core, ['--home', home, ...grant]).status, 0);
}
// An approved executable is a real separate process. Simulate a window closing
// after it receives the private endpoint, without retaining the token.
const fixture = join(root, 'native.rtw');
const pack = spawnSync('python3', ['-c', `import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('rtw.toml', """format=1
content="rintawa.extension@1"
entry="manifest.toml"
""")
    z.writestr('manifest.toml', """id="test.window"
name="Test window"
version="0.1.0"
sdk="^0.0"
[[components]]
id="window"
kind="runtime"
target="rintawa.runtime.native@1"
entry="window.toml"
required=false
""")
    z.writestr('window.toml', """name="Test frontend"
wait-for-ready=true
[platforms.linux-x86_64]
executable="bin/native"
resources=["assets/menu"]
helpers=["bin/child"]
[platforms.linux-aarch64]
executable="bin/native"
resources=["assets/menu"]
helpers=["bin/child"]
""")
    z.writestr('bin/child','exit 0')
    z.writestr('assets/menu','test')
    z.writestr('bin/native', """#!/usr/bin/env python3
import json, os, sys
assert os.access('bin/child',os.X_OK)
assert open('assets/menu').read()=='test'
if sys.argv[1:]==['--bad-marker']:
    print('wrong',flush=True)
    sys.exit(0)
if sys.argv[1:]==['--no-marker']:
    sys.stdin.read()
    sys.exit(0)
if sys.argv[1:]==['--early']:
    print('ready',flush=True)
    sys.exit(23)
assert sys.argv[1:] == ['--example','arg with space']
assert os.environ['WAYLAND_DISPLAY']==os.environ['EXPECTED_DISPLAY']
if os.environ.get('CHECK_WAYLAND'):
    import ctypes as c
    wl=c.CDLL('libwayland-client.so.0')
    wl.wl_display_connect.restype=c.c_void_p
    display=wl.wl_display_connect(None)
    assert display and wl.wl_display_roundtrip(c.c_void_p(display))>=0
    wl.wl_display_disconnect(c.c_void_p(display))
print('ready',flush=True)
events = [json.loads(sys.stdin.readline()) for _ in range(2)]
assert events[0]['started']['shell']
assert len(events[1]['endpoint']['fragment']) == 43
with open(os.path.join(os.environ['RINTAWA_HOME'], 'window-closed'), 'w') as out:
    out.write('ok')
""")
`, fixture]);
assert.equal(pack.status, 0, pack.stderr.toString());
const installed=cli('install', fixture);
const windowInstance = /^instance = (.+)$/m.exec(installed)[1];
const windowEntry = windowInstance + '/window';
const windowDigest = /^digest = (.+)$/m.exec(installed)[1];
assert.notEqual(spawnSync(core,['--home',home,'delete-artifact',windowDigest]).status,0);
const unexpected = 'sha256:'+'0'.repeat(64);
assert.notEqual(spawnSync(core,['--home',home,'launcher','approve',windowInstance,'window','--trust-native-code','--digest',unexpected]).status,0);
assert.notEqual(spawnSync(core,['--home',home,'native','grant',manager,'backend','test.echo','--program','/usr/bin/cat','--digest',unexpected]).status,0);

assert.notEqual(spawnSync(core,['--home',home,'native','grant',web,'shell','test.echo','--program','/usr/bin/cat']).status,0);
assert.notEqual(spawnSync(core,['--home',home,'native','grant',manager,'missing','test.echo','--program','/usr/bin/cat']).status,0);
cli('native','grant',manager,'backend','test.echo','--program','/usr/bin/cat');
assert(cli('native','list').includes('test.echo'));
cli('native','revoke',manager,'backend','test.echo');

for (const args of [['select', windowEntry], ['approve', windowInstance,'window']]) {
  const r = spawnSync(core, ['--home', home, 'launcher', ...args]);
  assert.notEqual(r.status, 0);
}
cli('launcher', 'approve', windowInstance,'window', '--trust-native-code','--digest',windowDigest);
assert.equal(JSON.parse(cli('launcher', 'list')).selected, 'headless');
const urlFile = join(root, 'urls');
await writeFile(join(root, 'xdg-open'), '#!/bin/sh\necho "$1" >> "$RTW_TEST_URLS"\n', { mode: 0o700 });
cli('launcher','select',browser);
const launcher = spawn(core + '-launcher', ['--home', home], {
  env: { ...process.env, PATH: root + ':' + process.env.PATH, RTW_TEST_URLS: urlFile },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '', chrome, cdp;
for (const stream of [launcher.stdout, launcher.stderr]) stream.on('data', data => log += data);
try {
  chrome = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--disable-background-networking', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + join(root, 'chromium'), 'about:blank'], { stdio: 'ignore' });
  const port = await eventually(async () => (await readFile(join(root, 'chromium/DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0], 'Chromium');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  cdp = await CDP.connect(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});
  await cdp.call('Page.enable');
  await cdp.call('Runtime.enable');
  const size = (width,height) => cdp.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  if (release) await size(1160,900);
  const last = release ? 3 : 2;
  for (let index=0; index<=last; index++) {
    const url = await eventually(async () => {
      if (launcher.exitCode !== null) throw Error('launcher exited');
      return (await readFile(urlFile, 'utf8').catch(() => '')).trim().split('\n')[index];
    }, 'private endpoint for launch '+index, release ? 210000 : 45000);
    assert(/^http:\/\/127\.0\.0\.1:\d+\/#[-_A-Za-z0-9]{43}$/.test(url));
    await cdp.call('Page.navigate', { url });
    await cdp.waitShell();
    if (release && index===0) {
      await cdp.click('Rintawa update');
      const overlay=await eventually(async()=>(await cdp.panelContexts('.release-panel'))[0],'first update');
      await cdp.click('Dismiss',overlay);
      await eventually(()=>cdp.evaluate("!document.querySelector('.update-indicator, .update-overlay')"),'dismissal by commit');
    }
    if (release && index<=2) {
      await cdp.click('Packages');
      const panel = await eventually(async () => (await cdp.panelContexts('.packages'))[0], 'package manager');
      await cdp.waitText('Local library', panel);
      await cdp.evaluate("[...document.querySelectorAll('[role=tab]')].find(t=>t.textContent.startsWith('Local library')).click()",panel,true);
      checkBuild(index + 1);
      const builds = [['invalid','equal','foreign','mixed','valid'],['equal'],['valid']][index];
      for (const build of builds) {
        const id=releases.get(build);
        console.log("Checking release", build, "on Core",index+1);
        await eventually(() => cdp.evaluate(`(() => {
          const row=document.querySelector('[data-archive-digests*="${id}"]');
          if (!row) return false;
          row.click();return true;
        })()`,panel,true), 'application package row');
        if (index===0 && build==='valid') {
          const lock=spawn('flock',[join(root,'.rintawa-update.lock'),'sh','-c','echo locked; cat']);
          try {
            await new Promise(resolve=>lock.stdout.once('data',resolve));
            await cdp.click('Update Rintawa',panel);
            await cdp.click('Verify and restart',panel);
            await cdp.waitText('Installation busy',panel);
            await cdp.click('Cancel',panel);
            assert.equal(launcher.exitCode,null);
          } finally {
            lock.stdin.end();
            await eventually(() => lock.exitCode !== null, 'release installation lock');
          }
        }
        await cdp.click('Update Rintawa',panel);
        await cdp.click('Verify and restart',panel);
        if (index < 2 && build==='valid') {
          await cdp.waitText('Verifying build…',panel);
          console.log('Backend accepted the update on Core',index+1);
        }
        if(index===2 || build!=='valid') {
          await cdp.waitText(({invalid:'Invalid signature', foreign:'Incompatible platform', mixed:'Mismatched build'})[build] ?? 'Not a newer build',panel);
          await cdp.click('Cancel',panel);
          checkBuild(index + 1);
        }
      }
      if (index === 1) {
        await eventually(()=>cdp.evaluate("document.querySelector('.update-indicator')?.textContent==='27'"),'commit count');
        const capture = async name => {
          if (!process.env.RTW_UPDATE_SCREENSHOT) return;
          const shot = await cdp.call('Page.captureScreenshot',{format:'png'});
          await writeFile(process.env.RTW_UPDATE_SCREENSHOT+'-'+name+'.png',Buffer.from(shot.data,'base64'));
        };
        const open = async mode => {
          await cdp.click('Rintawa update');
          const frame = await eventually(async () => (await cdp.panelContexts('.release-panel'))[0], 'update overlay');
          await cdp.waitText('27 commits behind',frame);
          await cdp.waitText('Update Core and the launcher together',frame);
          assert.equal(await cdp.evaluate("document.querySelector('.release-sha').textContent",frame), JSON.parse(spawnSync(join(release,'3/rintawa'),['--build-info'],{encoding:'utf8'}).stdout)[1].identity.commit.slice(0,8));
          assert.equal(await cdp.evaluate("document.documentElement.style.colorScheme",frame),mode);
          assert.equal(await cdp.evaluate("getComputedStyle(document.querySelector('.release-panel')).backgroundColor",frame),
            await cdp.evaluate("getComputedStyle(document.querySelector('.update-overlay dialog')).backgroundColor"));
          await capture(mode);
          return frame;
        };
        await capture('badge');
        const dark=await open('dark');
        await size(390,720);
        await eventually(()=>cdp.evaluate('innerWidth<390 && document.body.scrollWidth<=innerWidth && document.querySelector(".release-panel footer").getBoundingClientRect().bottom<=innerHeight+1',dark),'narrow display');
        await capture('mobile');
        await size(1160,900);
        await cdp.click('Close dialog');
        await cdp.openSettingsSection('Package Manager','general');
        const settings=await eventually(async()=>(await cdp.panelContexts('select[aria-label=Branch]'))[0],'feed settings');
        const branch=async channel=>cdp.evaluate(`(()=>{const e=document.querySelector('select[aria-label=Branch]');e.value='${channel}';e.dispatchEvent(new Event('change',{bubbles:true}));})()`,settings);
        await branch('dev');
        await cdp.waitText('Could not reach the update server',settings);
        await branch('main');
        await cdp.waitText('View update',settings);
        await cdp.click('Close dialog');
        await cdp.openSettingsSection('Appearance','general');
        const appearance=await eventually(async()=>(await cdp.panelContexts('#settings-theme'))[0],'appearance');
        await eventually(()=>cdp.evaluate('!document.querySelector("#settings-theme").disabled',appearance),'theme ready');
        await cdp.evaluate(`(()=>{const e=document.querySelector('#settings-theme');e.value='light';e.dispatchEvent(new Event('change',{bubbles:true}));})()`,appearance);
        await eventually(()=>cdp.evaluate('document.documentElement.style.colorScheme==="light"'),'light theme');
        await cdp.click('Close dialog');
        const update=await open('light');
        console.log('PASS commit dismissal, channel error/retry, dark, light and narrow layouts');
        await cdp.click('Update Now',update);
        await cdp.waitText('Downloading update…',update);
        await eventually(()=>cdp.evaluate("document.querySelector('.release-progress progress')?.value > 0",update),'real progress');
        await capture('progress');
        // An admitted transfer continues if the client disconnects.
        await cdp.call('Page.navigate',{url:'about:blank'});
      }
      if(index<2)continue;
      assert.equal(await cdp.evaluate("document.querySelector('.update-indicator')"), null);
      console.log('PASS 1 -> 2 -> 3 and refusal of 3 -> 2 on one supervisor');
    }
    if (index===last-1) {
      await cdp.call('Page.navigate',{url:'about:blank'});
      const second=spawnSync(core+'-launcher',['--home',home,'--entry',windowEntry,'--','--early'],{timeout:3000});
      assert.equal(second.status,0);
      const fresh=await eventually(async()=> (await readFile(urlFile,'utf8')).trim().split('\n')[index+1],'private reopen');
      assert(fresh!==url,'reopen must rotate the bootstrap');
      assert.equal(new URL(fresh).port,new URL(url).port);
      continue;
    }
    if(release) checkBuild(3);
    await cdp.click('Launch and exit');
    await cdp.waitText('System browser');
    if (!index) {
      await cdp.click('Apply and restart');
      // The browser entry was already selected. Keep the page alive until
      // the next iteration observes a new endpoint from the restarted Host.
    } else {
      await cdp.evaluate(`(() => {
        const select = document.querySelector('.launch-controls select');
        select.value = ${JSON.stringify(windowEntry)};
        select.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await cdp.click('Save');
      await eventually(() => JSON.parse(cli('launcher', 'list')).selected === windowEntry, 'selected native entry');
      cli('launcher','revoke',web,'browser');
      await cdp.click('Launch and exit');
      await eventually(()=>cdp.evaluate(`!!document.querySelector('.launch-controls select') && ![...document.querySelectorAll('.launch-controls option')].some(o=>o.value===${JSON.stringify(browser)})`),'refresh revoked choice');
      cli('launcher','approve',web,'browser','--trust-native-code');
      await cdp.click('Quit Rintawa');
    }
  }
  await eventually(() => launcher.exitCode !== null, 'clean shutdown');
  assert.equal(launcher.exitCode, 0);
  assert.equal((await readFile(urlFile, 'utf8')).trim().split('\n').length, last+1);
  assert(!log.includes('private; do not share') && !/#[A-Za-z0-9_-]{43}/.test(log));
  const display=process.env.WAYLAND_DISPLAY ?? 'wayland-test';
  const native = spawnSync(core + '-launcher', ['--home', home, '--', '--example', 'arg with space'], {
    env: { ...process.env, WAYLAND_DISPLAY: display, EXPECTED_DISPLAY: display, PATH: root + ':' + process.env.PATH, RTW_TEST_URLS: urlFile },
    timeout: 30000, encoding: 'utf8',
  });
  assert.equal(native.status, 0, redact(native.stderr));
  assert.equal(await readFile(join(home, 'window-closed'), 'utf8'), 'ok');
  assert(!(await readdir(home)).some(name => name.startsWith('frontend-')));
  assert.equal((await readFile(urlFile, 'utf8')).trim().split('\n').length, last+1);
  const early=spawnSync(core+'-launcher',['--home',home,'--','--early'],{timeout:15000,encoding:'utf8'});
  assert(early.status!==0&&early.status!==null, 'early exit must fail');
  for (const argument of ['--bad-marker', '--no-marker']) {
    const probe = spawn(core + '-launcher', ['--home',home,'--',argument], {
      env: {...process.env, RUST_LOG:'info'},
    });
    let messages = '';
    probe.stderr.on('data', data => messages += data);
    try {
      await eventually(() => messages.includes('Rintawa Web UI listening'), 'fallback after ' + argument, 45000);
      assert(messages.includes('Native entry unavailable'));
    } finally {
      probe.kill('SIGTERM');
      await eventually(() => probe.exitCode !== null, 'fallback shutdown');
    }
    assert.equal(probe.exitCode,0,redact(messages.slice(-500)));
  }
  assert.equal((await stat(core)).mode & 0o777,0o700);
  assert.equal((await stat(core+'-launcher')).mode & 0o777,0o750);
  cli('disable','test.window');
  assert(JSON.parse(cli('launcher','list')).stale.includes(windowEntry));
  assert.notEqual(spawnSync(core,['--home',home,'launcher','select',windowEntry]).status,0);
  cli('enable','test.window');
  cli('launcher', 'revoke', windowInstance,'window');
  assert.equal(JSON.parse(cli('launcher', 'list')).selected, 'headless');
  for (const managed of [true, false]) {
    let output = '';
    const processUnderTest = spawn(managed ? core + '-launcher' : core,
      ['--home', home, ...(managed ? ['--entry', 'missing'] : ['run'])],
      { env: { ...process.env, RUST_LOG: 'info', PATH: root + ':' + process.env.PATH, RTW_TEST_URLS: urlFile } });
    for (const stream of [processUnderTest.stdout, processUnderTest.stderr])
      stream.on('data', chunk => output += chunk);
    try {
      await eventually(() => output.includes(managed ? 'Rintawa Web UI listening' : 'private; do not share'), 'startup');
    } finally {
      processUnderTest.kill(managed ? 'SIGTERM' : 'SIGINT');
      await eventually(() => processUnderTest.exitCode !== null, 'shutdown');
    }
    assert.equal(processUnderTest.exitCode, 0);
    assert.equal(output.includes('private; do not share'), !managed);
    assert.equal((await readFile(urlFile, 'utf8')).trim().split('\n').length, last+1);
  }
  await writeFile(join(root,'xdg-terminal-exec'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', {mode:0o700});
  const terminal=spawnSync(core+'-launcher',['--home',home,'--entry','terminal'],{
    env:{...process.env,PATH:root+':'+process.env.PATH}, encoding:'utf8',timeout:5000
  });
  assert.equal(terminal.status,0);
  assert.deepEqual(terminal.stdout.trim().split('\n'),[core+'-launcher','--home',home,'--entry','terminal','--console']);
  const blocked=spawnSync('flock',[join(home,'profiles/baseline.toml.lock'),core+'-launcher','--home',home],{timeout:5000});
  assert.notEqual(blocked.status,null,'busy profile must not hang');
  assert.notEqual(blocked.status,0);
  await writeFile(join(home,'startup.json'),'{');
  cli('launcher','reset');
  assert.equal(JSON.parse(cli('launcher','list')).approved[browser],'System browser');
  console.log('PASS terminal handoff, rejected readiness marker and timeout fallback');
  if(release)console.log('PASS Packages refused invalid signature, downgrade and foreign platform, installed verified Core and launcher and restarted');
  if(process.env.CHECK_WAYLAND)console.log('PASS Wayland display roundtrip in approved native entry');
  console.log('PASS fallback, private launch, shell controls, restart, one open, quit, native trust, selection, close, cleanup, revoke, headless and standalone CLI');
} catch (error) {
  console.error(redact(log.slice(-1600)), cdp?.errors);
  if(cdp)for(const panel of await cdp.panelContexts('.packages'))console.error(redact((await cdp.body(panel)).slice(-700)));
  throw error;
} finally {
  cdp?.socket.close();
  chrome?.kill();
  if (launcher.exitCode === null) launcher.kill();
  await Promise.all([chrome,launcher].filter(child=>child && child.exitCode===null && child.signalCode===null)
    .map(child=>new Promise(resolve=>child.once('exit',resolve))));
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
