const encoder = new TextEncoder();
// One generated suffix, even when forking an already generated branch.
// Strip the previously shipped exact action suffixes only when deriving a new title.
const generatedTail = /(?: · (?:#[0-9A-F]{6}|Branch|Edited|Deleted message|Until here|Regenerated))+$/;
export function branchTitle(source: string, conversationId: string): string {
  const suffix = ' · #' + conversationId.replaceAll('-', '').slice(-6).toUpperCase();
  const base = source.replace(generatedTail, '').trim() || 'Conversation';
  // Preserve Unicode code points and the owner's 256 UTF-8 byte title bound.
  let title = '';
  const budget = 256 - encoder.encode(suffix).length;
  let used=0;
  for (const point of base) {
    const size=encoder.encode(point).length;
    if(used+size>budget)break;
    title+=point;used+=size;
  }
  return title.trimEnd() + suffix;
}
