import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Keep the standalone browser SDK a single portable ES module. */
export async function browserSdk() {
  const result = await build({
    configFile: false, logLevel: 'silent',
    build: {
      write: false, minify: false, target: 'esnext',
      lib: { entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)), formats: ['es'], fileName: () => 'index.js' },
    },
  });
  const files = Array.isArray(result) ? result.flatMap(item => item.output) : result.output;
  if (files.length !== 1 || files[0].type !== 'chunk') throw new Error('Browser SDK must be one ES module');
  return files[0].code;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
  await writeFile(new URL('./dist/index.js', import.meta.url), await browserSdk());
}
