import assert from 'node:assert/strict';
import test from 'node:test';
import {importTavernPreset} from '../src/tavern-preset.ts';

test('imports limits and ordered prompts without importing account metadata', () => {
  const preset = {openai_max_context:1000000, openai_max_tokens:8192, top_k:40, seed:-1, stream_openai:false,
    prompts:[{identifier:'main', content:'Keep {{char}} in character.', role:'system'}],
    prompt_order:[{character_id:100000,order:[{identifier:'main',enabled:true},{identifier:'chatHistory',enabled:false}]}],
    _native_tavern:{providerSettings:{test:{apiKey:'fixture-private-value',apiUrl:'https://fixture.invalid'}}}};
  const result = importTavernPreset(JSON.stringify(preset),'Story.json');
  assert.equal(result.name,'Story'); assert.equal(result.contextTokens,1000000); assert.equal(result.responseTokens,8192);
  assert.equal(result.stream,false); assert.equal(result.samplers.seed,-1); assert.equal(result.prompts[0].content,preset.prompts[0].content);
  assert.deepEqual(result.order[0].entries,preset.prompt_order[0].order); assert.equal(result.ignoredFieldCount,1);
  assert.doesNotMatch(JSON.stringify(result),/fixture-private-value|fixture.invalid|providerSettings/);
});
test('rejects invalid types and avoids putting source fragments in errors', () => {
  for(const source of ['{fixture-private-value', JSON.stringify({api_key:'fixture-private-value'}), JSON.stringify({openai_max_context:0}),
    JSON.stringify({openai_max_tokens:128,top_k:1.2}), JSON.stringify({prompts:[{identifier:'main'},{identifier:'main'}]})]) {
    assert.throws(()=>importTavernPreset(source,'x.json'),err=>!err.message.includes('fixture-private-value'));
  }
});

test('sanitized roundtrip retains maximum limits, ordered prompts and editable fields', async () => {
  const {exportTavernPreset,editablePreset,newPreset}=await import('../src/tavern-preset.ts');
  const raw={preset_name:'Story',openai_max_context:2147483647,openai_max_tokens:2147483646,
    stream_openai:true,temperature:0.87,top_p:0.999,seed:-1,stop_sequences:['STOP'],
    prompts:[{identifier:'main',name:'Main',role:'system',content:'Tell a story.'},{identifier:'chatHistory',marker:true}],
    prompt_order:[{character_id:100000,order:[{identifier:'chatHistory',enabled:true},{identifier:'main',enabled:false}]}],
    _native_tavern:{api_key:'test-secret',url:'https://private.invalid'}};
  const {ignoredFieldCount,...original}=importTavernPreset(JSON.stringify(raw),'Story.json');
  const copy=editablePreset({...original,id:'test-id'});
  const exported=exportTavernPreset(copy);
  assert.doesNotMatch(exported,/test-secret|private.invalid|test-id|_native_tavern/);
  const {ignoredFieldCount:ignored,...roundtrip}=importTavernPreset(exported,'export.json');
  assert.deepEqual(roundtrip,original);assert.equal(ignored,0);
  copy.prompts[0].content='Edited';assert.equal(original.prompts[0].content,'Tell a story.');
  assert.equal(newPreset().responseTokens,8192);
});
