import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { capabilities, searchProviders, filterProviders, providerTemplates, recognizeProvider } from '../src/provider-catalog.ts';

const find = (query, filters) => filterProviders(searchProviders(query), filters);

test('catalog uses only existing adapters and valid editable defaults', () => {
  assert.equal(new Set(providerTemplates.map(p => p.label)).size, providerTemplates.length);
  for (const provider of providerTemplates) {
    assert.ok(['ollama', 'openai-compatible'].includes(provider.template));
    assert.ok(provider.capabilities.includes('Text'));
    assert.ok(provider.capabilities.every(tag => capabilities.includes(tag)));
    assert.equal(new Set(provider.capabilities).size, provider.capabilities.length);
    if (provider.baseUrl) {
      const url = new URL(provider.baseUrl);
      assert.equal(url.protocol, provider.local ? 'http:' : 'https:');
      assert.equal(url.username + url.password + url.search + url.hash, '');
      assert.ok(!url.pathname.endsWith('/chat/completions'));
    } else assert.ok(provider.urlHint || provider.label === 'OpenAI-compatible');
    if (provider.logo) assert.ok(existsSync(new URL(`../src/provider-logos/${provider.logo}.svg`, import.meta.url)));
  }
  assert.equal(providerTemplates.find(p => p.label === 'BotHub').baseUrl, 'https://bothub.chat/api/v2/openai/v1');
  assert.equal(providerTemplates.find(p => p.label === 'Ollama').template, 'ollama');
});

test('search handles aliases, URLs, case, multiple words and model tags', () => {
  assert.deepEqual(find('  GOOGLE ai studio ', []).map(p => p.label), ['Gemini']);
  assert.deepEqual(find('bothub.chat', []).map(p => p.label), ['BotHub']);
  assert.deepEqual(find('oobabooga', ['Local']).map(p => p.label), ['Text Generation WebUI']);
  assert.ok(find('image2video', []).some(p => p.label === 'Gemini'));
  assert.ok(find('embedding', []).some(p => p.label === 'OpenAI'));
  assert.deepEqual(find('gEmInI', ['Local']), []);
  assert.deepEqual(find('zzzz-no-match', []), []);
  assert.equal(find('', []).length, providerTemplates.length);
});

test('all visible filters return only matching provider offerings', () => {
  for (const filter of capabilities) {
    const results = find('', [filter]);
    assert.ok(results.length);
    assert.ok(results.every(p => p.capabilities.includes(filter)));
  }
  assert.ok(find('', ['Local']).every(p => p.local));
  assert.ok(find('openai', ['Embeddings']).every(p => p.capabilities.includes('Embeddings')));
});

test('capability filters combine, clear and preserve search constraints', () => {
  const filters = ['Embeddings', 'Image-to-video'];
  const matches = find('', filters);
  assert.ok(matches.some(provider => provider.label === 'BotHub'));
  assert.ok(matches.every(provider => filters.every(filter => provider.capabilities.includes(filter))));
  assert.deepEqual(find('bothub.chat', filters).map(p => p.label), ['BotHub']);
  assert.deepEqual(find('bothub.chat', ['Local', 'Text']), []);
  assert.equal(find('', []).length, providerTemplates.length);
});

test('saved provider branding follows known endpoints, not editable labels', () => {
  assert.equal(recognizeProvider('Personal API', 'openai-compatible', 'https://api.openai.com/v1/')?.logo, 'openai');
  assert.equal(recognizeProvider('OpenAI', 'openai-compatible', 'https://example.invalid/v1'), undefined);
  assert.equal(recognizeProvider('Local', 'ollama', 'http://localhost:11435/v1')?.logo, 'ollama');
  assert.equal(recognizeProvider('Renamed', 'openai-compatible', 'https://example.openai.azure.com/openai/v1')?.logo, 'azure');
  assert.equal(recognizeProvider('Renamed', 'openai-compatible', 'https://api.cloudflare.com/client/v4/accounts/example/ai/v1')?.logo, 'cloudflare');
  assert.equal(recognizeProvider('TabbyAPI', 'openai-compatible', 'http://127.0.0.1:5000/v1')?.label, 'TabbyAPI');
  assert.equal(recognizeProvider('LM Studio', 'openai-compatible', 'http://localhost:1235/v1')?.logo, 'lmstudio');
  assert.equal(recognizeProvider('Custom', 'openai-compatible', 'http://127.0.0.1:5000/v1'), undefined);
  assert.equal(recognizeProvider('BotHub', 'openai-compatible', 'https://bothub.chat/api/v2/openai/v1')?.label, 'BotHub');
});

test('localized capability names remain searchable alongside English aliases', () => {
  for (const [query, locale, capability] of [
    ['эмбеддинги', 'ru', 'Embeddings'],
    ['Bildverständnis', 'de', 'Vision'],
    ['文生图', 'zh-Hans', 'Text-to-image'],
    ['音声合成', 'ja', 'Speech'],
  ]) {
    const results = searchProviders(query, locale);
    assert.ok(results.length);
    assert.ok(results.every(provider => provider.capabilities.includes(capability)));
  }
  assert.deepEqual(searchProviders('image2video', 'ja'), searchProviders('image2video', 'en'));
  assert.ok(searchProviders('локально', 'ru').every(provider => provider.local));
  assert.ok(searchProviders('локально', 'ru').length);
});

test('all built-in provider descriptions and capability tags have every supported translation', async () => {
  const { messages } = await import('../../../web/ui/src/locales/index.ts');
  for (const [locale, catalog] of Object.entries(messages)) {
    if (locale === 'en') continue;
    for (const provider of providerTemplates) {
      for (const key of [provider.description, ...provider.capabilities, 'Local']) {
        assert.ok(Object.hasOwn(catalog, key), locale + ': ' + key);
      }
    }
  }
});
