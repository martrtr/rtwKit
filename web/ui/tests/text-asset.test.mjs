import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeBytes } from '../../bridge/src/index.ts';
import { readTextAsset } from '../src/text-asset.ts';

const reference = { digest: 'unchanged', size: '4', mediaType: 'text/plain' };
const options = { mediaTypes: ['text/plain'], maximumBytes: 4 };
function fixture(parts, beforeRead = () => {}) {
  const calls = [];
  const client = { async request(method, args) {
    calls.push(method);
    if (method === 'asset-store.open-asset') { assert.equal(args.reference, reference); return 'handle'; }
    assert.equal(args.handle, 'handle');
    if (method === 'asset-store.read-asset') {
      beforeRead();
      return encodeBytes(Uint8Array.from(parts.shift()));
    }
  } };
  return { calls, client };
}
test('text reads validate size and encoding, handle split UTF-8 and close readers', async () => {
  const valid = fixture([[0xf0, 0x9f], [0x8c, 0x8d]]);
  assert.equal(await readTextAsset(valid.client, reference, options), '🌍');
  const short = fixture([[0x61], []]);
  await assert.rejects(readTextAsset(short.client, reference, options), { code: 'invalid-asset' });
  const invalid = fixture([[0x61, 0x62, 0x63, 0xf0]]);
  await assert.rejects(readTextAsset(invalid.client, reference, options), { code: 'invalid-asset' });
  for (const result of [valid, short, invalid]) assert.equal(result.calls.at(-1), 'asset-store.close-asset');
});
test('aborting a read still closes its handle and stops after the current chunk', async () => {
  const controller = new AbortController();
  const f = fixture([[0x61]], () => controller.abort());
  await assert.rejects(readTextAsset(f.client, reference, { ...options, signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(f.calls, ['asset-store.open-asset', 'asset-store.read-asset', 'asset-store.close-asset']);
});
