import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { remarkOpenDelimiters } from '@rintawa/ui/markdown-syntax';
import { visit } from 'unist-util-visit';

export const attachmentUrl = /^attachment:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkOpenDelimiters);

/** Find actual Markdown image nodes, not examples inside code or escaped prose. */
export function inlineAttachmentIds(text: string): Set<string> {
  const tree = parser.runSync(parser.parse(text), { value: text });
  const result = new Set<string>();
  const definitions = new Map<string, string>();
  const add = (url: string) => { const match = attachmentUrl.exec(url); if (match) result.add(match[1]); };
  visit(tree, 'definition', node => { if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url); });
  visit(tree, 'image', node => add(node.url));
  visit(tree, 'imageReference', node => { const url = definitions.get(node.identifier); if (url) add(url); });
  return result;
}

export function attachmentImageMarkdown(name: string, id: string): string {
  return `![${name.replace(/[\\[\]]/g, '\\$&')}](attachment:${id})`;
}
