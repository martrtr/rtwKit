import assert from 'node:assert/strict';
import test from 'node:test';
import {sourceFile, sourceFormats} from '../src/story-source.ts';

test('an importer selects its own MIME type for an exact or compound suffix', async () => {
  const formats = sourceFormats(['zip', 'story.zip'], ['application/zip', 'application/vnd.story+zip']);
  const original = new File([new Uint8Array([0, 128, 255])], 'Test.STORY.ZIP', {type: 'application/zip'});
  const file = sourceFile(formats, [original]);
  assert.equal(file.name, original.name);
  assert.equal(file.type, 'application/vnd.story+zip');
  assert.deepEqual(await file.bytes(), await original.bytes());
  assert.equal(sourceFile(formats, [original, original]), null);
  assert.equal(sourceFile(formats, [new File([], 'nozip')]), null);
  assert.equal(sourceFile(sourceFormats(['md', 'markdown'], ['text/markdown']), [new File([], 'A.md')]).type, 'text/markdown');
});

test('ambiguous and malformed formats cannot claim a file', () => {
  for (const [extensions, types] of [
    [['md'], []], [['md', 'MD'], ['text/plain']], [['md'], ['text/plain', 'text/markdown']],
    [['md,png'], ['text/plain']], [['md'], ['text/plain; charset=utf-8']], [['md'], [null]],
  ]) assert.equal(sourceFormats(extensions, types), null);
});

test('independent importers cannot shadow each other or substitute the active provider',async()=>{
  const {storySources}=await import('../src/story-source.ts');
  const offer=(instanceId,body)=>({provider:{instanceId,componentId:'reader',activation:'7'},payload:new TextEncoder().encode(body)});
  const good=JSON.stringify({ok:true,value:{name:'Notebook',provider:'spoof',extensions:['notes'],mediaTypes:['text/plain'],extra:true}});
  const rows=await storySources({querySourced:async(point,bytes)=>{
    assert.equal(point,'rintawa/world-setup/sources/v1');
    assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)),{method:'describe'});
    return [offer('bad',good),offer('bad',good),offer('duplicate-key',good.replace('"ok":true','"ok":false,"ok":true')),offer('valid',good)];
  }});
  assert.deepEqual(rows,[{name:'Notebook',provider:{instanceId:'valid',componentId:'reader',activation:'7'},formats:new Map([['.notes','text/plain']])}]);
});
