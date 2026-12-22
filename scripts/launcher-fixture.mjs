// Disposable launcher installation shared by local and live update checks.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CDP, eventually, redact } from './browser-driver.mjs';

const windows = process.platform === 'win32';

export async function installDesktop(root) {
  const source = process.env.RINTAWA_BINARY, kit = process.env.RTWKIT_SMOKE_ARTIFACTS;
  assert(source && kit, 'Set RINTAWA_BINARY and RTWKIT_SMOKE_ARTIFACTS');
  const home = join(root, 'home');
  const suffix = windows ? '.exe' : '';
  const core = join(root, 'rintawa' + suffix), launcher = join(root, 'rintawa-launcher' + suffix);
  await copyFile(source, core);
  await copyFile(source.replace(/\.exe$/i, '') + '-launcher' + suffix, launcher);
  if (!windows) {
    await chmod(core, 0o700);
    await chmod(launcher, 0o750);
  }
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
  const web = install('web-ui', { shell: ['background-task', 'world-session-read', 'world-session-write', 'runtime-policy-write', 'composition-read'], home: ['background-task', 'world-session-read'], settings: ['background-task'] });
  const manager = install('package-manager', {
    backend:['background-task','composition-read','composition-write','runtime-policy-read','world-session-read','world-session-write','asset-import','native-action'],
    ui:['background-task','asset-read'], hub:['background-task','asset-read'], settings:['background-task'], storage:['background-task'],
  });
  const grant = ['native', 'grant', manager, 'backend', 'rintawa.application.replace'];
  return { home, core, launcher, cli, install, runtime, web, manager, grant };
}

export async function openBrowser(root) {
  const binary = process.env.CHROME_BIN ?? (windows
    ? join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe')
    : '/usr/bin/chromium');
  const chrome = spawn(binary, ['--headless=new', '--disable-dev-shm-usage',
    '--disable-background-networking', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + join(root, 'chromium'), 'about:blank'], { stdio: 'ignore' });
  try {
    const port = await eventually(async () => (await readFile(join(root, 'chromium/DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0], 'Chromium');
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const cdp = await CDP.connect(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await cdp.call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    return { chrome, cdp };
  } catch (error) {
    chrome.kill();
    throw error;
  }
}
