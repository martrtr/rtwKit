// Run only with disposable installation files and no relay permissions.
import { browserSdk } from '../web/bridge/build.mjs';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { access, appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installDesktop, openBrowser } from './launcher-fixture.mjs';
import { eventually, redact } from './browser-driver.mjs';

const root = await mkdtemp(join(tmpdir(), 'rtw-studio-test-'));
const { core, home, cli, install, runtime, manager } = await installDesktop(root);
install('settings-ui',{settings:['background-task'],appearance:['background-task']});
const worldUI = install('world-ui', { workspace: ['background-task', 'asset-read'] });
cli('world-default', worldUI);
const worlds = Array.from({ length: 2 }, () => /^world = (.+)$/m.exec(cli('world-create'))[1]);
const checkWorlds = async (digest) => {
  for (const id of worlds)
    await eventually(
      async () => (await readFile(join(home, 'worlds', id, 'composition.toml'), 'utf8')).includes(digest),
      'World ' + id + ' at ' + digest,
    );
};
const instance = install('studio', {
  backend: [
    'background-task',
    'native-action',
    'composition-read',
    'composition-write',
    'runtime-policy-read',
    'world-session-read',
  ],
  ui: ['background-task', 'asset-read'],
});
cli(
  'native',
  'grant',
  instance,
  'backend',
  'rtw.project',
  '--program',
  process.env.RTW_BINARY,
  '--timeout-seconds',
  '120',
);
const profile = join(home, 'profiles/baseline.toml');
await appendFile(
  profile,
  '\n[[preferences]]\nscope-id = "host"\ninstance-id = "' +
    runtime +
    '"\ncomponent-id = "runtime"\nkey = "rintawa.web.port.v1"\nvalue = "0"\n',
);
// This scenario compares and reinstalls old builds from the library.
await appendFile(profile, `\n[[preferences]]\nscope-id = "host"\ninstance-id = "${manager}"\ncomponent-id = "backend"\nkey = "auto-cleanup"\nvalue = "false"\n`);
const project = join(root, 'working-copy-' + 'long-directory-name-'.repeat(8), 'test-project');
await mkdir(join(project, 'web'), { recursive: true });
await writeFile(join(project, 'rtw.toml'), 'format=1\ncontent="rintawa.extension@1"\nentry="manifest.toml"\n');
const manifest =
  'id="example.probe"\nname="Probe"\nsdk="^0.0"\nversion="0.1.0"\n[[components]]\nid="ui"\nkind="ui"\ntarget="rintawa.runtime.web-bundle@2"\nentry="web-bundle.toml"\n[components.permissions]\nruntime=["background-task"]\n';
