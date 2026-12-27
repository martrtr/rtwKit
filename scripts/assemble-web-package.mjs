import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const slug = process.argv[2];
if (!['web-ui', 'world-ui', 'chat', 'character', 'ai-provider', 'settings-ui', 'package-manager', 'studio', 'world-atlas', 'memory', 'scenes', 'narrator', 'translator', 'execution'].includes(slug)) throw new Error('Unknown web package');
const root = resolve(import.meta.dirname, '..');
const target = resolve(root, 'packages', slug, 'build/rtw');
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
if (['chat', 'character', 'ai-provider', 'package-manager', 'studio', 'world-atlas', 'memory', 'scenes', 'narrator', 'translator', 'execution'].includes(slug)) {
  if (!process.argv[3]) throw new Error('Domain assembly requires its built WASM backend');
  await cp(resolve(process.argv[3]), resolve(target, 'backend.wasm'));
  if (process.argv[4]) await cp(resolve(process.argv[4]), resolve(target, 'world-portability.json'));
}
await cp(resolve(root, 'packages', slug, 'dist'), resolve(target, 'web'), { recursive: true, force: true });
for (const name of ['rtw.toml', 'manifest.toml', 'web-bundle.toml']) await cp(resolve(root, 'packages', slug, name), resolve(target, name));
const contracts = resolve(root, 'packages', slug, 'contracts.json');
if (existsSync(contracts)) await cp(contracts, resolve(target, 'contracts.json'));
if (slug === 'web-ui' && process.env.RTWKIT_BROWSER_TARGET !== 'embedded') {
  let manifest = await readFile(resolve(root, 'packages/web-ui/manifest.toml'), 'utf8');
  manifest += await readFile(resolve(root, 'packages/web-ui/browser-component.toml'), 'utf8');
  const name = 'rtwkit-web-ui-browser';
  const triple = process.env.RTWKIT_BROWSER_TARGET ?? execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)[1];
  const os = ['linux','windows','darwin'].find(os => triple.split('-').includes(os));
  if (!os) throw new Error('Unsupported browser target ' + triple);
  const platform = (os === 'darwin' ? 'macos' : os) + '-' + triple.split('-')[0];
  const build = execFileSync('cargo', ['build','--release','--locked','--target',triple,'-p',name,'--message-format=json-render-diagnostics'],
    { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','inherit'] });
  const binary = build.trim().split('\n').map(line => JSON.parse(line)).find(item => item.target?.name === name && item.executable);
  if (!binary) throw new Error('Missing Web UI browser executable');
  const path = os === 'windows' ? 'browser.exe' : 'browser';
  await cp(binary.executable, resolve(target, path));
  await writeFile(resolve(target, 'browser.toml'), `name="System browser"
wait-for-ready=true
[platforms.${platform}]
executable="${path}"
`);
  if (os === 'linux') {
    // Only files declared by the selected entry are extracted beside the executable.
    manifest += `
[[components]]
id = "palette"
kind = "runtime"
target = "rintawa.runtime.native@1"
entry = "palette.toml"
required = false
`;
    await writeFile(resolve(target, 'palette.toml'), `name="System colors · manual browser"
wait-for-ready=true
[platforms.${platform}]
executable="${path}"
resources=["palette.toml"]
`);
  }
  await writeFile(resolve(target, 'manifest.toml'), manifest);
}
const extraFiles = {
  'web-ui': ['home-bundle.toml', 'settings-bundle.toml'],
  'world-ui': ['world-portability.json'],
  'settings-ui': ['appearance-bundle.toml', 'world-portability.json'],
  'package-manager': ['hub-bundle.toml', 'settings-bundle.toml', 'storage-bundle.toml', 'recovery-roles.toml'],
};
for (const name of extraFiles[slug] ?? []) await cp(resolve(root, 'packages', slug, name), resolve(target, name));
await cp(resolve(root, 'LICENSE'), resolve(target, 'LICENSE'));
// Optional UI metadata is a sibling of the exact component entry. Keep
// web-bundle@2 descriptors readable before the runtime itself is restarted.
for (const name of ['web-bundle.toml', ...extraFiles[slug] ?? []]) {
  const metadata = name + '.offers.toml';
  const source = resolve(root, 'packages', slug, metadata);
  if (existsSync(source)) await cp(source, resolve(target, metadata));
}
const names = ['react', 'react-dom', 'scheduler', ...(['package-manager','chat'].includes(slug) ? ['react-markdown','remark-gfm','remark-breaks'] : [])];
let notices = '';
for (const name of names) {
  const directory = resolve(root, 'node_modules', name);
  const pkg = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
  let license;
  for (const file of ['LICENSE', 'LICENSE.md', 'LICENCE.md', 'license', 'license.md']) { try { license = await readFile(resolve(directory, file), 'utf8'); break; } catch {} }
  if (!license) throw new Error(`Missing bundled license for ${name}`);
  notices += `${name} ${pkg.version}\n${license}\n\n`;
}
await writeFile(resolve(target, 'THIRD-PARTY-NOTICES.txt'), notices);

execFileSync('cargo', ['run', '--quiet', '--locked', '-p', 'rtwkit-registry-tool', '--', 'prepare-web-presentation', root, slug], { cwd: root, stdio: 'inherit' });
