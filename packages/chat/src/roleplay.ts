import type { Element, Root, Text } from 'hast';

// Work on the parsed HTML tree, not Markdown source: emphasis, links, and
// inline code keep their native structure, and literal code is never colored.
const blocks = new Set(['p','li','td','th','h1','h2','h3','h4','h5','h6']);
const containers = new Set(['blockquote','ul','ol','table','thead','tbody','tr','div','section']);
const opaque = new Set(['a','code','pre','img','input']);
const quotePattern = /"[^"\n\u0000]+"|«[^»\n\u0000]+»|“[^”\n\u0000]+”|„[^“\n\u0000]+“|‘[^’\n\u0000]+’|(?<![\p{L}\p{N}])'[^'\n\u0000]+'(?![\p{L}\p{N}])|「[^」\n\u0000]+」|『[^』\n\u0000]+』|(?:^|(?<=\n))[ \t]*[—–][ \t]+[^\n\u0000]+/gu;

const partialQuotePattern = /"[^"\n\u0000]+$|«[^»\n\u0000]+$|“[^”\n\u0000]+$|„[^“\n\u0000]+$|‘[^’\n\u0000]+$|(?<![\p{L}\p{N}])'[^'\n\u0000]+$|「[^」\n\u0000]+$|『[^』\n\u0000]+$/u;

export function rehypeRoleplay({openQuotes = false}: {openQuotes?:boolean} = {}) {
  return (tree: Root) => {
    const walk = (node: Root | Element) => {
      if (node.type === 'element' && opaque.has(node.tagName)) return;
      if (node.type === 'element' && blocks.has(node.tagName)) {
        let prose = '';
        const leaves: { parent: Element; index: number; node: Text; start: number }[] = [];
        const collect = (parent: Element) => {
          parent.children.forEach((child, index) => {
            if (child.type === 'text') {
              leaves.push({ parent, index, node: child, start: prose.length });
              prose += child.value;
            } else if (child.type === 'element') {
              if (child.tagName === 'br') prose += '\n';
              else if (opaque.has(child.tagName) || blocks.has(child.tagName) || containers.has(child.tagName)) prose += '\u0000';
              else collect(child);
            }
          });
        };
        collect(node);
        const ranges = Array.from(prose.matchAll(quotePattern), m => [m.index!, m.index! + m[0].length] as const);
        if (openQuotes) {
          const from = ranges.at(-1)?.[1] ?? 0;
          const pending = partialQuotePattern.exec(prose.slice(from));
          if (pending) ranges.push([from + pending.index, prose.length]);
        }
        // Reverse order keeps sibling indices valid when replacing text nodes.
        for (const leaf of leaves.reverse()) {
          const end = leaf.start + leaf.node.value.length;
          const matches = ranges.filter(([a,b]) => a < end && b > leaf.start);
          if (!matches.length) continue;
          let cursor = 0;
          const parts: (Text | Element)[] = [];
          for (const [a,b] of matches) {
            const from = Math.max(0,a-leaf.start), to = Math.min(leaf.node.value.length,b-leaf.start);
            if (from > cursor) parts.push({type:'text',value:leaf.node.value.slice(cursor,from)});
            parts.push({type:'element',tagName:'span',properties:{className:['rtw-dialogue']},children:[{type:'text',value:leaf.node.value.slice(from,to)}]});
            cursor = to;
          }
          if (cursor < leaf.node.value.length) parts.push({type:'text',value:leaf.node.value.slice(cursor)});
          leaf.parent.children.splice(leaf.index,1,...parts);
        }
        // A list item may contain paragraphs or nested lists. Process those
        // blocks independently, not the already highlighted inline spans.
        for (const child of node.children) if(child.type==='element' && (blocks.has(child.tagName)||containers.has(child.tagName))) walk(child);
        return;
      }
      for (const child of node.children) if(child.type==='element') walk(child);
    };
    walk(tree);
  };
}
