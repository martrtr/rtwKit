import type { Client } from '@rintawa/bridge';
import type { DomainClient } from '@rintawa/domain';
import { domainRead } from './read';

export type HubAccess = { hubStatistics: boolean; hubMissingAccess: string[] };

export function requestHubAccess(client: Client, runtime: string[]) {
  return client.request('ui.request-permissions', {
    componentId: 'backend', reuseAcrossScopes: false, runtime, httpOrigins: [], secretRead: [],
  });
}

export async function offerHubAccess(client: Client, api: DomainClient, signal: AbortSignal) {
  const key = 'hub-access-offered';
  const state = await client.request('ui.state.get') as Record<string, string> | null;
  if (state?.[key]) return;
  const { hubStatistics, hubMissingAccess } = await domainRead<HubAccess>(api, 'settings', {}, signal);
  if (signal.aborted || !hubStatistics || !hubMissingAccess?.length) return;
  await requestHubAccess(client, hubMissingAccess);
  await client.request('ui.state.set', { state: { ...state, [key]: 'true' } });
}
