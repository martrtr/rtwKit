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
