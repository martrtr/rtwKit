import { useEffect, useMemo, useState, type MutableRefObject } from 'react';
import { DomainClient, DomainError } from '@rintawa/domain';
import { BridgeError } from '@rintawa/bridge';
import type { Config, Connection } from './main';
import type { ModelChoice } from './model-search';
type Inventory = { status: 'completed'; models: ModelChoice[]; omitted: number };
type Result = Inventory | { status: 'failed'; reason: string } | { status: 'pending' };
export type Probe = { state: string; models: ModelChoice[]; detail: string; omitted?: number };
export const needsAccess = (probe: Probe) => probe.state === 'Permission required' || probe.state === 'Key permission required';
export type ProbeQueue = MutableRefObject<Promise<void>>;
const waiting: Probe = { state: 'Checking', models: [], detail: 'Checking the provider model list…' };
const inactive: Probe = { state: 'Not checked', models: [], detail: 'Open the provider to check its connection.' };
export function probeFailure(code: string): Probe {
  const details: Record<string, [string, string]> = {
    'http-failed': ['Offline', 'Connection failed. Check the server address and whether it is running.'],
    'http-timeout': ['Offline', 'The server did not respond before the timeout.'],
    'http-unavailable': ['Unavailable', 'The network request could not start. Refresh to retry.'],
    'probe-busy': ['Unavailable', 'A previous model check is still closing. Refresh to retry.'],
    'http-permission-required': ['Permission required', 'Open the model list or refresh to connect to this server.'],
    'secret-read-permission-required': ['Key permission required', 'Open the model list or refresh to use the saved key.'],
    'credentials-required': ['API key required', 'Select or enter this provider’s API key.'],
    'credential-store-unavailable': ['Key unavailable', 'The local credential store is unavailable.'],
    'credentials-rejected': ['Authentication failed', 'The server rejected the API key.'],
    'invalid-api-key': ['Invalid API key', 'Enter an API key without surrounding whitespace or control characters.'],
    'save-connection-first': ['Save first', 'Save the provider before loading models with its API key. A model ID can be entered manually.'],
    'invalid-configuration': ['Not checked', 'Enter a valid API base URL.'],
    'invalid-model-list': ['Incompatible response', 'The server did not return a compatible model list. Enter a model ID manually.'],
    'model-list-too-large': ['Response too large', 'The server model list exceeds the supported limit.'],
    'model-http-status': ['Request rejected', 'The server rejected model discovery. Enter a model ID manually.'],
    'rate-limited': ['Rate limited', 'Try refreshing later.'],
  };
  const [state, detail] = details[code] ?? ['Unavailable', 'The check could not complete. Refresh to try again.'];
  return { state, detail, models: [] };
}
// One mounted Settings page serializes automatic discovery; no background monitor.
export function useModels(domain: DomainClient | null, config: Config | undefined, expected: Connection | undefined, enabled: boolean, revision: number, queue: ProbeQueue, apiKey?: string): Probe {
  const key = JSON.stringify([config && {...config, model: ''}, expected, enabled, revision, !!domain]);
  // A credential change invalidates results without copying secret bytes into
  // serialized cache keys, probe state or diagnostic metadata.
  const identity = useMemo(() => ({}), [key, apiKey]);
  const [value, setValue] = useState<{ identity: object; probe: Probe } | null>(null);
  useEffect(() => {
    if (!domain || !config || !enabled) return;
    let disposed = false; let operation: string | undefined; let releasing: Promise<void> | undefined;
    const release = () => {
      if (operation) {
        const id = operation; operation = undefined;
        releasing = (async () => {
          for (let attempt = 0; attempt < 5; attempt++) {
            try { await domain.request('release', {operation: id}); return; }
            catch (error) {
              // Closing a read-only probe is safe to repeat if its reply was lost.
              if (!(error instanceof DomainError || error instanceof BridgeError) || !['unavailable', 'limit-exceeded'].includes(error.code)) return;
              await new Promise(resolve => setTimeout(resolve, 80));
            }
          }
        })();
      }
      return releasing ?? Promise.resolve();
    };
    const apply = (probe: Probe) => { if (!disposed) setValue({ identity, probe }); };
    const run = async () => {
      if (disposed) return;
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const admitted = await domain.request<{ operation: string }>('begin-models', { config, ...(expected ? { expected } : {}), ...(apiKey ? {apiKey} : {}) });
            operation = admitted.operation; break;
          } catch (error) {
            if (disposed) return;
            if (!(error instanceof DomainError) || error.code !== 'probe-busy' || attempt >= 4) throw error;
            await new Promise(resolve => setTimeout(resolve, 80));
          }
          if (disposed) return;
        }
        while (!disposed) {
          const result = await domain.request<Result>('status', { operation });
          if (result.status === 'completed') { apply({ state: 'Models loaded', detail: `${result.models.length} models available. This checks discovery only; inference access and quota are not verified.`, models: result.models, omitted: result.omitted }); return; }
          if (result.status === 'failed') { apply(probeFailure(result.reason)); return; }
          await new Promise(resolve => setTimeout(resolve, 80));
        }
      } catch (error) {
        apply(probeFailure(error instanceof DomainError || error instanceof BridgeError ? error.code : 'unavailable'));
      } finally { await release(); }
    };
    const timer = setTimeout(() => { queue.current = queue.current.then(run, run); }, 400);
    return () => { disposed = true; clearTimeout(timer); void release(); };
  }, [domain, identity, queue]);
  if (!enabled) return inactive;
  if (!config?.baseUrl.trim()) return { ...inactive, detail: 'Enter an API base URL to load models.' };
  return value?.identity === identity ? value.probe : waiting;
}
export function ConnectionState({ probe }: { probe: Probe }) {
  return <span className={`ai-connectivity ${probe.state.toLowerCase().replaceAll(' ', '-')}`} title={probe.detail} role="status"><i />{probe.state}</span>;
}
