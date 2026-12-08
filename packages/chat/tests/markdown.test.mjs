import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { inlineAttachmentIds } from '../src/markdown.ts';
import { markdownPlugins } from '@rintawa/ui/markdown-syntax';

test('CommonMark and GFM produce semantic React markup while raw HTML is ignored', () => {
  const source = '# Title\n\n**bold** *em* ~~strike~~\nnext line\n\n> quote\n\n- [x] task\n- [ ] todo\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n`code`\n\n~~~js\nconst x = 1;\n~~~\n\n<script>ignored</script>';
  const html = renderToStaticMarkup(createElement(Markdown,{remarkPlugins:markdownPlugins,skipHtml:true,children:source}));
  for (const tag of ['h1','strong','em','del','br','blockquote','input','table','pre','code']) assert.match(html,new RegExp('<'+tag+'(?:[ />])'));
  assert.doesNotMatch(html, /<script|ignored/);
});
test('only real image nodes suppress duplicate attachment previews', () => {
  const id='00000000-0000-4000-8000-000000000001';
  const other='00000000-0000-4000-8000-000000000002';
  assert.deepEqual([...inlineAttachmentIds('![portrait](attachment:'+id+')\n\n`![example](attachment:'+other+')`')],[id]);
  assert.deepEqual([...inlineAttachmentIds('`![example](attachment:'+other+')')],[]);
  assert.deepEqual([...inlineAttachmentIds('![portrait][p]\n\n[p]: attachment:'+id)],[id]);
});

import { rehypeRoleplay } from '../src/roleplay.ts';
test('roleplay quote colors preserve italics and skip code and links',()=>{
  const text='*She smiled.* «Hello, **friend**!» “Yes.” "Good."\n— Привет!\n\n`"code"` [\"link\"](https://example.com)';
  const html=renderToStaticMarkup(createElement(Markdown,{remarkPlugins:markdownPlugins,rehypePlugins:[rehypeRoleplay],skipHtml:true,children:text}));
  assert.match(html,/<em>She smiled\.<\/em>/);
  assert.match(html,/<span class="rtw-dialogue">«Hello, <\/span><strong><span class="rtw-dialogue">friend<\/span><\/strong><span class="rtw-dialogue">!»<\/span>/);
  assert.match(html,/<span class="rtw-dialogue">“Yes\.”<\/span>/);
  assert.match(html,/<span class="rtw-dialogue">— Привет!<\/span>/);
  assert.match(html,/<code>&quot;code&quot;<\/code>/);
  assert.match(html,/<a href="https:\/\/example.com">&quot;link&quot;<\/a>/);
});

import { remarkOpenDelimiters } from '@rintawa/ui/markdown-syntax';
const chatMarkdown = text => renderToStaticMarkup(createElement(Markdown,{
  remarkPlugins:[remarkOpenDelimiters,...markdownPlugins],
  rehypePlugins:[[rehypeRoleplay,{openQuotes:true}]],skipHtml:true,children:text
}));
test('Chat styles unfinished inline formatting in both saved and live messages',()=>{
  const saved="*The Claymore Manor library remains undisturbed, its heavy oak doors shutting out the bustle of the estate. A faint trace of Charlotte's perfume—dark roses and vanilla—lingers where she had been sitting earlier,";
  assert.equal(chatMarkdown(saved),'<p><em>'+saved.slice(1).replaceAll("'", '&#x27;')+'</em></p>');
  assert.match(chatMarkdown('*Alice '),/<em>Alice<\/em>/);
  assert.equal(chatMarkdown('**Bold'),'<p><strong>Bold</strong></p>');
  assert.equal(chatMarkdown('*Narration **important'),'<p><em>Narration <strong>important</strong></em></p>');
  assert.equal(chatMarkdown('~~unfinished'),'<p><del>unfinished</del></p>');
  assert.match(chatMarkdown('*First line\nsecond line'),/<em>First line<br\/>\nsecond line<\/em>/);
  assert.match(chatMarkdown('“Hello, **friend'),/<span class="rtw-dialogue">“Hello, <\/span><strong><span class="rtw-dialogue">friend/);
});
test('display completion preserves literal delimiters, code, links and standard Markdown opt-out',()=>{
  assert.equal(chatMarkdown('\\*literal'),'<p>*literal</p>');
  assert.equal(chatMarkdown('a_b'),'<p>a_b</p>');
  assert.equal(chatMarkdown('a * b'),'<p>a * b</p>');
  assert.equal(chatMarkdown('`*example'),'<p><code>*example</code></p>');
  assert.equal(chatMarkdown('`*code`'),'<p><code>*code</code></p>');
  assert.equal(chatMarkdown('[*literal](https://example.com)'),'<p><a href="https://example.com">*literal</a></p>');
  assert.match(renderToStaticMarkup(createElement(Markdown,{remarkPlugins:markdownPlugins,children:'*unfinished'})),/\*unfinished/);
});
