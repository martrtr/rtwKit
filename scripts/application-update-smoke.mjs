// Exercise the public feed through Packages with a disposable, older signed-build policy.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eventually, pause } from './browser-driver.mjs';
import { installDesktop, openBrowser } from './launcher-fixture.mjs';

const root = await mkdtemp(join(tmpdir(), 'rtw-update-'));
const policy = file => JSON.parse(execFileSync(file, ['--build-info'], { timeout: 10000 }))[1];
let supervisor, chrome, cdp, panel;

try {
  const { core, launcher, home, cli, runtime, manager, grant } = await installDesktop(root);
  const before = policy(core);
  assert.deepEqual(policy(launcher), before);
  assert(before, 'Expected a self-managed build');
  cli(...grant);
  cli('grant-runtime', manager, 'backend', 'http-request');

  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  server.close();
  await once(server, 'close');
  await appendFile(join(home, 'profiles/baseline.toml'), `
[[preferences]]
scope-id = "host"
instance-id = "${runtime}"
component-id = "runtime"
key = "rintawa.web.port.v1"
value = "${port}"
`);
  const url = 'http://127.0.0.1:' + port + '/';
  const ready = async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      await response.body?.cancel();
      return response.ok;
    } catch { return false; }
  };
  const original = await stat(launcher);
  supervisor = spawn(launcher, ['--home', home, '--entry', 'headless'], {
    stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, RUST_LOG: 'warn' },
  });
  await eventually(ready, 'Web Runtime', 90000);
  ({ chrome, cdp } = await openBrowser(root));
  await cdp.call('Page.navigate', { url });
  await cdp.waitShell();
  await eventually(() => cdp.evaluate('!!document.querySelector(".update-indicator")'), 'published release', 45000);
  await cdp.click('Rintawa update');
  panel = await eventually(async () => (await cdp.panelContexts('.release-panel'))[0], 'update dialog');
  const commit = await eventually(() => cdp.evaluate("document.querySelector('.release-sha.recent')?.title", panel), 'offered SHA');
  console.log('Installing', before.identity.platform, commit);
  await cdp.click('Update Now', panel);
  await eventually(async () => {
    const failed = await cdp.evaluate("document.querySelector('.release-status.failed')?.textContent", panel).catch(() => null);
    if (failed) throw Error(failed);
    await pause(400);
    const current = await stat(launcher).catch(() => null);
    return current && (current.ino !== original.ino || current.size !== original.size) && await ready();
  }, 'download, replacement and restart', 300000);
  const after = policy(core);
  assert.deepEqual(policy(launcher), after);
  assert.deepEqual(after.key, before.key);
  assert.equal(after.identity.commit, commit);
  assert(after.identity.build > before.identity.build);
  await cdp.call('Page.navigate', { url: 'about:blank' });
  await cdp.call('Page.navigate', { url });
  await cdp.waitShell();
  await cdp.click('Launch and exit');
  await cdp.click('Quit Rintawa');
  await eventually(async () => !await ready(), 'shutdown', 30000);
  console.log('PASS public update and restart', after.identity);
} catch (error) {
  if (panel) console.error(await cdp.body(panel).catch(() => 'Panel closed'));
  throw error;
} finally {
  cdp?.socket.close();
  chrome?.kill();
  if (supervisor && supervisor.exitCode === null) supervisor.kill();
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
}
