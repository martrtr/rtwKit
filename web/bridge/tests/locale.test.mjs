import assert from 'node:assert/strict';
import test from 'node:test';
import { getLocale, getLocalePreference, normalizeLocale, setActiveLocaleScope, setLocalePreference, setSystemLocaleSource, subscribeLocale } from '../src/locale.ts';

test('language resolution follows browser, global, and World scopes', () => {
  const data = new Map();
  const oldStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  let changes = 0;
  const stop = subscribeLocale(() => changes++);
  try {
    setSystemLocaleSource(() => ['zz-ZZ', 'fr-FR']);
    assert.equal(getLocale(null), 'fr');
    assert.equal(getLocale('world-1'), 'fr');
    setLocalePreference(null, 'ru');
    assert.equal(getLocale('world-1'), 'ru');
    setLocalePreference('world-1', 'ja');
    assert.equal(getLocalePreference('world-1'), 'ja');
    assert.equal(getLocale('world-1'), 'ja');
    assert.equal(getLocale('world-2'), 'ru');
    setSystemLocaleSource(() => ['es-MX']);
    assert.equal(getLocale('world-2'), 'ru');
    setActiveLocaleScope('world-1');
    assert.equal(getLocale(), 'ja');
    assert.equal(getLocale(null), 'ru');
    setLocalePreference('world-1', null);
    assert.equal(getLocale(), 'ru');
    setLocalePreference(null, null);
    assert.equal(getLocale('world-2'), 'es');
    setSystemLocaleSource(() => ['xx']);
    assert.equal(getLocale(), 'en');
    assert.ok(changes >= 4);
    assert.equal(normalizeLocale('ptolemy'), null);
    assert.equal(normalizeLocale('pt-PT'), 'pt-BR');
  } finally {
    stop(); setActiveLocaleScope(null); setSystemLocaleSource(() => ['en']);
    if (oldStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldStorage;
  }
});

test('failed preference write reports failure', () => {
  const oldStorage = globalThis.localStorage;
  globalThis.localStorage = { setItem() { throw new Error('storage unavailable'); } };
  try { assert.throws(() => setLocalePreference(null, 'de'), /storage unavailable/); }
  finally { if (oldStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldStorage; }
});
