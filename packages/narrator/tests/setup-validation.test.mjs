import test from 'node:test';
import assert from 'node:assert/strict';
import { selectOpening, startRequirements } from '../src/setup-validation.ts';

const draft = () => ({
  title: 'Story', player: { name: 'Morgan' }, sceneDescription: '',
  story: { narrator: { name: 'Guide' }, report: { unsupported: ['extensions', 'data.avatar'], requiresReview: true } },
  acceptedLimitations: false,
});

test('filled names still explain the saved, unconfirmed import on the final step', () => {
  const value = draft();
  assert.deepEqual(startRequirements(value), [{ id: 'import-review', message: 'Review and confirm the import limitations below.', step: 4 }]);
  value.acceptedLimitations = true;
  assert.deepEqual(startRequirements(value), []);
});

test('missing fields identify the correct editor, while optional story text is not required', () => {
  const value = draft(); value.acceptedLimitations = true;
  value.title = ' '; value.player.name = ''; value.story.narrator.name = '\n';
  assert.deepEqual(startRequirements(value).map(issue => [issue.field, issue.step]), [['story-title', 2], ['narrator-name', 1], ['player-name', 3]]);
  value.title = 'Story'; value.player.name = 'Morgan'; value.story.narrator.name = 'Guide';
  assert.deepEqual(startRequirements(value), []);
  value.story.narrator.name = 'я'.repeat(257);
  assert.equal(startRequirements(value)[0].message, 'Use a shorter Narrator name.');
});

test('an explicit source review requirement is visible even without a field list', () => {
  const value = draft(); value.story.report.unsupported = [];
  assert.equal(startRequirements(value)[0].id, 'import-review');
  value.story.report.requiresReview = false;
  assert.deepEqual(startRequirements(value), []);
});

test('large unused alternate openings remain importable and only selected oversized opening blocks starting', () => {
  const value = draft(); value.acceptedLimitations = true;
  value.story.openings = [{id:'primary',text:{size:'1000'}},{id:'alternate:0',text:{size:'39220'}}];
  value.openingId = 'primary'; assert.deepEqual(startRequirements(value), []);
  value.openingId = 'alternate:0'; assert.equal(startRequirements(value)[0].id, 'opening-size');
  value.openingId = null; assert.deepEqual(startRequirements(value), []);
});

test('only imported usable alternatives produce a picker and custom text works without it', () => {
  const primary = { id: 'primary', text: {}, groupOnly: false };
  const alternate = { id: 'alternate:0', text: {}, groupOnly: false };
  const group = { id: 'group', text: {}, groupOnly: true };
  assert.equal(selectOpening([], false, null, 'Hello').id, 'custom');
  assert.equal(selectOpening([], false, 'custom', ' ').id, null);
  assert.equal(selectOpening([primary, group], true, null, '').showPicker, false);
  assert.equal(selectOpening([primary, group], true, null, '').id, 'primary');
  assert.equal(selectOpening([primary, alternate], true, null, '').showPicker, true);
  assert.equal(selectOpening([primary, alternate], true, null, '').id, null);
  assert.equal(selectOpening([primary, alternate], true, alternate.id, '').id, alternate.id);
});
