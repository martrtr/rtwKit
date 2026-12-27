import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceReplyProgress, initialReplyProgress, replyText, visibleReplyPreviews } from '../src/reply-progress.ts';

const bindings = { direction: 'route', inference: 'model', output: 'publish' };
const row = (sequence, callId, kind, schema, value) => ({ sequence: String(sequence), callId, kind, schema, value });
const call = (sequence, callId, binding) => row(sequence, callId, 'call', 'rintawa.execution.call@1', { binding, operation: `operation-${callId}` });
const selection = (sequence, callId, subject, label = null) => row(sequence, callId, 'receipt', 'rintawa.execution.receipt@1', { callId, binding: bindings.direction, receipt: { selection: { finish: false, subject, attribution: label ? { label } : null } }, sequence: String(sequence) });
const text = (sequence, callId, value) => row(sequence, callId, 'text', 'rintawa.inference.result@1', { text: value });
const published = (sequence, callId, messageId) => row(sequence, callId, 'receipt', 'rintawa.execution.receipt@1', { callId, binding: bindings.output, receipt: { messageId }, sequence: String(sequence) });
const reduce = (state, ...rows) => rows.reduce((value, progress) => advanceReplyProgress(value, progress, bindings), state);

test('only the selected inference call updates a cumulative preview', () => {
  const state = reduce(initialReplyProgress(),
    call(1, 'route-1', bindings.direction), selection(2, 'route-1', 'actor-a', 'Ada'),
    call(3, 'model-1', bindings.inference),
    text(4, 'route-1', 'private routing analysis'),
    row(5, 'model-1', 'text', 'some.other.schema', { text: 'prompt' }),
    text(6, 'model-1', 'Hi'), text(7, 'model-1', 'Hi there'),
    text(8, 'model-1', 'H'), text(9, 'other-call', 'spoofed'));
  assert.equal(state.phase, 'responding');
  assert.deepEqual(state.previews, [{ callId: 'model-1', subject: 'actor-a', label: 'Ada', text: 'Hi there', messageId: null }]);
});

test('separate actors keep separate previews and canonical messages replace them', () => {
  const first = reduce(initialReplyProgress(),
    call(1, 'route-a', bindings.direction), selection(2, 'route-a', 'actor-a'),
    call(3, 'model-a', bindings.inference), text(4, 'model-a', 'Ada replies.'),
    call(5, 'publish-a', bindings.output), published(6, 'publish-a', 'message-a'));
  assert.equal(first.previews[0].messageId, 'message-a');
  assert.equal(visibleReplyPreviews(first, new Set(['message-a'])).length, 0);
  const second = reduce(first,
    call(7, 'route-b', bindings.direction), selection(8, 'route-b', 'actor-b', 'Bea'),
    call(9, 'model-b', bindings.inference), text(10, 'model-b', 'Bea replies.'));
  assert.deepEqual(visibleReplyPreviews(second, new Set(['message-a'])).map(item => [item.subject, item.text]), [['actor-b', 'Bea replies.']]);
  assert.equal(visibleReplyPreviews(second, new Set()).length, 2);
});

test('finish selection ends routing without creating an inference preview', () => {
  const state = reduce(initialReplyProgress(), call(1, 'route', bindings.direction), row(2, 'route', 'receipt', 'rintawa.execution.receipt@1', { binding: bindings.direction, receipt: { selection: { finish: true, subject: null } } }));
  assert.equal(state.phase, 'finishing');
  assert.deepEqual(state.previews, []);
});

test('invalid, duplicate and stale progress cannot change the visible reply', () => {
  const state = reduce(initialReplyProgress(), call(1, 'route', bindings.direction), selection(2, 'route', 'actor-a'), call(3, 'model', bindings.inference), text(4, 'model', 'Good'));
  const stale = reduce(state, text(4, 'model', 'Bad'), text(2, 'model', 'Bad'), row('broken', 'model', 'text', 'rintawa.inference.result@1', { text: 'Bad' }));
  assert.equal(stale, state);
  const invalid = reduce(state, row(5, 'model', 'text', 'rintawa.inference.result@1', null), row(6, 'other', 'receipt', 'rintawa.execution.receipt@1', { binding: bindings.output, receipt: { messageId: 'wrong' } }));
  assert.equal(invalid.previews[0].text, 'Good');
  assert.equal(invalid.previews[0].messageId, null);
});

test('provisional text hides only the exact selected speaker header', () => {
  const label = 'Кая (A+B).?';
  assert.equal(replyText(`[${label}]: «Привет»`, label), '«Привет»');
  assert.equal(replyText(`[${label}]  «Привет»`, label), '«Привет»');
  assert.equal(replyText(`[${label}]текст`, label), 'текст');
  assert.equal(replyText(`[${label}] : «Привет»`, label), '«Привет»');
  assert.equal(replyText(`${label}:  «Привет»`, label), '«Привет»');
  assert.equal(replyText(`Кор: «Привет»`, label), 'Кор: «Привет»');
  assert.equal(replyText(`[Кор]: «Привет»`, label), '[Кор]: «Привет»');
  assert.equal(replyText(`${label}: «Привет»`, null), `${label}: «Привет»`);
});

test('split own headers wait for content, then preserve ordinary prose', () => {
  const label = 'Кая';
  for (const part of ['К', 'Кая', 'Кая:', '[', '[Ка', '[Кая]', '[Кая]:', '  [Кая]:']) assert.equal(replyText(part, label), '', part);
  assert.equal(replyText('Кая кивает и отвечает.', label), 'Кая кивает и отвечает.');
  assert.equal(replyText('[Кая]дракон взлетает.', label), 'дракон взлетает.');
  assert.equal(replyText('  Кая: «Да»', label), '«Да»');
});

test('large response suffix uses exact UTF-8 cursor and ignores gaps', () => {
  const prefix = reduce(initialReplyProgress(), call(1,'model',bindings.inference), text(2,'model','Привет'));
  const delta = (sequence,offset,suffix) => row(sequence,'model','text-delta','rintawa.inference.result@1',{offset,text:suffix});
  assert.equal(reduce(prefix,delta(3,6,'?'),delta(4,12,'!')).previews[0].text,'Привет!');
});

test('a non-public inference between drafting and publication keeps one preview', () => {
  const state = reduce(initialReplyProgress(),
    call(1, 'route', bindings.direction), selection(2, 'route', 'narrator'),
    call(3, 'draft', bindings.inference), text(4, 'draft', 'The guard steps forward.'),
    call(5, 'review', bindings.inference), text(6, 'review', 'private analysis'),
    call(7, 'publish', bindings.output), published(8, 'publish', 'entry'));
  assert.deepEqual(state.previews.map(p => [p.callId,p.text,p.messageId]), [
    ['draft','The guard steps forward.','entry']
  ]);
  assert.deepEqual(visibleReplyPreviews(state,new Set(['entry'])), []);
});

test('one cast preview disappears once the first of several messages commits', () => {
  const state = reduce(initialReplyProgress(),
    call(1,'model',bindings.inference), text(2,'model','**Ada:** Hi\n**Bea:** Hello'),
    call(3,'first',bindings.output), published(4,'first','a'),
    call(5,'second',bindings.output), published(6,'second','b'));
  assert.equal(state.previews[0].messageId,'a');
  assert.deepEqual(visibleReplyPreviews(state,new Set(['a'])),[]);
});
