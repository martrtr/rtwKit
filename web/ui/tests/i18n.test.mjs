import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranslator, t } from '../src/i18n.ts';
import { supportedLocales } from '../../bridge/src/locale.ts';
import { messages } from '../src/locales/index.ts';

test('extension catalogs handle regional fallback, authored names, numbers and plural rules', () => {
  const tr = createTranslator({
    ru: { greeting: 'Привет, {name}', count: { one: '{count} предмет', few: '{count} предмета', other: '{count} предметов' } },
    en: { greeting: 'Hello, {name}', count: { one: '{count} item', other: '{count} items' } },
  });
  assert.equal(tr('greeting', { name: 'Home {name}' }, 'ru-RU'), 'Привет, Home {name}');
  assert.equal(tr('count', { count: 22 }, 'ru'), '22 предмета');
  assert.equal(tr('count', { count: 1 }, 'de'), '1 item');
  assert.equal(tr('count', { count: 1 }, 'ja'), '1 item');
  assert.equal(tr('count', { count: 12000 }, 'en'), '12,000 items');
  assert.equal(tr('constructor', {}, 'en'), 'constructor');
  assert.equal(t('Language', {}, 'ja'), '言語');
  assert.equal(t('{count} models', { count: 1 }, 'en'), '1 model');
  assert.equal(t('{count} models', { count: 22 }, 'ru'), '22 модели');
});

test('each stock translation preserves the named placeholders of its source', () => {
  const names = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();
  const sources = Object.keys(messages.ru).sort();
  for (const locale of supportedLocales.filter(locale => locale !== 'en')) {
    assert.deepEqual(Object.keys(messages[locale]).sort(), sources, locale);
    for (const [key, value] of Object.entries(messages[locale])) {
      for (const pattern of typeof value === 'string' ? [value] : Object.values(value)) {
        assert.ok(pattern.trim(), locale + ': ' + key);
        assert.deepEqual(names(pattern), names(key), locale + ': ' + key);
      }
    }
  }
});
