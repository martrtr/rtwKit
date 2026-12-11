import assert from 'node:assert/strict';
import test from 'node:test';
import { inactive, waiting, probeFailure, probeLabel } from '../src/model-probe.ts';
import { messages, t } from '../src/i18n.ts';
import { commonMessages } from '../../../web/ui/src/locales/common.ts';

test('model probe status and details are translated in every supported language', () => {
  const failures = ['http-failed','http-timeout','http-unavailable','probe-busy',
    'http-permission-required','secret-read-permission-required','credentials-required',
    'credential-store-unavailable','credentials-rejected','invalid-api-key',
    'invalid-configuration','invalid-model-list','model-list-too-large','model-http-status','rate-limited','unknown'];
  const probes = [inactive, waiting, ...failures.map(probeFailure)];
  const keys = [...probes.flatMap(probe => [probeLabel(probe, 'en'), probe.detail]),
    'Models loaded', '{count} models available. This checks discovery only; inference access and quota are not verified.',
    'Enter an API base URL to load models.', ' Showing the last successfully loaded list.',
    '{count} additional models omitted.'];
  for (const [locale, catalog] of Object.entries(messages)) {
    if (locale === 'en') continue;
    for (const key of keys) assert.ok(Object.hasOwn(catalog, key) || Object.hasOwn(commonMessages[locale], key), locale + ': ' + key);
  }
  assert.equal(t('Models loaded', {}, 'ru'), 'Модели загружены');
});
