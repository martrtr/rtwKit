import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import type { Nodes, Root } from 'mdast';
import type { Plugin } from 'unified';
export const markdownPlugins = [remarkGfm, remarkBreaks];

/** Complete only open inline delimiters at the end of displayed text.
 * Let CommonMark determine whether each proposed delimiter is actually markup.
 * Only the render file changes; stored message text is untouched.
 */
export const remarkOpenDelimiters: Plugin<[], Root> = function () {
  const parse = (source: string) => this.parse(source) as Root;
  return (tree, file) => {
    let source = String(file.value);
    let current = tree;
    for (let attempt = 0; attempt < 8; attempt++) {
      const end = source.trimEnd().length;
      let block: Nodes = current;
      while (block.type !== 'paragraph' && block.type !== 'heading' && 'children' in block && block.children.length) {
        block = block.children[block.children.length - 1];
      }
      if ((block.type !== 'paragraph' && block.type !== 'heading') || (block.position?.end.offset ?? -1) < end) break;
      const candidates: { start: number; marker: string }[] = [];
      const collect = (node: Nodes) => {
        if (node.type === 'text') {
          const start = node.position?.start.offset, finish = node.position?.end.offset;
          if (start === undefined || finish === undefined) return;
          for (const match of source.slice(start, finish).matchAll(/\*+|_+|~+|\x60+/g)) {
            const marker = match[0];
            if (marker.length > 3 || (marker.startsWith('~') && marker !== '~~')) continue;
            const offset = start + match.index!;
            // Delimiters followed by whitespace cannot open emphasis.
            if (!marker.startsWith('\x60') && !/\S/.test(source[offset + marker.length] ?? '')) continue;
            candidates.push({start:offset,marker});
          }
        } else if (node.type !== 'link' && node.type !== 'linkReference' && 'children' in node) {
          node.children.forEach(collect);
        }
      };
      collect(block);
      let completed = false;
      const recent = candidates.slice(-16).reverse();
      // An unfinished inline code span can contain literal asterisks.
      recent.sort((a,b)=>Number(b.marker.startsWith('\x60'))-Number(a.marker.startsWith('\x60')));
      for (const {start, marker} of recent) {
        const proposed = source.slice(0, end) + marker + source.slice(end);
        const parsed = parse(proposed);
        const closes = (node: Nodes): boolean =>
          (['emphasis','strong','delete','inlineCode'].includes(node.type) &&
            node.position?.start.offset === start && node.position?.end.offset === end + marker.length) ||
          ('children' in node && node.children.some(closes));
        if (!closes(parsed)) continue;
        current = parsed; source = proposed; completed = true; break;
      }
      if (!completed) break;
    }
    if (current !== tree) {
      tree.children = current.children;
      file.value = source;
    }
  };
};
