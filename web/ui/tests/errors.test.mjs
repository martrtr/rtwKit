import {test} from 'node:test';
import assert from 'node:assert/strict';
import {userError} from '../src/errors.ts';
import {BridgeError} from '../../bridge/src/index.ts';

test('UI errors share actionable wording without altering outcome or authored text',()=>{
  const error=new BridgeError('unavailable','unknown');
  assert.equal(userError(error),'This service is temporarily unavailable.');
  assert.equal(error.code,'unavailable');
  assert.equal(error.outcome,'unknown');
  assert.match(userError('outcome-unknown'),/saved state before retrying/);
  assert.equal(userError('Saved replies remain in the chat.'),'Saved replies remain in the chat.');
  assert.equal(userError(undefined),'Operation unavailable.');
});

test('localized errors keep machine codes and long authored text readable', async () => {
  const {formatError} = await import('../src/errors.ts');
  const {supportedLocales} = await import('../../bridge/src/locale.ts');
  assert.equal(formatError('TypeError: Failed to fetch', 'ru'), 'Сервис временно недоступен.');
  assert.equal(formatError('Error: permission-denied', 'ja'), 'この操作には権限が必要です。');
  for (const locale of supportedLocales) {
    const text = formatError('new-provider-error', locale);
    assert.ok(text.includes('new-provider-error'));
    assert.notEqual(text, 'new-provider-error');
  }
  const authored = '<name> 東京 😀'.repeat(100);
  assert.equal(formatError(authored, 'de'), authored);
});
