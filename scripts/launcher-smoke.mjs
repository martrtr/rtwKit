// Linux desktop acceptance with a disposable Home, private port and a fake desktop opener.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { stat, appendFile, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eventually, redact } from './browser-driver.mjs';
import { installDesktop, openBrowser } from './launcher-fixture.mjs';

const root = await mkdtemp(join(tmpdir(), 'rtw-launch-'));
const { home, core, cli, install, runtime, web, manager, grant } = await installDesktop(root);
const release = process.env.RTW_SIGNED_FIXTURES;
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
const releases = new Map();
function checkBuild(number) {
  for (const suffix of ['', '-launcher']) {
    const expected = join(release, String(number), 'rintawa' + suffix);
    assert.equal(spawnSync('cmp', ['-s', core + suffix, expected]).status, 0, expected);
  }
}
const installedPair = () => Promise.all(['', '-launcher'].map(async suffix =>
  createHash('sha256').update(await readFile(core + suffix)).digest('hex')));

function openArchive(cdp, panel, digest) {
  return eventually(() => cdp.evaluate(`(() => {
    if (document.querySelector('dialog:modal, .packages-status .working')) return false;
    const row = document.querySelector('button[data-archive-digests~="${digest}"]');
    if (!row) return false;
    row.click();
    return true;
  })()`, panel, true), 'archive ' + digest);
}

async function openSystem(cdp) {
  await cdp.manageSection('System');
  return eventually(async()=> (await cdp.panelContexts('.system-page select'))[0], 'System update settings');
}

function changeBranch(cdp, panel, channel) {
  return cdp.evaluate(`(() => {
    const select = document.querySelector('.system-page select');
    select.value = ${JSON.stringify(channel)};
    select.dispatchEvent(new Event('change',{bubbles:true}));
  })()`,panel,true);
}