await writeFile(join(project, 'manifest.toml'), manifest);
await writeFile(join(project, 'package-presentation.json'), JSON.stringify({icon:{path:'icon.png',rendering:'pixelated'}}));
await writeFile(join(project, 'icon.png'), await readFile('web/ui/src/brand-logo.png'));
await writeFile(join(project, 'web-bundle.toml'), 'entry="web/index.html"\ntitle="Probe"\nlaunchable=true\n');
await writeFile(join(project, 'web/bridge.js'), await browserSdk());
await writeFile(
  join(project, 'web/main.js'),
  "import {connectPanel} from './bridge.js';window.client=await connectPanel();",
);
const entry = join(project, 'web/index.html');
await writeFile(entry, '<div class="probe">first</div><script type="module" src="./main.js"></script>');
const hostProject = join(root, 'host-preflight');
const hostManifest = 'id="example.host-preflight"\nname="Host Preflight"\nsdk="^0.0"\nversion="0.1.0"\n';
await mkdir(hostProject);
await writeFile(join(hostProject, 'rtw.toml'), await readFile(join(project, 'rtw.toml')));
await writeFile(join(hostProject, 'manifest.toml'), hostManifest);
const hostArchive = join(root, 'host-preflight.rtw');
execFileSync(process.env.RTW_BINARY, ['build', hostProject, '--out', hostArchive]);
const hostBefore = /^digest = (sha256:[0-9a-f]{64})$/m.exec(cli('install', hostArchive))[1];
const start = () =>
  spawn(core, ['--home', home, 'run'], {
    env: { ...process.env, RUST_LOG: 'info' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
let host = start();
let chrome,
  cdp,
  panel,
  log = '';
for (const stream of [host.stdout, host.stderr]) stream.on('data', (part) => (log += part));
try {
  const url = await eventually(
    () => /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1],
    'Host launch',
    60000,
  );
  ({ chrome, cdp } = await openBrowser(root));
  await cdp.call('Network.enable');
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: 1360,
    height: 860,
    deviceScaleFactor: 1,
    mobile: false,
  });
  cdp.rootFrame = (await cdp.call('Page.navigate', { url })).frameId;
  await cdp.waitShell();
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio');
  // Replacing a live extension can recreate the Manage frame and invalidate
  // the old Chromium execution context. Read the currently visible panel.
  const waitSelected = () => eventually(async () => {
    const current = (await cdp.panelContexts('.studio'))[0];
    if (!current || !(await cdp.body(current).catch(() => '')).includes('Build selected')) return false;
    panel = current;
    return true;
  }, 'selected Studio build');
  const click = (text) => cdp.click(text, panel);
  const openProbe = async () => {
    assert.equal(await cdp.evaluate('document.querySelectorAll(".home-topbar [aria-label=\\"Workspace controls\\"]").length'), 0);
    await cdp.click('Search');
    await cdp.setInput('.search-results input', 'Probe');
    await eventually(() => cdp.evaluate(`(() => {
      const results = document.querySelectorAll('.search-results .orbit-row');
      if (results.length !== 1 || results[0].querySelector('b')?.textContent !== 'Probe') return false;
      results[0].click();
      return true;
    })()`, undefined, true), 'launch Probe from search');
  };
  await click('Add project');
  await cdp.setInput('.folder', project, panel);
  await click('Find packages');
  await cdp.waitText('Trust and build', panel);
  await eventually(
    () => cdp.evaluate('document.querySelectorAll("dialog [data-scope]:enabled").length===3', panel),
    'available scopes',
  );
  await cdp.evaluate(`document.querySelector('dialog [data-scope="host"]').click()`, panel);
  assert.equal(await cdp.evaluate('document.querySelectorAll("dialog [data-scope]:checked").length', panel), 0);
  await click('Trust and build');
  await cdp.waitText('Saved to the library', panel);
  assert.doesNotMatch(cli('list'), /example\.probe/);
  const destinations = ['host', ...worlds.map((id) => 'world:' + id)];
  for (const scope of destinations) {
    const checkbox = `.studio main [data-scope="${scope}"]`;
    await eventually(
      () => cdp.evaluate(`!document.querySelector('${checkbox}')?.disabled && !!document.querySelector('${checkbox}')`, panel),
      'destination enabled',
    );
    await cdp.evaluate(`document.querySelector('${checkbox}').click()`, panel, true);
    await eventually(
      () => cdp.evaluate(`document.querySelector('${checkbox}').checked`, panel),
      'destination selected',
    );
  }
  for (let i = 0; i <= worlds.length; i++) {
    await click('Apply build');
    await cdp.waitText('Allow requested access');
    await cdp.evaluate('document.querySelector(".update-consent input").click()');
    await cdp.click('Install');
    await eventually(
      async () => await cdp.evaluate(`document.querySelectorAll('.apply').length===${worlds.length - i}`, panel),
      'confirmed destination',
    );
  }
  await waitSelected();
  const selected = async () =>
    /subject = "example.probe"[\s\S]*?artifact = "(sha256:\w+)"/.exec(await readFile(profile, 'utf8'))?.[1];
  // Rebuild, watch and startup must find prior local builds without Follow.
  const unlink = '.studio main [data-scope="world:' + worlds[0] + '"]';
  await eventually(() => cdp.evaluate(`(() => {
    const box = document.querySelector('${unlink}:checked:enabled');
    if (!box) return false;
    box.click();
    return true;
  })()`, panel, true), 'explicit link enabled');
  await eventually(
    () => cdp.evaluate(`!!document.querySelector('${unlink}:not(:checked):enabled')`, panel),
    'explicit link removed',
  );
  const first = await selected();
  assert.ok(first);
  await checkWorlds(first);
  await eventually(
    () => cdp.evaluate('document.querySelectorAll(".studio .package-icon img[style*=pixelated]").length===2',panel),
    'package icon in Studio sidebar and heading',
  );
  await openProbe();
  const firstView = await eventually(async () => (await cdp.panelContexts('.probe'))[0], 'running first build');
  await cdp.waitText('first', firstView);
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio after opening the first build');
  const general = '.studio main [data-scope="host"]';
  const setGeneral = async (checked) => {
    const toggle = checked ? ':not(:checked)' : ':checked';
    const expected = checked ? ':checked' : ':not(:checked)';
    await eventually(() => cdp.evaluate(`(() => {
      const box = document.querySelector('${general}${toggle}:enabled');
      if (!box) return false;
      box.click();
      return true;
    })()`, panel, true), 'General scope toggle');
    await eventually(
      () => cdp.evaluate(`!!document.querySelector('${general}${expected}:enabled')`, panel),
      'General scope saved',
    );
  };
  await setGeneral(false);
  assert.equal(await selected(), first);
  // A new Host import cannot be fixed by approving the build again.
  const backend = join(project, 'backend.wasm');
  await writeFile(backend, '(component (import "missing-host-function" (func)))');
  await writeFile(join(project, 'manifest.toml'), manifest +
    '[[components]]\nid="backend"\nkind="runtime"\ntarget="rintawa.runtime.wasm-component@1"\nentry="backend.wasm"\n');
  await click('Hub');
  await eventually(() => cdp.evaluate('!!document.querySelector(".hub-root")', panel), 'Studio Hub tab');
  await click('Rebuild');
  await cdp.waitText('Core rejected this build in General', panel);
  const rejection = () => cdp.evaluate(`(() => {
    const notice = document.querySelector('.build-rejection');
    const digest = notice?.querySelector('code')?.title;
    return {
      digest,
      alerts: document.querySelectorAll('.build-rejection [role="alert"]').length,
      versions: [...document.querySelectorAll('.studio main header code')].filter(code => code.title === digest).length,
    };
  })()`, panel);
  const rejected = await rejection();
  assert.match(rejected.digest, /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(rejected.digest, first);
  assert.deepEqual(rejected, { digest: rejected.digest, alerts: 1, versions: 1 });
  await click('Testing');
  await cdp.waitText('Disconnect folder', panel);
  assert.deepEqual(await rejection(), rejected);
  const startup = '.studio main input.manage-switch:not(.watch)';
  for (const checked of [false, true]) {
    await eventually(() => cdp.evaluate(`(() => {
      const box = document.querySelector('${startup}:enabled');
      if (!box || box.checked === ${checked}) return false;
      box.click();
      return true;
    })()`, panel, true), 'startup preference ready after rejection');
    await eventually(
      async () => (await readFile(profile, 'utf8')).includes(`"startup":${checked}`) &&
        await cdp.evaluate(`document.querySelector('${startup}:enabled')?.checked === ${checked}`, panel),
      'startup preference saved as ' + checked + ' after rejection',
    );
    assert.deepEqual(await rejection(), rejected);
  }
  assert.equal(await selected(), first);
  await checkWorlds(first);
  assert.match(log, /missing-host-function/);
  assert.equal(await cdp.evaluate('!!document.querySelector(".update-consent")'), false);
  await openProbe();
  await cdp.waitText('first', await eventually(async () => (await cdp.panelContexts('.probe'))[0], 'preserved build'));
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio after rejection');
  await cdp.waitText('Build not applied', panel);
  await setGeneral(true);
  await rm(backend);
  await writeFile(join(project, 'manifest.toml'), manifest);
  await writeFile(entry, '<div class="probe">second</div><script type="module" src="./main.js"></script>');
  // Batch builds must leave even followed instances untouched until approval.
  await click('Rebuild all and restart');
  await cdp.waitText('Review updates');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".selection-group").length'), 3);
  await cdp.click('Cancel');
  await cdp.waitText('Review builds', panel);
  assert.equal(await selected(), first);
  await checkWorlds(first);
  // A valid World update must not stop or save before an incompatible General update is detected.
  const missingImport = 'studio-batch-missing-host-function';
  await writeFile(join(hostProject, 'backend.wasm'), `(component (import "${missingImport}" (func)))`);
  await writeFile(join(hostProject, 'manifest.toml'), hostManifest +
    '[[components]]\nid="backend"\nkind="runtime"\ntarget="rintawa.runtime.wasm-component@1"\nentry="backend.wasm"\n');
  await click('Add project');
  await cdp.setInput('.folder', hostProject, panel);
  await click('Find packages');
  await cdp.click('Trust and build', panel);
  await eventually(() => cdp.evaluate(`document.querySelector('.studio main h2')?.textContent === 'Host Preflight' &&
    document.querySelector('.studio main section header strong')?.textContent === 'Ready for review'`, panel),
    'Host-only project built and selected');
  const activeWorld = worlds[0];
  const worldState = () => cdp.worldCalls.findLast(call => call.ok && call.method === 'world-sessions.list-worlds')
    ?.value.find(world => world.worldId === activeWorld);
  const openWorld = async () => {
    await cdp.click('Worlds');
    const node = `button[data-id="${activeWorld}"]`;
    const frame = await eventually(async () => (await cdp.panelContexts(node))[0], 'fixture World in Home');
    await cdp.evaluate(`document.querySelector(${JSON.stringify(node)}).click()`, frame, true);
  };
  await openWorld();
  await eventually(() => worldState()?.active && worldState()?.pendingActive === null, 'fixture World running');
  await cdp.click('Worlds');
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio with a running World');
  await click('Rebuild all and restart');
  await cdp.waitText('Review updates');
  const selectedDigests = scope => cdp.evaluate(`
    [...document.querySelector('.selection-group > strong[title="${scope}"]').parentElement.querySelectorAll('.permission-artifact code')]
      .map(code => code.title)`);
  const worldBuilds = await selectedDigests('world:' + activeWorld);
  assert.equal(worldBuilds.length, 2);
  assert.equal(worldBuilds[0], first);
  assert.notEqual(worldBuilds[1], first);
  const hostBuilds = await selectedDigests('host');
  assert.equal(hostBuilds.length, 4);
  assert.ok(hostBuilds.includes(hostBefore));
  assert.ok(hostBuilds.includes(worldBuilds[1]));
  const rejectedDigest = hostBuilds[hostBuilds.indexOf(hostBefore) + 1];
  assert.match(rejectedDigest, /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(rejectedDigest, hostBefore);
  const files = [profile, ...worlds.map(id => join(home, 'worlds', id, 'composition.toml'))];
  const snapshot = () => Promise.all(files.map(path => readFile(path)));
  const before = await snapshot();
  const commands = cdp.worldCommands.length;
  const logStart = log.length;
  await cdp.evaluate('document.querySelector("dialog:modal footer .primary:enabled").click()', undefined, true);
  const failedVerification = 'Could not verify the General updates. Nothing was changed.';
  await cdp.waitText(failedVerification);
  assert.equal(await cdp.evaluate(`[...document.querySelectorAll('dialog:modal [role="alert"]')]
    .filter(alert => alert.textContent.trim() === ${JSON.stringify(failedVerification)}).length`), 1);
  if (process.env.HUB_SCREENSHOTS)
    await writeFile(join(process.env.HUB_SCREENSHOTS, 'studio-preflight.png'),
      Buffer.from((await cdp.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await eventually(
    () => log.slice(logStart).split('\n').some(line => line.includes(rejectedDigest) && line.includes(missingImport)),
    'Host preflight rejected the staged import',
  );
  assert.deepEqual(await snapshot(), before);
  await cdp.click('Close');
  const reads = cdp.worldCalls.length;
  await eventually(() => cdp.worldCalls.slice(reads).some(call => call.ok && call.method === 'world-sessions.list-worlds'),
    'fresh World lifecycle after failed verification');
  assert.equal(worldState()?.active, true);
  assert.equal(worldState()?.pendingActive, null);
  assert.equal(cdp.worldCommands.slice(commands).some(call => call.method === 'world-sessions.set-active'), false);
  assert.equal(host.exitCode, null);
  console.log('Studio batch rejected an incompatible General build before changing profiles or stopping an active World');
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio after failed verification');
  const hostProjectButton = JSON.stringify(`.studio .project[title=${JSON.stringify(hostProject)}]`);
  await cdp.evaluate(`document.querySelector(${hostProjectButton}).click()`, panel, true);
  await eventually(() => cdp.evaluate('document.querySelector(".studio main h2")?.textContent === "Host Preflight"', panel),
    'selected Host-only project');
  await click('Disconnect folder');
  await eventually(() => cdp.evaluate(`!document.querySelector(${hostProjectButton})`, panel), 'Host-only project disconnected');
  await openWorld();
  await cdp.waitText('Stop World');
  await cdp.click('Stop World');
  await eventually(() => worldState()?.active === false && worldState()?.pendingActive === null, 'fixture World stopped');
  await cdp.click('Worlds');
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio after fixture cleanup');
  // A manual build needing consent opens review without a second click.
  // Declining leaves the old build active and review remains available.
  await writeFile(join(project, 'manifest.toml'),
    manifest.replace('"background-task"', '"background-task","asset-read"'));
  await click('Rebuild');
  await cdp.waitText('Review updates');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".selection-group").length'), 3);
  await cdp.click('Cancel');
  await cdp.waitText('Review builds', panel);
  assert.equal(await selected(), first);
  await checkWorlds(first);
  await writeFile(join(project, 'manifest.toml'), manifest);
  await click('Rebuild');
  const changed = async (before) =>
    eventually(
      async () => {
        const digest = await selected();
        return digest !== before && digest;
      },
      'updated selection',
      10000,
    );
  const second = await changed(first);
  await checkWorlds(second);
  await waitSelected();
  assert.equal((await rejection()).alerts, 0);
  // A selected build can still have a pending status update. Click once the
  // current frame offers Apply for the exact build selected above.
  await eventually(() => cdp.evaluate(`(() => {
    const apply = document.querySelector('[data-destination="host"] .apply:enabled');
    if (!apply || !document.querySelector('.studio main code[title="${second}"]')) return false;
    apply.click();
    return true;
  })()`, panel, true), 'General can follow the rebuilt package');
  await eventually(
    () => cdp.evaluate('!!document.querySelector(\'[data-destination="host"] small\')', panel),
    'General link restored for manual override check',
  );
  await openProbe();
  const secondView = await eventually(async () => (await cdp.panelContexts('.probe')).find(
    (candidate) => candidate.id !== firstView.id || candidate.sessionId !== firstView.sessionId,
  ), 'replacement view');
  await cdp.waitText('second', secondView);
  assert.equal(host.exitCode, null);
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio after opening the rebuilt view');
  await eventually(() => cdp.evaluate(`(() => {
    const watch = document.querySelector(".watch:enabled");
    if (!watch) return false;
    watch.click();
    return true;
  })()`, panel), 'watch control ready');
  await eventually(async () => (await readFile(profile, 'utf8')).includes('"watch":true'), 'watch');
  await writeFile(join(project, 'manifest.toml'), 'invalid');
  await cdp.waitText('Check build', panel);
  await eventually(() => cdp.evaluate('document.querySelector(".build-details pre")?.textContent.includes("manifest")', panel), 'compiler details');
  assert.equal(await selected(), second);
  await writeFile(join(project, 'manifest.toml'), manifest);
  await writeFile(entry, '<div class="probe">third</div><script type="module" src="./main.js"></script>');
  const third = await changed(second);
  await checkWorlds(third);
  await waitSelected();
  console.log('Studio rebuilt and selected three builds across General and two Worlds');
  // Check reflow as the effective viewport width decreases.
  for (const width of [1360, 900, 520, 360, 280]) {
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width, height: 860, deviceScaleFactor: 1, mobile: false,
    });
    await eventually(async () => {
      const current = (await cdp.panelContexts('.studio'))[0];
      if (!current) return false;
      return cdp.evaluate(`(() => {
      const studio = document.querySelector('.studio');
      if (!studio || studio.clientWidth > ${width}) return false;
      const nodes = [document.documentElement, studio, ...studio.querySelectorAll('aside, nav, main, .destinations')];
      return nodes.every(node => node.scrollWidth <= node.clientWidth + 1);
    })()`, current).catch(() => false);
    }, 'Studio fits ' + width);
  }
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: 1360, height: 860, deviceScaleFactor: 1, mobile: false,
  });
  await waitSelected();
  console.log('Studio fits viewports from 280px to 1360px');
  if (process.env.STUDIO_SCREENSHOT)
    await writeFile(
      process.env.STUDIO_SCREENSHOT,
      Buffer.from((await cdp.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
    );
  await click('Hub');
  await cdp.setInput('.hub-root', root, panel);
  await cdp.setInput('.hub-id', 'example/probe', panel);
  await click('Open or create');
  await cdp.waitText('Display name', panel);
  await cdp.setInput('[name=summary]', 'Test build', panel);
  await cdp.setInput('[name=license]', 'MIT', panel);
  await click('Check and save locally');
  await cdp.waitText('Card verified', panel);
  assert.equal(JSON.parse(await readFile(join(root, 'items/example/probe/hub.json'), 'utf8')).package.digest, third);
  await cdp.setInput('[name=summary]', 'Updated summary', panel);
  await click('Check and save locally');
  await eventually(
    async () =>
      JSON.parse(await readFile(join(root, 'items/example/probe/hub.json'), 'utf8')).summary === 'Updated summary',
    'edit listing',
  );
  await cdp.manageSection('Packages');
  const pm = await eventually(async () => (await cdp.panelContexts('.packages'))[0], 'Packages');
  await cdp.waitText('Probe', pm);
  await eventually(
    () =>
      cdp.evaluate(
        `(()=>{
    const rows=[...document.querySelectorAll('[data-package-key="package:example.probe"]')];
    const digests=rows[0]?.dataset.archiveDigests.split(' ')??[];
    return rows.length===1&&digests.includes('${third}')&&digests.includes('${second}');
  })()`,
        pm,
      ),
    'same-ID builds grouped in Packages',
  );
  await cdp.evaluate(`document.querySelector('[data-package-key="package:example.probe"]').click()`, pm);
  await eventually(() => cdp.evaluate(`(() => {
    const details = document.querySelector('.package-details > details');
    if (!details) return false;
    details.open = true;
    return true;
  })()`, pm), 'package details open');
  await cdp.waitText('Local build', pm);
  // Dialogs inside a nested Manage slot use the application viewport.
  await cdp.waitViewportDialog(pm, 1360, 860);
  await cdp.click('Close dialog', pm);
  await cdp.manageSection('Storage');
  const storage = await eventually(async () => (await cdp.panelContexts('.storage'))[0], 'Storage');
  await cdp.click('Review cleanup', storage);
  await cdp.waitViewportDialog(storage, 1360, 860);
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: 360, height: 745, deviceScaleFactor: 1, mobile: false,
  });
  await cdp.waitViewportDialog(storage, 360, 745);
  await cdp.click('Cancel', storage);
  await eventually(() => cdp.evaluate('!document.querySelector("iframe:popover-open")'), 'panel restored');
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: 1360, height: 860, deviceScaleFactor: 1, mobile: false,
  });
  await openProbe();
  const probe = await eventually(async () => (await cdp.panelContexts('.probe'))[0], 'Probe');
  await cdp.waitText('third', probe);
  // Startup applies a build without opening the development panel.
  chrome.kill();
  chrome = null;
  const stop = once(host, 'exit');
  host.kill('SIGINT');
  await stop;
  await writeFile(entry, 'fourth');
  host = start();
  cdp = null;
  const fourth = await changed(third);
  await checkWorlds(fourth);
  await writeFile(
    join(project, 'manifest.toml'),
    manifest.replace('"background-task"', '"background-task","asset-read"'),
  );
  const expected = join(root, 'additional.rtw');
  execFileSync(process.env.RTW_BINARY, ['build', project, '--out', expected]);
  const hash = createHash('sha256')
    .update(await readFile(expected))
    .digest('hex');
  await eventually(
    () =>
      access(join(home, 'artifacts/sha256', hash + '.rtw')).then(
        () => true,
        () => false,
      ),
    'new permissions reached the library',
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(await selected(), fourth);
  // Simulate an external selection. A subsequent startup must not take it back.
  const stopAgain = once(host, 'exit');
  host.kill('SIGINT');
  await stopAgain;
  cli('install', join(root, 'items/example/probe/package.rtw'));
  assert.equal(await selected(), third);
  await writeFile(join(project, 'manifest.toml'), manifest);
  await writeFile(entry, 'another version');
  const other = join(root, 'other.rtw');
  execFileSync(process.env.RTW_BINARY, ['build', project, '--out', other]);
  const otherHash = createHash('sha256')
    .update(await readFile(other))
    .digest('hex');
  host = start();
  log = '';
  for (const stream of [host.stdout, host.stderr]) stream.on('data', (part) => (log += part));
  await eventually(
    () =>
      access(join(home, 'artifacts/sha256', otherHash + '.rtw')).then(
        () => true,
        () => false,
      ),
    'build after external selection',
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(await selected(), third);
  await checkWorlds('sha256:' + otherHash);
  // A preserved external choice is a per-target action, never an empty batch.
  const restarted = await eventually(() => /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1], 'restart');
  ({chrome, cdp} = await openBrowser(await mkdtemp(join(root, 'restart-'))));
  cdp.rootFrame = (await cdp.call('Page.navigate', {url:restarted})).frameId;
  await cdp.waitShell();
  await cdp.manageSection('Studio');
  panel = await eventually(async () => (await cdp.panelContexts('.studio'))[0], 'Studio after override');
  await cdp.waitText('Manual selection preserved', panel);
  assert.equal(await cdp.evaluate('!!document.querySelector(".review-batch")', panel), false);
  console.log('Studio smoke passed');
} catch (error) {
  console.error(root, redact(log.slice(-1800)), await cdp?.body(), await cdp?.body(panel).catch(() => ''));
  throw error;
} finally {
  chrome?.kill();
  host.kill('SIGINT');
}
