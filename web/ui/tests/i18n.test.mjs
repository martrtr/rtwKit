import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranslator, t } from '../src/i18n.ts';
import { supportedLocales } from '../../bridge/src/locale.ts';
import { commonMessages } from '../src/locales/common.ts';
import { messages as provider, t as providerText } from '../../../packages/ai-provider/src/i18n.ts';
import { t as settingsText } from '../../../packages/settings-ui/src/i18n.ts';
import { readdirSync } from 'node:fs';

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
  assert.equal(settingsText('Language', {}, 'ja'), '言語');
  assert.equal(providerText('{count} models', { count: 1 }, 'en'), '1 model');
  assert.equal(providerText('{count} models', { count: 22 }, 'ru'), '22 модели');
});

test('each stock translation preserves the named placeholders of its source', async () => {
  const names = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();
  const packages = new URL('../../../packages/', import.meta.url);
  const catalogs = [commonMessages];
  for (const id of readdirSync(packages)) {
    const path = new URL(`${id}/src/i18n.ts`, packages);
    try { catalogs.push((await import(path)).messages); }
    catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || error.url !== path.href) throw error;
    }
  }
  for (const messages of catalogs) {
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
  }
  assert.equal(t('Models loaded', {}, 'ru'), 'Models loaded');
  assert.equal(provider.ru['Models loaded'], 'Модели загружены');
});