async function changeTheme(cdp, mode) {
  await cdp.manageSection('Appearance');
  const appearance=await eventually(async()=> (await cdp.panelContexts('#settings-theme:enabled'))[0], 'Appearance theme');
  await cdp.evaluate(`(() => {
    const select = document.querySelector('#settings-theme');
    select.value = ${JSON.stringify(mode)};
    select.dispatchEvent(new Event('change',{bubbles:true}));
  })()`,appearance,true);
  await eventually(()=>cdp.evaluate(`document.documentElement.style.colorScheme===${JSON.stringify(mode)}`), mode+' theme');
}
install('settings-ui',{settings:['background-task'],appearance:['background-task']});
if (release) {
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

// Updating Packages removes the requesting frame. Only the shell can finish
// the approved changes against the replacement activation.
async function updatePackages(cdp) {
  const path = join(root,'packages-next.rtw');
  const result = spawnSync('python3',['-c',`import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as src, zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as dst:
    for name in src.namelist():
        data=src.read(name)
        if name=='manifest.toml':
            data=data.replace(b'"http-request"',b'"http-request", "user-resource-read"',1)
        dst.writestr(name,data)
`,join(process.env.RTWKIT_SMOKE_ARTIFACTS,'package-manager.rtw'),path]);
  assert.equal(result.status,0,result.stderr.toString());
  const digest=/^digest = (.+)$/m.exec(cli('package-install',path))[1];
  cli('native','grant',manager,'backend','test.echo','--program','/usr/bin/cat');
  const binding=()=>JSON.parse(cli('native','list'));
  const before=binding();
  await cdp.manageSection('Packages');
  const panel=await eventually(async()=>(await cdp.panelContexts('.packages'))[0],'Packages');
  await openArchive(cdp,panel,digest);
  await cdp.evaluate(`(()=>{const picker=document.querySelector('.version-picker select');picker.value='${digest}';picker.dispatchEvent(new Event('change',{bubbles:true}));})()`,panel,true);
  await cdp.click('Switch version',panel);
  await cdp.waitText('Keep approved local actions');
  await cdp.waitText('test.echo');
  assert.equal(await cdp.evaluate('document.querySelector(".update-consent > label input").checked'),false);
  assert.equal(await cdp.evaluate('document.querySelector(".update-allow-all input").indeterminate'),true);
  assert.equal(await cdp.evaluate('document.querySelectorAll(".update-consent input:checked").length'),1);
  assert.equal(await cdp.evaluate('document.querySelector(".update-keep input").checked'),true);
  await cdp.click('Cancel');
  assert.deepEqual(binding(),before);
  await cdp.click('Switch version',panel);
  await cdp.waitText('Allow requested access');
  await cdp.evaluate('document.querySelector(".update-consent input").click()',undefined,true);
  assert(await cdp.evaluate('Array.from(document.querySelectorAll(".update-consent input")).every(input=>input.checked)'));
  await cdp.evaluate('document.querySelector(".update-details").open=true');
  await cdp.waitText('user-resource-read');
  await cdp.click('Switch version');
  await eventually(async()=>{
    const grant=binding();
    const profile=await readFile(join(home,'profiles/baseline.toml'),'utf8');
    return grant.current && grant.binding.digest===digest && profile.includes('"user-resource-read"') && profile.includes('"http-request"') &&
      await cdp.evaluate('!document.querySelector(".update-consent")');
  },'rebind native action and grant selected access after Packages reload',35000);
  console.log('PASS shell reviews Packages update, preserves an action and grants additional permissions');
}

for (const args of [['select', windowEntry], ['approve', windowInstance,'window']]) {
  const r = spawnSync(core, ['--home', home, 'launcher', ...args]);
  assert.notEqual(r.status, 0);
}
cli('launcher', 'approve', windowInstance,'window', '--trust-native-code','--digest',windowDigest);
assert.equal(JSON.parse(cli('launcher', 'list')).selected, 'headless');
assert.equal(JSON.parse(cli("launcher", "list")).approved.terminal, "Terminal");
assert.equal(JSON.parse(cli("launcher", "list")).approved.headless, "No window");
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
  ({ chrome, cdp } = await openBrowser(root));
  const size = (width,height) => cdp.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  if (release) await size(1160,900);
  const last = release ? 4 : 2;
  for (let index=0; index<=last; index++) {
    const url = await eventually(async () => {
      if (launcher.exitCode !== null) throw Error('launcher exited');
      return (await readFile(urlFile, 'utf8').catch(() => '')).trim().split('\n')[index];
    }, 'private endpoint for launch '+index, release ? 210000 : 45000);
    assert(/^http:\/\/127\.0\.0\.1:\d+\/#[-_A-Za-z0-9]{43}$/.test(url));
    await cdp.call('Page.navigate', { url });
    await cdp.waitShell();
    if (!release && index <= 1) {
      await cdp.manageSection('System');
      const settings=await eventually(async()=>(await cdp.panelContexts('#hub-statistics'))[0],'Hub settings');
      assert.equal(await cdp.evaluate('document.querySelector("#hub-statistics").checked',settings),index===0);
      if (index===0) {
        await cdp.evaluate('document.querySelector("#hub-statistics").click()',settings,true);
        await eventually(()=>cdp.evaluate('document.querySelector("#hub-statistics:not(:checked):enabled")!==null',settings),'disabled Hub statistics');
      }
    }
    if (release && index===0) {
      await cdp.click('Rintawa update');
      const overlay=await eventually(async()=>(await cdp.panelContexts('.release-panel'))[0],'first update');
      const managerBytes = await readFile(join(process.env.RTWKIT_SMOKE_ARTIFACTS, 'package-manager.rtw'));
      const digest = 'sha256:' + createHash('sha256').update(managerBytes).digest('hex');
      // The feed must be discoverable before granting installation access.
      assert.equal(cli('native','list').trim(), '');
      const count = await cdp.evaluate('document.querySelector(".update-indicator").textContent.trim()');
      assert.equal(count,'1');
      await cdp.click('Allow access',overlay);
      await cdp.waitText('Update Core and the launcher');
      assert.ok((await cdp.body()).includes(digest));
      await cdp.click('Cancel');
      assert.equal(cli('native','list').trim(), '');
      await cdp.click('Allow access',overlay);
      await cdp.click('Allow selected');
      await cdp.waitText('Update Now',overlay);
      const {current,binding}=JSON.parse(cli('native','list'));
      assert(current && binding.digest===digest && binding.instance===manager &&
        binding.component==='backend' && binding.action==='rintawa.application.replace');
      await cdp.click('Dismiss',overlay);
      await eventually(()=>cdp.evaluate("!document.querySelector('.update-indicator, .update-overlay')"),'dismissal by commit');
    }
    if (release && index<=2) {
      assert.equal(JSON.parse(cli('native','list')).current, true);
      if (index === 1) {
        await eventually(()=>cdp.evaluate("document.querySelector('.update-indicator')?.textContent==='27'"),'commit count after restart');
      } else if (index === 2) {
        const settings=await openSystem(cdp);
        await cdp.waitText('Up to date',settings);
      }
      await cdp.manageSection('Packages');
      const panel = await eventually(async () => (await cdp.panelContexts('.packages'))[0], 'package manager');
      checkBuild(index + 1);
      const builds = [['invalid','equal','foreign','mixed','valid'],['equal'],['valid']][index];
      for (const build of builds) {
        const id=releases.get(build);
        console.log("Checking release", build, "on Core",index+1);
        await openArchive(cdp,panel,id);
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
        await cdp.waitText(id,panel);
        await cdp.click('Verify and restart',panel);
        if (index < 2 && build==='valid') {
          await cdp.waitText('Verifying build…',panel);
          console.log('Backend accepted the update on Core',index+1);
        }
        if(index===2 || build!=='valid') {
          await cdp.waitText(({invalid:'Invalid signature', foreign:'Incompatible platform', mixed:'Mismatched build'})[build] ?? 'Not a newer build',panel);
          await cdp.click('Cancel',panel);
          checkBuild(index + 1);
          if (index!==2) await cdp.click('Close dialog',panel);
        }
      }
      if (index===2) {
        const previousArchive=join(home,'artifacts','sha256',releases.get('valid').slice(7)+'.rtw');
        const otherArchive=join(home,'artifacts','sha256',releases.get('equal').slice(7)+'.rtw');
        assert.ok((await stat(previousArchive)).isFile());
        const before=await installedPair();
        await cdp.click('Remove from library',panel);
        await eventually(()=>cdp.evaluate(`
          [...document.querySelectorAll('dialog:modal')].at(-1)?.getAttribute('aria-label')==='Remove from library'`,panel),
          'application archive removal confirmation');
        await cdp.click('Remove from library',panel);
        await eventually(()=>cdp.evaluate(`!document.querySelector('dialog:modal, button[data-archive-digests~="${releases.get('valid')}"]')`,panel),
          'removed application archive disappeared from the library');
        await assert.rejects(stat(previousArchive),{code:'ENOENT'});
        assert.ok((await stat(otherArchive)).isFile());
        assert.deepEqual(await installedPair(),before);
        console.log('PASS explicit archive removal preserved both installed executables');
      }
      if (index === 1) {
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
        await changeTheme(cdp,'dark');
        const dark=await open('dark');
        await size(390,720);
        await eventually(()=>cdp.evaluate('innerWidth<390 && document.body.scrollWidth<=innerWidth && document.querySelector(".release-panel footer").getBoundingClientRect().bottom<=innerHeight+1',dark),'narrow display');
        await capture('mobile');
        await size(1160,900);
        await cdp.click('Close dialog');
        const settings=await openSystem(cdp);
        await changeBranch(cdp,settings,'dev');
        await cdp.waitText('No release for this platform on the selected branch.');
        await changeBranch(cdp,settings,'main');
        await cdp.waitText('View update',settings);
        await changeTheme(cdp,'light');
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
      const settings=await openSystem(cdp);
      await changeBranch(cdp,settings,'dev');
      await cdp.waitText('View update',settings);
      await cdp.click('View update',settings);
      await cdp.waitText('main #3 → dev #2',settings);
      checkBuild(3);
      await writeFile(join(root,'rintawa-trusted-keys.txt'),await readFile(join(release,'publisher')));
      await cdp.click('Downgrade',settings);
      await cdp.waitText('Downloading update…',settings);
      await cdp.call('Page.navigate',{url:'about:blank'});
      continue;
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
    if(release) {
      checkBuild('dev');
      console.log('PASS explicitly selected older build from another trusted publisher');
    }
    if(!release && index===last) await updatePackages(cdp);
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
  if(release)console.log('PASS Packages refused invalid signature, ordinary downgrade and foreign platform, installed verified Core and launcher and restarted');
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
