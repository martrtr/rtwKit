export type Artifact = { hubId?: string | null; digest: string; content: string | null; name: string; version: string | null; subject: string | null; error?: string | null };
type Page = { items: Artifact[]; next: string | null };

/** Follow the Host's opaque newest-first cursor, retaining exact builds in order. */
export async function readInventory(read: (after: string | null) => Promise<Page>, signal?: AbortSignal): Promise<Artifact[]> {
  const items = new Map<string, Artifact>(), cursors = new Set<string>();
  let after: string | null = null;
  do {
    signal?.throwIfAborted();
    const page = await read(after);
    signal?.throwIfAborted();
    for (const item of page.items) if (!items.has(item.digest)) items.set(item.digest, item);
    after = page.next;
    if (after) {
      if (cursors.has(after)) throw Error('Invalid inventory cursor');
      cursors.add(after);
    }
  } while (after);
  return [...items.values()];
}

// Same retention groups as cleanup_step. A template or an invalid row is never a candidate.
export function olderBuilds(items: Artifact[], used: Set<string>) {
  const newest = new Set<string>();
  return items.filter(item => {
    if (item.error || item.content !== 'rintawa.extension@1' || !item.subject ||
        !/^sha256:[a-f0-9]{64}$/.test(item.digest)) return false;
    const group = JSON.stringify([item.subject, item.hubId ?? null]);
    if (newest.has(group)) return !used.has(item.digest);
    newest.add(group);
    return false;
  });
}
