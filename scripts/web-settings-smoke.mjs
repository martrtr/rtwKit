// Disposable browser sessions exercise loopback rebind and private URL rotation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installDesktop, openBrowser } from './launcher-fixture.mjs';
import { eventually, redact } from './browser-driver.mjs';

const root = await mkdtemp(join(tmpdir(), 'rtwkit-web-settings-'));
const { core, home, install } = await installDesktop(root);
install('settings-ui', { settings: ['background-task'], appearance: ['background-task'] });
const profile = join(home, 'profiles/baseline.toml');
async function listen(port = 0) {
  const listener = createServer().listen(port, '127.0.0.1');
  await once(listener, 'listening');
  return listener;
}

function processHost() {
  const host = spawn(core, ['--home', home, 'run'], { env: { ...process.env, RUST_LOG: 'info' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const stream of [host.stdout, host.stderr]) stream.on('data', part => log += part);
  return {
    host,
    ready: () => eventually(() => /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1], 'Host listener', 30000),
    log: () => redact(log).slice(-1200),
  };
}

async function handshake(cdp, token) {
  return cdp.evaluate(`new Promise((resolve,reject) => {
    const client = new WebSocket('ws://' + location.host + '/bridge');
    const timer = setTimeout(() => { client.close(); reject(Error('Handshake timeout')); }, 4000);
    client.onopen = () => client.send(JSON.stringify({ v: 1, type: 'auth', token: ${JSON.stringify(token)} }));
    client.onerror = () => { clearTimeout(timer); reject(Error('WebSocket could not connect')); };
    client.onmessage = event => {
      clearTimeout(timer);
      resolve(JSON.parse(event.data).type);
      client.close();
    };
  })`);
}

const occupied = await listen();
const occupiedPort = occupied.address().port;
const free = await listen();
const freePort = free.address().port;
await new Promise(resolve => free.close(resolve));
let running = processHost();
let chrome, cdp, restartBlocker;
try {
  const originalUrl = await running.ready();
  const originalPort = Number(new URL(originalUrl).port);
  ({ chrome, cdp } = await openBrowser(root));
  cdp.rootFrame = (await cdp.call('Page.navigate', { url: originalUrl })).frameId;
  await cdp.waitShell();
  const oldToken = await cdp.evaluate('sessionStorage.getItem("rintawa.session")');

  await cdp.createEmptyWorld('Web settings test');
  await cdp.click('Start World');
  await cdp.click('Home');

  async function assertActiveWorld() {
    await eventually(async () => {
      const [panel] = await cdp.panelContexts('.home-content');
      return panel && await cdp.evaluate(
        '[...document.querySelectorAll(".world-card")].some(card=>card.innerText.includes("Web settings test") && card.querySelector(".world-state.online"))',
        panel,
      ).catch(() => false);
    }, 'test World remains active');
  }

  await assertActiveWorld();

  async function settings() {
    await cdp.openSettingsSection('Web UI', 'general');
    return eventually(async () => (await cdp.panelContexts('#web-port'))[0], 'Web UI settings');
  }

  const controls = await settings();
  assert.equal(await cdp.evaluate('document.querySelector("#web-port").value', controls), '44719');
  assert.equal(await cdp.evaluate('document.querySelector("#web-auto-port").checked', controls), true);
  assert.equal(await cdp.evaluate('document.querySelector(".web-current-address output").textContent', controls), originalUrl);
  await cdp.setInput('#web-port', String(occupiedPort), controls);
  await cdp.evaluate('document.querySelector("#web-auto-port").click()', controls, true);
  await cdp.click('Apply', controls);
  await cdp.waitText('The port is unavailable.', controls);
  assert.equal(await cdp.evaluate('location.port'), String(originalPort));
  assert.equal(await handshake(cdp, ''), 'ready');
  assert.doesNotMatch(await readFile(profile, 'utf8'), /rintawa\.web\.settings\.v1/);

  await cdp.evaluate('document.querySelector("#web-auto-port").click()', controls, true);
  await cdp.click('Apply', controls);
  const fallbackPort = await eventually(async () => {
    const current = await cdp.evaluate('location.port').catch(() => '');
    return current && current !== String(originalPort) && Number(current);
  }, 'available fallback port');
  assert.notEqual(fallbackPort, occupiedPort);
  await cdp.waitShell();
  await assertActiveWorld();
  const fallbackControls = await settings();
  assert.equal(await cdp.evaluate('document.querySelector("#web-port").value', fallbackControls), String(occupiedPort));
  await cdp.evaluate('document.querySelector("#web-auto-port").click()', fallbackControls, true);
  await cdp.click('Apply', fallbackControls);
  await cdp.waitText('The port is unavailable.', fallbackControls);
  assert.equal(await cdp.evaluate('location.port'), String(fallbackPort));
  await cdp.evaluate('document.querySelector("#web-auto-port").click()', fallbackControls, true);

  await cdp.setInput('#web-port', String(freePort), fallbackControls);
  await cdp.evaluate('document.querySelector(".web-private-url input").click()', fallbackControls, true);
  await cdp.click('Apply', fallbackControls);
  await eventually(async () => await cdp.evaluate('location.port').catch(() => '') === String(freePort), 'new address');
  await cdp.waitShell();
  await eventually(() => cdp.evaluate('!location.hash'), 'bootstrap removed from address bar');
  assert.equal(await handshake(cdp, ''), 'denied');
  assert.equal(await handshake(cdp, oldToken), 'denied');
  await assert.rejects(fetch(originalUrl));
  assert.equal(running.host.exitCode, null);
  await assertActiveWorld();

  const privateControls = await settings();
  assert.equal(await cdp.evaluate('document.querySelector(".web-private-url input").checked', privateControls), true);
  assert.equal(await cdp.evaluate('document.querySelector("#web-port").value', privateControls), String(freePort));
  await cdp.evaluate('window.privateDocument = true');
  await cdp.evaluate('document.querySelector(".web-private-url input").click()', privateControls, true);
  await cdp.click('Apply', privateControls);
  await eventually(() => cdp.evaluate('!window.privateDocument && !location.hash').catch(() => false), 'same-port reload');
  await cdp.waitShell();
  assert.equal(await handshake(cdp, ''), 'ready');

  await cdp.call('Page.navigate', { url: 'about:blank' });
  await eventually(() => cdp.evaluate('location.href === "about:blank"').catch(() => false), 'disconnected browser');
  const stopped = once(running.host, 'exit');
  running.host.kill('SIGINT');
  await stopped;
  restartBlocker = await listen(freePort);
  running = processHost();
  const fallbackAfterRestart = await running.ready();
  assert.notEqual(new URL(fallbackAfterRestart).port, String(freePort));
  const stoppedAgain = once(running.host, 'exit');
  running.host.kill('SIGINT');
  await stoppedAgain;
  await new Promise(resolve => restartBlocker.close(resolve));
  restartBlocker = undefined;

  running = processHost();
  const restarted = await running.ready();
  assert.equal(restarted, `http://127.0.0.1:${freePort}/`);
  cdp.rootFrame = (await cdp.call('Page.navigate', { url: restarted })).frameId;
  await cdp.waitShell();
  assert.equal(await handshake(cdp, ''), 'ready');

  console.log('Web UI settings smoke passed. 44719 by default, optional port fallback and retry on restart, current World and private access verified.');
} catch (error) {
  const controls = cdp && (await cdp.panelContexts('.web-settings').catch(() => []))[0];
  if (controls) console.error(redact((await cdp.body(controls).catch(() => '')).slice(0, 500)));
  console.error(redact((await cdp?.body().catch(() => '') ?? '').slice(0, 400)));
  console.error(root, running.log());
  throw error;
} finally {
  occupied.close();
  restartBlocker?.close();
  cdp?.socket.close();
  chrome?.kill();
  running.host.kill('SIGINT');
}
