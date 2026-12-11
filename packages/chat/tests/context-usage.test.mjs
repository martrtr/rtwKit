import assert from 'node:assert/strict';
import test from 'node:test';
import { messageEstimate, readReplyUsage, validLimits } from '../src/context-usage.ts';

test('composer preserves unknown context windows and rejects malformed counts', () => {
  assert.ok(validLimits({contextTokens:0, responseTokens:8192, model:'local'}));
  assert.ok(validLimits({contextTokens:2147483647, responseTokens:8192, model:null}));
  assert.equal(validLimits({contextTokens:-1, responseTokens:0, model:'local'}), false);
  assert.ok(messageEstimate('日本語') > messageEstimate('abc'));
});
test('only the reply inference receipt supplies provider usage, with zero distinct from unreported', () => {
  const context = {inputEstimate:16384,contextTokens:1000000,responseTokens:8192,model:'local'};
  const row = {kind:'receipt',schema:'rintawa.execution.receipt@1',value:{binding:'reply',receipt:{context,usage:{input_tokens:15000,output_tokens:0,cached_input_tokens:12000}}}};
  assert.equal(readReplyUsage(row,'router'),null);
  assert.deepEqual(readReplyUsage(row,'reply'),{input:15000,output:0,cached:12000,context});
  row.value.receipt.usage = null;
  assert.deepEqual(readReplyUsage(row,'reply'),{input:null,output:null,cached:null,context});
});
