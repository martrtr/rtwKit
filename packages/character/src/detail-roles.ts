import { parseUniqueJson, type Client } from '@rintawa/bridge';
import { isCustomCharacterRole } from '@rintawa/ui/contributions';

export async function readCharacterRoles(client: Client, characterId: string, signal: AbortSignal) {
  const request = new TextEncoder().encode(JSON.stringify({ method: 'list', characterId }));
  const replies = await client.querySourced('rintawa/character/roles/v1', request, signal);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const roles = new Set<string>();
  for (const {payload} of replies) {
    try {
      if (payload.length > 4096) continue;
      const reply = parseUniqueJson(decoder.decode(payload)) as {roles?: unknown};
      if (!Array.isArray(reply?.roles) || reply.roles.length > 32 || !reply.roles.every(isCustomCharacterRole)) continue;
      for (const role of reply.roles) roles.add(role);
    } catch { /* Invalid replies add no roles. */ }
  }
  return roles;
}
