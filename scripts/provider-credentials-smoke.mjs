// Real Host/WASM/browser provider credential flow. Synthetic credentials only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CDP, eventually, pause, redact } from './browser-driver.mjs';
const core = process.env.RINTAWA_BINARY, artifacts = process.env.RTWKIT_SMOKE_ARTIFACTS;
if (!core || !artifacts) throw Error('Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
const root = await mkdtemp(join(tmpdir(), 'rtwkit-provider-keys-')), home = join(root, 'home'), checks = [];
let host, chrome, cdp, hostOutput = '', authorized = 0, plain = 0, optionalAuthenticated = 0;
const first = 'synthetic-first-a82f', second = 'synthetic-second-b91c', rotated = 'synthetic-rotated-f29d', replacement = 'synthetic-replacement-f29d';
let expected = first; const inventoryRequests = [];
const server = createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  inventoryRequests.push({method: request.method, url: request.url, authenticated: request.headers.authorization === `Bearer ${expected}`});
  if (request.url === '/public/models') {
    if (request.headers.authorization === undefined) plain++;
    else if (request.headers.authorization === `Bearer ${expected}`) optionalAuthenticated++;
    else {response.writeHead(401); response.end('{}'); return;}
    response.end('{"data":[{"id":"synthetic-model"}]}'); return;
  }
  if (request.headers.authorization !== `Bearer ${expected}`) { response.writeHead(401); response.end('{}'); return; }
  authorized++; response.end('{"data":[{"id":"synthetic-model"}]}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const cli = (...args) => { const result = spawnSync(core, ['--home', home, ...args], {encoding: 'utf8'}); assert.equal(result.status, 0, redact(result.stderr)); return result.stdout; };
const install = (slug, permissions) => {
  const id = /^instance = (.+)$/m.exec(cli('install', join(artifacts, `${slug}.rtw`)))[1];
  for (const [component, grants] of Object.entries(permissions)) for (const grant of grants) cli('grant-runtime', id, component, grant);
  return id;
};
const start = async () => {
  let output = ''; host = spawn(core, ['--home', home, 'run'], {env: {...process.env, RUST_LOG: 'info'}, stdio: ['ignore', 'pipe', 'pipe']});
  for (const stream of [host.stdout, host.stderr]) stream.on('data', bytes => { output += bytes; hostOutput += bytes; });
  return eventually(() => { if (host.exitCode !== null) throw Error('Host exited'); return /http:\/\/127\.0\.0\.1:\d+\/shell\/[^\s\x1b]+/.exec(output)?.[0]; }, 'Host launch', 30000);
};
const stop = async () => { if (host && host.exitCode === null) { host.kill('SIGINT'); await Promise.race([new Promise(resolve => host.once('exit', resolve)), pause(10000)]); if (host.exitCode === null) host.kill('SIGKILL'); assert.equal(host.exitCode, 0); } };
const open = async () => { await cdp.openSettingsSection('Ai Provider'); return eventually(async () => (await cdp.panelContexts('.ai-settings'))[0], 'AI settings'); };
const action = async (name, frame) => {
  const selector = `button[aria-label="${name}"]`;
  await eventually(() => cdp.evaluate(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`, frame), name);
  await cdp.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`, frame);
};
const closeKeys = async frame => {
  await eventually(() => cdp.evaluate(`[...document.querySelectorAll('.ai-key-popup dialog button')].some(button => button.textContent === 'Add new key' && !button.disabled)`, frame), 'key popup ready');
  await cdp.evaluate(`document.querySelector('.ai-key-popup dialog header button').click()`, frame);
  await eventually(() => cdp.evaluate('!document.querySelector(".ai-key-popup dialog").open', frame), 'key popup closed');
};
const edit = async frame => { await cdp.click('Edit', frame); await eventually(() => cdp.evaluate('!!document.querySelector("#ai-api-key")', frame), 'credential input'); };
try {
  cli('secret-backend', 'local-file');
  install('web-runtime', {runtime: ['background-task', 'loopback-listen']});
  install('web-ui', {shell: ['background-task', 'world-session-read', 'world-session-write', 'runtime-policy-write'], home: ['background-task', 'world-session-read']});
  install('settings-ui', {settings: ['background-task'], appearance: ['background-task']});
  const owner = install('ai-provider', {backend: ['background-task', 'http-request', 'published-preference-read', 'published-preference-write'], settings: ['background-task', 'secret-prompt']});
  cli('grant-http-origin', owner, 'backend', origin);
  let launch = await start();
  chrome = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${join(root, 'chromium')}`, 'about:blank'], {stdio: ['ignore', 'ignore', 'ignore']});
  const port = await eventually(async () => { try { return (await readFile(join(root, 'chromium/DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { return null; } }, 'debugger');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); cdp = await CDP.connect(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await cdp.call('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
  for (const method of ['Runtime.enable', 'Page.enable', 'Log.enable', 'Network.enable']) await cdp.call(method);
  await cdp.call('Emulation.setDeviceMetricsOverride', {width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false});
  await cdp.call('Page.addScriptToEvaluateOnNewDocument', {source: `{
    const Native = WebSocket; window.__credentialTrace = [];
    window.WebSocket = class extends Native { constructor(...args) { super(...args); const requests = new Map();
      this.addEventListener('message', event => { const v = JSON.parse(event.data); const method = requests.get(v.id); if (method) {window.__credentialTrace.push({method, ok:v.ok, error:v.error, status:v.value?.status, code:v.value?.code}); requests.delete(v.id);} });
      const send = this.send; this.send = text => {const v=JSON.parse(text); if(v.method?.startsWith('credentials.')) {requests.set(v.id, v.method); window.__credentialTrace.push({method:v.method, action:v.args?.credential?.action});} return send.call(this,text);};
    }};
  }`});
  cdp.rootFrame = (await cdp.call('Page.navigate', {url: launch})).frameId; await cdp.waitShell();
  let frame = await open();
  await cdp.click('Add provider', frame); await cdp.click('Ollama', frame);
  await cdp.waitText('Allow key access…', frame);
  await cdp.click('Allow key access…', frame);await cdp.waitText('Allow selected');await cdp.click('Allow selected');
  await eventually(()=>cdp.evaluate('![...document.querySelectorAll("button")].some(b=>b.textContent==="Allow key access…")',frame),'credential permission notification refreshes key field');
  checks.push('An existing secret-prompt grant does not authorize inline CRUD; explicit credential-manage approval enables it live.');

  await cdp.setInput('#ai-label', 'OpenAI', frame); await cdp.setInput('#ai-url', `${origin}/openai/v1`, frame);
  assert.equal(await cdp.evaluate('document.querySelector("#ai-api-key").type', frame), 'password');
  assert.equal(await cdp.evaluate('document.querySelector("#ai-auth")', frame), null);
  await eventually(() => cdp.evaluate('!document.querySelector("#ai-api-key").disabled', frame), 'optional key input ready');
  await cdp.setInput('#ai-api-key', first, frame); await cdp.waitText('Models loaded', frame);
  assert.deepEqual(await cdp.evaluate('[...document.querySelector("#ai-model-choice").options].slice(1).map(option => option.value)', frame), ['synthetic-model']);
  assert.equal(await cdp.evaluate('document.querySelector("#ai-model").value', frame), '');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".ai-connections article").length', frame), 0);
  assert.ok(!cli('secret-list').includes('OpenAI'), 'discovery does not persist a draft key');
  assert.ok(!(await readFile(join(home, 'profiles/baseline.toml'), 'utf8')).includes(first));
  const discovered = inventoryRequests.filter(request => request.authenticated);
  assert.ok(discovered.length > 0); assert.ok(discovered.every(request => request.method === 'GET' && request.url === '/openai/v1/models'));
  const beforeInvalidKey = inventoryRequests.length;
  await cdp.setInput('#ai-api-key', ' ' + first, frame); await cdp.waitText('Invalid API key', frame);
  assert.equal(inventoryRequests.length, beforeInvalidKey, 'invalid key is rejected before HTTP');
  await cdp.setInput('#ai-api-key', 'synthetic-wrong', frame); await cdp.waitText('Authentication failed', frame);
  assert.equal(await cdp.evaluate('document.querySelector("#ai-model-choice").options.length', frame), 1, 'old model choices are cleared when credentials change');
  await cdp.setInput('#ai-api-key', first, frame); await cdp.waitText('Models loaded', frame);
  const beforeModelChoice = inventoryRequests.length;
  await cdp.evaluate('(()=>{const select=document.querySelector("#ai-model-choice");select.value="synthetic-model";select.dispatchEvent(new Event("change",{bubbles:true}));})()', frame);
  await pause(600); assert.equal(inventoryRequests.length, beforeModelChoice, 'choosing a model does not restart discovery');
  checks.push('A Groq-style draft URL and typed key discover models before Save, without a Model ID or credential persistence.');
  await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame);
  await eventually(() => authorized > 0, 'backend uses inline credential');
  checks.push('Inline entry creates a provider and binds its named credential without Secrets modal or secret-manage.');
  await edit(frame); await cdp.click('Use an existing key', frame); await cdp.waitText('••••••a82f', frame);
  assert.equal(await cdp.evaluate('document.querySelector(".ai-key-popup dialog").matches(":modal")', frame), true);
  assert.equal(await cdp.evaluate('document.querySelector(".ai-key-popup dialog header h2").textContent', frame), 'API key');
  assert.equal(await cdp.evaluate('document.querySelector(".ai-key-row [aria-label=Selected] svg") !== null', frame), true);
  assert.equal(await cdp.evaluate('document.querySelectorAll(".ai-key-row button.icon-button svg").length', frame), 2);
  await cdp.call('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27});
  await cdp.call('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27});
  await eventually(() => cdp.evaluate('!document.querySelector(".ai-key-popup dialog").open', frame), 'Escape closes key popup');
  assert.equal(await cdp.evaluate('document.querySelector(".ai-form").closest("dialog").open', frame), true);
  assert.equal(await cdp.evaluate('document.querySelector("#ai-label").value', frame), 'OpenAI');
  checks.push('Existing keys open in a separate API key modal with SVG action icons; Escape preserves the provider form.');
  expected = second; await cdp.setInput('#ai-api-key', second, frame); await cdp.waitText('Models loaded', frame); await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame);
  await edit(frame); await cdp.click('Use an existing key', frame); await cdp.waitText('OpenAI 2', frame); await cdp.waitText('••••••b91c', frame);
  await cdp.click('Add new key', frame); await cdp.setInput('#ai-key-name', 'OpenAI — Work', frame); await cdp.setInput('#ai-key-value', rotated, frame); await cdp.click('Save key', frame); await cdp.waitText('OpenAI — Work', frame);
  await closeKeys(frame); expected = rotated; await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame);
  checks.push('Existing keys show masked suffixes; numbering and custom-named creation work.');
  await edit(frame); await cdp.click('Use an existing key', frame);
  await action('Edit OpenAI — Work', frame); await cdp.setInput('#ai-key-name', 'OpenAI — Personal', frame); await cdp.click('Save key', frame); await cdp.waitText('OpenAI — Personal', frame);
  await action('Delete OpenAI 2', frame); await cdp.evaluate(`[...document.querySelectorAll('[role=alert] button')].find(button => button.textContent === 'Delete key').click()`, frame); await eventually(() => cdp.evaluate(`!document.querySelector(${JSON.stringify('button[aria-label="Delete OpenAI 2"]')})`, frame), 'key deleted');
  const selectNamed = async name => {
    await eventually(() => cdp.evaluate(`[...document.querySelectorAll('.ai-key-select')].some(button => !button.disabled && button.querySelector('strong').textContent === ${JSON.stringify(name)})`, frame), `select ${name}`);
    await cdp.evaluate(`[...document.querySelectorAll('.ai-key-select')].find(button => button.querySelector('strong').textContent === ${JSON.stringify(name)}).click()`, frame);
    await closeKeys(frame);
  };
  await selectNamed('OpenAI'); expected = first; let before = authorized;
  await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame); await eventually(() => authorized > before, 'uses existing first key');
  await edit(frame); await cdp.click('Use an existing key', frame); await selectNamed('OpenAI — Personal'); expected = rotated; before = authorized;
  await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame); await eventually(() => authorized > before, 'uses existing personal key');
  await edit(frame); await cdp.click('Use an existing key', frame); await action('Edit OpenAI — Personal', frame);
  await cdp.setInput('#ai-key-value', replacement, frame); expected = replacement; before = authorized;
  await cdp.click('Save key', frame); await eventually(() => cdp.evaluate('!document.querySelector("#ai-key-value")', frame), 'replacement saved');
  await eventually(() => authorized > before, 'uses replacement key');
  await eventually(() => cdp.evaluate('!document.querySelector(".ai-key-field").textContent.includes("Loading saved keys")', frame), 'keys loaded');
  checks.push('Selecting existing keys changes the authenticated consumer; replacing the selected value takes effect live.');
  await cdp.evaluate(`document.querySelector('.ai-key-list').scrollIntoView({block: 'center'})`, frame);
  await cdp.call('Page.captureScreenshot', {format: 'png'}).then(result => writeFile(join(root, 'keys.png'), Buffer.from(result.data, 'base64')));
  await closeKeys(frame); await cdp.click('Cancel', frame);
  checks.push('Rename and confirmed deletion operate inside provider settings.');
  await cdp.click('Add provider', frame); await cdp.click('OpenAI-compatible', frame); await cdp.setInput('#ai-label', 'Other provider', frame); await cdp.setInput('#ai-url', `${origin}/v1`, frame); await cdp.click('Use an existing key', frame); await cdp.waitText('No saved keys for this provider.', frame);
  assert.ok(!(await cdp.body(frame)).includes('••••••f29d')); await closeKeys(frame); await cdp.click('Cancel', frame);
  await cdp.click('Add provider', frame); await cdp.click('Ollama', frame);
  await cdp.setInput('#ai-label', 'Optional key', frame); await cdp.setInput('#ai-url', `${origin}/public`, frame); await cdp.setInput('#ai-model', 'synthetic-model', frame);
  await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame); await eventually(() => plain > 0, 'empty key sends no Authorization');
  const editOptional = async () => {
    await cdp.evaluate(`[...[...document.querySelectorAll('.ai-connection')].find(row => row.querySelector('h3')?.textContent === 'Optional key').querySelectorAll('.ai-connection-actions button')].find(button => button.textContent === 'Edit').click()`, frame);
    await eventually(() => cdp.evaluate('!!document.querySelector("#ai-api-key") && !document.querySelector("#ai-api-key").disabled', frame), 'edit optional key');
  };
  await editOptional(); await cdp.setInput('#ai-api-key', replacement, frame);
  await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame); await eventually(() => optionalAuthenticated > 0, 'typing enables authentication for saved provider');
  await editOptional(); await cdp.click('Clear key', frame); const beforePlain = plain;
  await cdp.click('Save provider', frame); await cdp.waitText('Saved.', frame); await eventually(() => plain > beforePlain, 'clearing key disables authentication');
  await editOptional(); await cdp.click('Use an existing key', frame); await cdp.waitText('Optional key', frame);
  assert.equal(await cdp.evaluate('document.querySelectorAll(".ai-key-row").length', frame), 1);
  assert.equal(await cdp.evaluate('document.querySelector(".ai-key-select").getAttribute("aria-pressed")', frame), 'false');
  await closeKeys(frame); await cdp.click('Cancel', frame);
  checks.push('Ollama always shows an optional key field with no authentication selector; empty, entered and cleared keys select authentication automatically.');
  assert.ok(!(await cdp.evaluate('JSON.stringify({local:{...localStorage},session:{...sessionStorage}})')).includes(first));
  assert.ok(!hostOutput.includes(first) && !hostOutput.includes(second) && !hostOutput.includes(rotated) && !hostOutput.includes(replacement));
  checks.push('A different provider has no access to these keys; values are absent from browser storage and Host logs.');
  await stop(); launch = await start(); await cdp.call('Page.navigate', {url: launch}); await cdp.waitShell(); frame = await open();
  const count = authorized; await cdp.click('Check connection', frame); await eventually(() => authorized > count, 'restart uses selected credential');
  await edit(frame); await cdp.click('Use an existing key', frame); await cdp.waitText('OpenAI — Personal', frame); await cdp.waitText('••••••f29d', frame);
  checks.push('Names, selected key, credentials and authenticated requests survive Host restart.');
  console.log('Passed:', checks.length);
} finally {
  await writeFile(join(root, 'checks.json'), JSON.stringify({checks, errors: cdp?.errors, resourceFailures: cdp?.resourceFailures}, null, 2));
  await writeFile(join(root, 'host.log'), redact(hostOutput));
  if (cdp) { try { for (const frame of await cdp.panelContexts('.ai-settings')) {await writeFile(join(root, 'frame.txt'), redact(await cdp.body(frame)));} await writeFile(join(root, 'credential-trace.json'), JSON.stringify(await cdp.evaluate('window.__credentialTrace'),null,2)); } catch {} }
  if (chrome && chrome.exitCode === null) { chrome.kill('SIGTERM'); await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), pause(3000)]); if (chrome.exitCode === null) chrome.kill('SIGKILL'); }
  await stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); console.log('Evidence:', root);
}
