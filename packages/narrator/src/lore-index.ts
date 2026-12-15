type Limitation = {path:string; entry?:number};
const entryReasons = new Map([
  ['extensions','Entry extensions'], ['use_regex','Regular expressions'],
  ['position','Insertion position'], ['decorators','Decorators'],
]);
export function groupLimitations(paths:string[]) {
  const grouped = new Map<string,Limitation[]>();
  for (const path of paths) {
    const match = /^character_book\.entries\[(\d+)\]\.(.+)$/.exec(path);
    const reason = match?.[2] ?? path;
    const key = reason.endsWith(':limit') ? 'Size limits'
      : reason.endsWith(':adjusted') ? 'Adjusted values'
      : reason.includes(':{{') || reason.endsWith(':unterminated-macro') ? 'Unsupported macros'
      : match ? entryReasons.get(reason) ?? 'Lorebook'
      : path.startsWith('character_book.') ? 'Lorebook' : 'Card settings';
    const items = grouped.get(key) ?? [];
    items.push({path,entry:match ? Number(match[1]) : undefined});
    grouped.set(key,items);
  }
  return Array.from(grouped,([label,items])=>({label,items})).sort((a,b)=>b.items.length-a.items.length);
}
