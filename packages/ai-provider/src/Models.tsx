import { t } from '@rintawa/ui/i18n';
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { DomainClient, DomainError } from '@rintawa/domain';
import { BridgeError } from '@rintawa/bridge';
import type { Config, Connection } from './main';
import type { ModelChoice } from './model-search';
type Inventory = { status: 'completed'; models: ModelChoice[]; omitted: number };
type Result = Inventory | { status: 'failed'; reason: string } | { status: 'pending' };
export type ProbeQueue = MutableRefObject<Promise<void>>;
export { needsAccess, probeDetail, type Probe } from './model-probe';
import { inactive, waiting, probeFailure, probeDetail, type Probe } from './model-probe';
// One mounted Settings page serializes automatic discovery; no background monitor.
export function useModels(domain: DomainClient | null, config: Config | undefined, expected: Connection | undefined, enabled: boolean, revision: number, queue: ProbeQueue, connectionId?: string, apiKey?: string, credentialChoice?: string | null, localOnly?: boolean, credentialEpoch = 0, showInventory = true, manualRefresh = 0): Probe {
  const key = JSON.stringify([config && {...config, model: ''}, expected, enabled, revision, manualRefresh, !!domain]);
  const previousManual = useRef(manualRefresh);
  // A credential change invalidates results without copying secret bytes into
  // serialized cache keys, probe state or diagnostic metadata.
  const identity = useMemo(() => ({}), [key, apiKey, credentialChoice, credentialEpoch]);
  const context = useMemo(() => ({}), [domain, connectionId, localOnly, config?.baseUrl, config?.requiresApiKey, apiKey, credentialChoice, credentialEpoch]);
  const [last, setLast] = useState<{context: object; inventory: Inventory} | null>(null);
  const savedContext = !!expected && !apiKey && credentialChoice === undefined;
  const [value, setValue] = useState<{ identity: object; probe: Probe } | null>(null);
  useEffect(() => {
    if (!domain || !config || !enabled) return;
    let disposed = false;
    // The backend verifies the authoritative provider and current bound key
    // before returning a durable inventory. Draft secrets never enter storage.
    const readCache = async () => {
      if (!savedContext || !showInventory) return;
      try {
        const inventory = await domain.request<Inventory | null>('cached-models', {config, expected});
        if (!disposed) setLast(inventory ? {context, inventory} : null);
      } catch { if (!disposed) setLast(null); }
    };
    const cacheRead = readCache();
    let operation: string | undefined; let releasing: Promise<void> | undefined;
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
      await cacheRead;
      if (disposed) return;
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const admitted = await domain.request<{ operation: string }>('begin-models', { config, ...(expected && (credentialChoice === undefined || apiKey) ? { expected } : {}), ...(apiKey ? {apiKey} : {}), ...(!savedContext && connectionId ? {draftId: connectionId, draftLocalOnly: !!localOnly} : {}) });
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
          if (result.status === 'completed') {
            if (!disposed) setLast({context, inventory: result});
            apply({ state: 'Models loaded', detail: '{count} models available. This checks discovery only; inference access and quota are not verified.', detailCount: result.models.length, models: result.models, omitted: result.omitted });
            return;
          }
          if (result.status === 'failed') { if (!disposed && (result.reason === 'credentials-rejected' || result.reason === 'configuration-changed')) setLast(null); apply(probeFailure(result.reason)); return; }
          await new Promise(resolve => setTimeout(resolve, 80));
        }
      } catch (error) {
        const code = error instanceof DomainError || error instanceof BridgeError ? error.code : 'unavailable';
        if (!disposed && ['credentials-required', 'secret-read-permission-required', 'configuration-changed'].includes(code)) setLast(null);
        apply(probeFailure(code));
      } finally { await release(); }
    };
    const immediate = previousManual.current !== manualRefresh;
    previousManual.current = manualRefresh;
    const timer = setTimeout(() => { queue.current = queue.current.then(run, run); }, immediate ? 0 : 700);
    return () => { disposed = true; clearTimeout(timer); void release(); };
  }, [domain, identity, queue, context, savedContext, showInventory, manualRefresh]);
  if (!enabled) return inactive;
  if (!config?.baseUrl.trim()) return { ...inactive, detail: 'Enter an API base URL to load models.' };
  const probe = value?.identity === identity ? value.probe : waiting;
  const cached = last?.context === context ? last.inventory : undefined;
  return cached && probe.state !== 'Models loaded' ? {
    ...probe, models: cached.models, omitted: cached.omitted,
    showingCached: true,
  } : probe;
}
export function ConnectionState({ probe }: { probe: Probe }) {
  const detail = probeDetail(probe);
  return <span className={`ai-connectivity ${probe.state.toLowerCase().replaceAll(' ', '-')}`} title={detail} role="status"><i />{t(probe.state)}</span>;
}
