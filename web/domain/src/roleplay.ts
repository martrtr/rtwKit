import type { Caller, Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from './index.ts';

export type RoleplayRoles = { playerId: string; narratorId: string };
const characterId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function readRoleplayRoles(client: Client, signal?: AbortSignal): Promise<RoleplayRoles | null> {
  const providers = await client.request('runtime-context.selected-providers', {
    id: 'rintawa.roleplay.workflow', version: 2,
  }) as Caller[];
  if (providers.length === 0) return null;
  if (providers.length !== 1) throw new DomainError('ambiguous-owner');
  const domain = new DomainClient({
    query: (point, payload, abort) => client.queryPeer(point, payload, providers[0], abort),
  }, 'rintawa/roleplay/v2');
  const roles = await domain.request<RoleplayRoles>('get-roles', {}, signal);
  if (typeof roles?.playerId !== 'string' || !characterId.test(roles.playerId)
    || typeof roles.narratorId !== 'string' || !characterId.test(roles.narratorId)
    || roles.playerId === roles.narratorId) throw new DomainError('protocol-error');
  return roles;
}
