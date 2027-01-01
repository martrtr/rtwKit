export type VersionAction = 'edit' | 'regenerate' | 'resume' | 'delete' | 'truncate';
export type Conversation = {
  trash?: { trashed: boolean; revision: string };
  title: string;
  revision: string;
  lastEntryId: string | null;
  version?: { root: string; parent: string; action: VersionAction; target: string; alternative: string | null };
};
export type ConversationRow = { id: string; conversation: Conversation };

export function restoreSelection(rows: ConversationRow[], candidates: (string | null | undefined)[]) {
  const byId = new Map(rows.map(row => [row.id, row.conversation]));
  for (const id of candidates) {
    if (!id) continue;
    const conversation = byId.get(id);
    if (!conversation) continue;
    const root = byId.get(conversation.version?.root ?? id);
    if (root && !root.trash?.trashed) return id;
  }
  return null;
}

export function splitTrash(rows: ConversationRow[], selected: string|null) {
  const groups=groupChats(rows,selected);
  const trash:ConversationRow[]=[];
  for(const row of rows){
    if(row.conversation.version || !row.conversation.trash?.trashed)continue;
    groups.delete(row.id);
    trash.push(row);
  }
  return {groups,trash};
}

export function groupChats(rows: ConversationRow[], selected: string | null) {
  const groups = new Map<string, ConversationRow[]>();
  for (const row of rows) {
    const { version, revision } = row.conversation;
    // A failed generation has no new message to switch to.
    if (row.id !== selected && revision === '1' && version &&
        (version.action === 'resume' || version.action === 'regenerate')) continue;
    const root = version?.root ?? row.id;
    const group = groups.get(root);
    if (group) group.push(row);
    else groups.set(root, [row]);
  }
  return groups;
}

export type Alternative = { message: string; chat: string };

// Entry IDs change on each fork. Immutable message IDs survive in every retained prefix.
export function messageVersions(rows: ConversationRow[]) {
  const origins = new Map<string, string>();
  const choices = new Map<string, Alternative>();
  for (const { id, conversation: { version } } of rows) {
    if (!version?.alternative) continue;
    const { target, alternative, parent } = version;
    origins.set(alternative, target);
    if (!choices.has(target)) choices.set(target, { message: target, chat: parent });
    choices.set(alternative, { message: alternative, chat: id });
  }
  const groups = new Map<string, Alternative[]>();
  const result = new Map<string, Alternative[]>();
  for (const option of choices.values()) {
    let root = option.message;
    while (origins.has(root)) root = origins.get(root)!;
    if (root !== option.message) origins.set(option.message, root);
    let group = groups.get(root);
    if (!group) {
      group = [choices.get(root)!];
      groups.set(root, group);
    }
    if (root !== option.message) group.push(option);
    result.set(option.message, group);
  }
  return result;
}
