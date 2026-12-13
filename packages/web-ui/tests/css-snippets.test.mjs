import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_CSS_SNIPPET_BYTES } from '../../../web/bridge/src/index.ts';
import { activeCssSnippets, cssSnippetIntent, disableCssSnippets, parseCssSnippets } from '../src/css-snippets.ts';

test('existing CSS themes retain their order and the active choice', () => {
  const sheets = [
    { id: 'one', name: 'One', css: 'body { color: red; }' },
    { id: 'two', name: 'Two', css: 'body { color: blue; }' },
  ];
  const oversized = { id: 'oversized', name: 'Oversized', css: '界'.repeat(Math.ceil(MAX_CSS_SNIPPET_BYTES / 3) + 1) };
  assert.deepEqual(parseCssSnippets({ activeId: 'two', themes: [null, ...sheets, oversized] }), [
    { ...sheets[0], enabled: false }, { ...sheets[1], enabled: true },
  ]);
});

test('each snippet persists independently and CSS recovery preserves files even if storage fails', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let data;
  let available = true;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => data, setItem: (_, value) => {
      if (!available) throw new DOMException('storage full', 'QuotaExceededError');
      data = value;
    } },
  });
  const create = (name, css) => cssSnippetIntent({ action:'save', id:null, name, css }).snippet;
  const toggle = (id, enabled) => cssSnippetIntent({ action:'toggle', id, enabled });
  try {
    const first = create('First', 'body { color: red; }');
    const second = create('Second', '@namespace svg url(http://www.w3.org/2000/svg); svg|circle { fill: blue; }');
    assert.deepEqual(activeCssSnippets(), []);
    toggle(first.id, true);
    toggle(second.id, true);
    assert.deepEqual(activeCssSnippets(), [first.css, second.css]);
    cssSnippetIntent({ action:'move', id:second.id, offset:-1 });
    assert.deepEqual(activeCssSnippets(), [second.css, first.css]);
    const edit = cssSnippetIntent({ action:'save', id:first.id, name:'Renamed', css:'body { color: green; }' });
    assert.equal(edit.snippet.enabled, true);
    assert.equal(edit.snippets[1].name, 'Renamed');
    assert.ok(edit.snippets.every(row => !('css' in row)), 'lists contain only metadata');
    assert.deepEqual(parseCssSnippets(JSON.parse(data)).map(row => row.enabled), [true, true]);
    toggle(second.id, false);
    assert.deepEqual(activeCssSnippets(), [edit.snippet.css]);
    available = false;
    assert.throws(() => toggle(first.id, false), { code: 'unavailable' });
    assert.deepEqual(activeCssSnippets(), [edit.snippet.css]);
    disableCssSnippets();
    assert.deepEqual(activeCssSnippets(), []);
    assert.equal(cssSnippetIntent({ action:'list' }).snippets.length, 2);
    available = true;
    cssSnippetIntent({ action:'delete', id:first.id });
    assert.deepEqual(parseCssSnippets(JSON.parse(data)).map(row => [row.id, row.enabled]), [[second.id, false]]);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});
