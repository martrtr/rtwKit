/** Observation of a generic run over the existing application transport. */
import { BridgeError, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from './index.ts';
export type ExecutionOperation = { operation: string };
export type ExecutionProgress = { sequence: string; callId: string; kind: string; schema: string; value: unknown };
export type ExecutionReport = { status: 'pending' | 'completed' | 'failed' | 'cancelled' | 'partial' | 'unknown'; progress: ExecutionProgress[]; next: string | null; result: unknown; error: { code: string; outcome: 'not-started' | 'partial' | 'unknown' } | null };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const decimal = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= 18446744073709551615n;
function invalid(): never { throw new DomainError('execution-protocol-error'); }
function report(v: unknown): ExecutionReport {
  if (!record(v) || Object.keys(v).length !== 5 || !['pending', 'completed', 'failed', 'cancelled', 'partial', 'unknown'].includes(String(v.status)) || !Array.isArray(v.progress) || v.progress.length > 32 || !('result' in v) || !('error' in v) || !(v.next === null || decimal(v.next))) invalid();
  let previous = -1n;
  for (const row of v.progress) {
    if (!record(row) || Object.keys(row).length !== 5 || !decimal(row.sequence) || BigInt(row.sequence) <= previous || typeof row.callId !== 'string' || typeof row.kind !== 'string' || typeof row.schema !== 'string' || !('value' in row)) invalid();
    previous = BigInt(row.sequence);
  }
  if (v.next !== (v.progress.length ? v.progress.at(-1).sequence : null)) invalid();
  if (v.error !== null && (!record(v.error) || Object.keys(v.error).length !== 2 || typeof v.error.code !== 'string' || v.error.code.length > 256 || !['not-started', 'partial', 'unknown'].includes(String(v.error.outcome)))) invalid();
  return v as unknown as ExecutionReport;
}
function stopped(signal?: AbortSignal): void { if (signal?.aborted) throw new DOMException('Run observation stopped', 'AbortError'); }
async function pause(signal?: AbortSignal): Promise<void> {
  stopped(signal);
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new DOMException('Run observation stopped', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, 40);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
export class ExecutionClient {
  readonly domain: DomainClient;
  constructor(client: Pick<Client, 'query'>) { this.domain = new DomainClient(client, 'rintawa/execution/v1'); }
  async describe(signal?: AbortSignal): Promise<unknown> { return this.domain.request('describe', {}, signal); }
  async begin(profileId: string, inputSchema: string, input: unknown): Promise<ExecutionOperation> {
    // Never retry begin: losing its acknowledgement does not imply zero effects.
    const value = await this.domain.request('begin', { profileId, inputSchema, input });
    if (!record(value) || value.status !== 'pending' || typeof value.operation !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.operation)) invalid();
    return { operation: value.operation };
  }
  async status(operation: ExecutionOperation, after: string | null, signal?: AbortSignal): Promise<ExecutionReport> { return report(await this.domain.request('status', { operation: operation.operation, after }, signal)); }
  async cancel(operation: ExecutionOperation): Promise<void> { await this.domain.request('cancel', { operation: operation.operation }); }
  async release(operation: ExecutionOperation): Promise<void> {
    // Existing bounded cleanup handling; this does not start/replay a run.
    await this.domain.release({ operation: operation.operation, itemIds: [] });
  }
  async wait(operation: ExecutionOperation, signal?: AbortSignal, progress?: (row: ExecutionProgress) => void): Promise<ExecutionReport> {
    let after: string | null = null, delivered = -1n;
    const deadline = performance.now() + 150_000;
    for (;;) {
      stopped(signal);
      if (performance.now() >= deadline) throw new DomainError('execution-observation-timeout');
      let value: ExecutionReport;
      try { value = await this.status(operation, after, signal); }
      catch (error) {
        if (error instanceof DomainError && error.code === 'cursor-expired') { after = null; continue; }
        if ((error instanceof DomainError || error instanceof BridgeError) && ['unavailable', 'queue-full', 'limit-exceeded'].includes(error.code)) { await pause(signal); continue; }
        throw error;
      }
      for (const row of value.progress) {
        if (after !== null && BigInt(row.sequence) <= BigInt(after)) invalid();
        if (BigInt(row.sequence) > delivered) { progress?.(row); delivered = BigInt(row.sequence); }
      }
      if (value.progress.length) { after = value.next; continue; }
      if (value.status !== 'pending') return value;
      await pause(signal);
    }
  }
}
