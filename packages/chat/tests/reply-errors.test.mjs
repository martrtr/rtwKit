import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generationError} from '../src/reply-errors.ts';

test('context changes explain what happened and how to continue', () => {
  const message=generationError('stale-context');
  assert.match(message,/scene or conversation changed/);
  assert.match(message,/unfinished reply was not saved/);
  assert.match(message,/Send an empty message/);
  assert.doesNotMatch(message,/stale-context/);
});
test('provider failures preserve useful recovery guidance', () => {
  assert.match(generationError('http-status-429'),/rate limit/);
  assert.match(generationError('provider-cooldown'),/No new request was sent/);
  assert.doesNotMatch(generationError('provider-cooldown'),/HTTP 429/);
  assert.match(generationError('http-timeout'),/request timeout/);
  assert.match(generationError('deadline-exhausted'),/execution budget/);
  assert.match(generationError('primary-provider-required'),/Select an AI provider/);
  assert.match(generationError('other-error'),/Details: other-error/);
});
