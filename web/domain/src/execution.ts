/** Observation of a generic run over the existing application transport. */
import { BridgeError, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from './index.ts';
export type ExecutionOperation = { operation: string; deadlineMillis: number };
export class ExecutionAdmissionUnknown extends Error {
  readonly operation:string;
  readonly code='execution-admission-unknown';
  readonly outcome='unknown';
  constructor(operation: string) { super('execution-admission-unknown'); this.name='ExecutionAdmissionUnknown'; this.operation=operation; }
}
const operationToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');

export type ExecutionProgress = { sequence: string; callId: string; kind: string; schema: string; value: unknown };
export type ExecutionReport = { status: 'pending' | 'completed' | 'failed' | 'cancelled' | 'partial' | 'unknown'; progress: ExecutionProgress[]; next: string | null; result: unknown; error: { code: string; outcome: 'not-started' | 'partial' | 'unknown' } | null };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const decimal = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= 18446744073709551615n;
function invalid(): never { throw new DomainError('execution-protocol-error'); }
function report(v: unknown): ExecutionReport {
  if (!record(v) || typeof v.status !== 'string'
    || !['pending', 'completed', 'failed', 'cancelled', 'partial', 'unknown'].includes(v.status)
    || !Array.isArray(v.progress) || v.progress.length > 32 || !Object.hasOwn(v,'result')
    || !(v.next === null || decimal(v.next))) invalid();
  let previous = -1n;
  const progress: ExecutionProgress[] = [];
  for (const row of v.progress) {
    if (!record(row) || !decimal(row.sequence) || BigInt(row.sequence) <= previous
      || typeof row.callId !== 'string' || typeof row.kind !== 'string' || typeof row.schema !== 'string'
      || !Object.hasOwn(row,'value')) invalid();
    previous = BigInt(row.sequence);
    progress.push({sequence:row.sequence, callId:row.callId, kind:row.kind, schema:row.schema, value:row.value});
  }
  if (v.next !== (progress.at(-1)?.sequence ?? null)) invalid();
  let error: ExecutionReport['error'] = null;
  if (v.error !== null) {
    if (!record(v.error) || typeof v.error.code !== 'string' || !v.error.code || v.error.code.length > 256
      || (v.error.outcome !== 'not-started' && v.error.outcome !== 'partial' && v.error.outcome !== 'unknown')) invalid();
    error = {code:v.error.code, outcome:v.error.outcome};
  }
  return {status:v.status as ExecutionReport['status'], progress, next:v.next, result:v.result, error};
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
  constructor(client: Pick<Client, 'query'>) { this.domain = new DomainClient(client, 'rintawa/execution/v3'); }
  async describe(signal?: AbortSignal): Promise<unknown> { return this.domain.request('describe', {}, signal); }
  private admission(value: unknown, operation: string): ExecutionOperation {
    if (!record(value) || value.status !== 'pending' || value.operation !== operation || !Number.isInteger(value.deadlineMillis) || (value.deadlineMillis as number) < 1 || (value.deadlineMillis as number) > 900_000) invalid();
    return { operation, deadlineMillis: value.deadlineMillis as number };
  }
  async recover(operation: string): Promise<ExecutionOperation> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(operation)) throw new DomainError('invalid-operation','not-started');
    return this.admission(await this.domain.request('recover', { operation }),operation);
  }
  async begin(profileId: string, inputSchema: string, input: unknown, shouldStop?: () => boolean): Promise<ExecutionOperation> {
    const operation=operationToken();
    const deadline = performance.now() + 65_000;
    // Retry only the explicit, known-not-started maintenance rejection. A
    // missing reply remains an unknown admission and gets exact recovery.
    for (;;) {
      if (shouldStop?.()) throw new DomainError('generation-stopped','not-started');
      try {
        return this.admission(await this.domain.request('begin', { operation,profileId,inputSchema,input }),operation);
      } catch(error) {
        if ((error instanceof DomainError || error instanceof BridgeError) && error.outcome==='not-started') {
          if (error instanceof DomainError && error.code==='maintenance-busy' && performance.now()<deadline) {
            await pause(); continue;
          }
          throw error;
        }
        try { return await this.recover(operation); }
        catch { throw new ExecutionAdmissionUnknown(operation); }
      }
    }
  }
  async status(operation: ExecutionOperation, after: string | null, signal?: AbortSignal): Promise<ExecutionReport> { return report(await this.domain.request('status', { operation: operation.operation, after }, signal)); }
  async cancel(operation: ExecutionOperation): Promise<void> { await this.domain.request('cancel', { operation: operation.operation }); }
  async release(operation: ExecutionOperation): Promise<void> {
    // Existing bounded cleanup handling; this does not start/replay a run.
    await this.domain.release(operation);
  }
  /** Follows progress on a borrowed handle; the caller owns recovery and release. */
  async observe(operation: ExecutionOperation, signal?: AbortSignal, progress?: (row: ExecutionProgress) => void): Promise<ExecutionReport> {
    let after: string | null = null, delivered = -1n;
    const deadline = performance.now() + operation.deadlineMillis + 30_000;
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
