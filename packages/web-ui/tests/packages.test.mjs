import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeError } from '@rintawa/bridge';
import { uploadPackage, savePackage, templateMetadata, MAX_BLOB_BYTES } from '../../../web/ui/src/packages.ts';

test('template snapshots span messages, preserve split UTF-8 and never expose partial permissions', async () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const review = { components: [{ slot: '語'.repeat(30000) }], requestedGrants: [{ permission: 'background-task' }] };
  const controller = new AbortController();
  let data = Buffer.from(JSON.stringify(review)), closes = 0, mode = 'complete';
  const client = { request: async (method, args) => {
    switch (method) {
      case 'packages.begin-template-review': assert.deepEqual(args, { digest }); return '1';
      case 'packages.begin-template-catalog': assert.deepEqual(args, {}); return '1';
      case 'packages.status': return { status: 'download', size: String(data.length) };
      case 'packages.read': {
        const offset = Number(args.offset);
        assert.ok(args.maximumBytes <= 32768);
        if (mode === 'short' && offset) return '';
        if (mode === 'abort') controller.abort();
        return data.subarray(offset, offset + Math.min(16384, args.maximumBytes)).toString('base64');
      }
      case 'packages.close': assert.deepEqual(args, { handle: '1' }); closes++; return null;
      default: assert.fail(method);
    }
  }};
  assert.deepEqual(await templateMetadata(client, { digest }), review);
  mode = 'short';
  await assert.rejects(templateMetadata(client, { digest }), /Incomplete/);
  mode = 'abort';
  await assert.rejects(templateMetadata(client, 'catalog', controller.signal), { name: 'AbortError' });
  mode = 'complete';
  data = Buffer.from([0x22, 0xff, 0x22]);
  await assert.rejects(templateMetadata(client, 'catalog'), TypeError);
  assert.equal(closes, 4);
});

test('package upload sends bounded chunks with exact offsets and never retries an unknown write', async () => {
  const calls=[];let offset=0;
  const client={request:async(method,args)=>{calls.push([method,args]);if(method==='packages.begin-upload')return '9';if(method==='packages.append-upload'){assert.equal(args.offset,String(offset));const bytes=Buffer.from(args.bytes,'base64');assert.ok(bytes.length<=32768);offset+=bytes.length;return String(offset);}if(method==='packages.status')return {status:'installed',digest:'sha256:'+'a'.repeat(64)};return null;}};
  const file=new File([new Uint8Array(70000)],'template.rtw');
  assert.equal(await uploadPackage(client,file,new AbortController().signal,()=>{}),'sha256:'+'a'.repeat(64));
  assert.equal(offset,file.size);assert.equal(calls.at(-1)[0],'packages.close');
  const failed=[];const unknown={request:async(method)=>{failed.push(method);if(method==='packages.begin-upload')return '1';if(method==='packages.append-upload')throw new BridgeError('unavailable','unknown');return null;}};
  await assert.rejects(uploadPackage(unknown,file,new AbortController().signal,()=>{}),BridgeError);
  assert.deepEqual(failed,['packages.begin-upload','packages.append-upload','packages.close']);
});
test('multi-TiB transfers start without buffering the file and clean up on cancellation', async () => {
  const size = 4 * 1024 ** 4;
  const controller = new AbortController();
  const calls = [];
  const client = { request: async (method, args) => {
    calls.push(method);
    if (method === 'packages.begin-upload') {
      assert.deepEqual(args, { size: String(size) });
      return '9';
    }
    if (method === 'packages.close') assert.deepEqual(args, { handle: '9' });
    if (method === 'packages.read') {
      assert.deepEqual(args, { handle: '1', offset: '0', maximumBytes: 32768 });
      return Buffer.alloc(32768).toString('base64');
    }
  }};
  const file = { name: 'large.rtw', size, slice(start, end) {
    assert.deepEqual([start, end], [0, 32768]);
    controller.abort();
    return new Blob([new Uint8Array(end)]);
  }};
  await assert.rejects(uploadPackage(client, file, controller.signal, () => {}), { name: 'AbortError' });
  const download = new AbortController();
  const target = { createWritable: async () => ({
    write: async () => download.abort(),
    abort: async () => calls.push('abort'),
  }) };
  await assert.rejects(savePackage(client, '1', size, 'large.rtw', target, download.signal), { name: 'AbortError' });
  for (const invalid of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(uploadPackage(client, { ...file, size: invalid }, new AbortController().signal, () => {}), /nonempty/);
  }
  assert.deepEqual(calls, ['packages.begin-upload', 'packages.close', 'packages.read', 'abort']);
});
test('streamed export reads immutable offsets, aborts failed writers and bounds Blob fallback', async () => {
  const bytes=Buffer.alloc(70000,7);const writes=[];let closed=false,aborted=false;
  const client={request:async(method,args)=>{assert.equal(method,'packages.read');return bytes.subarray(Number(args.offset),Number(args.offset)+args.maximumBytes).toString('base64');}};
  const writer={write:async value=>writes.push(value),close:async()=>{closed=true;},abort:async()=>{aborted=true;}};
  await savePackage(client,'1',bytes.length,'world.rtw',{createWritable:async()=>writer},new AbortController().signal);
  assert.equal(closed,true);assert.equal(aborted,false);assert.deepEqual(Buffer.concat(writes),bytes);
  await assert.rejects(savePackage(client,'1',MAX_BLOB_BYTES+1,'world.rtw',null,new AbortController().signal),/streaming/);
  writer.write=async()=>{throw Error('disk full');};
  await assert.rejects(savePackage(client,'1',bytes.length,'world.rtw',{createWritable:async()=>writer},new AbortController().signal),/disk full/);assert.equal(aborted,true);
});
