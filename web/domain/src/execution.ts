/** Observation of a generic run over the existing application transport. */
import { BridgeError, type Caller, type Client } from '@rintawa/bridge';
import { DomainClient, DomainError } from './index.ts';
const endpoint = 'rintawa/execution/v3';
export type ExecutionReference = Readonly<{ operation: string; provider: Readonly<Caller> }>;
export type ExecutionOperation = ExecutionReference & { readonly deadlineMillis: number };
export class ExecutionAdmissionUnknown extends Error implements ExecutionReference {
  readonly operation: string;
  readonly provider: Readonly<Caller>;
  readonly code='execution-admission-unknown';
  readonly outcome='unknown';
  constructor(ref: ExecutionReference) {
    super('execution-admission-unknown');
    this.name='ExecutionAdmissionUnknown';
    this.operation=ref.operation;
    this.provider=ref.provider;
  }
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
  private readonly client: Pick<Client, 'request' | 'queryPeer'>;
  constructor(client: Pick<Client, 'request' | 'queryPeer'>) { this.client = client; }

  private async selected(): Promise<Readonly<Caller>> {
    const owners = await this.client.request('runtime-context.selected-providers', {
      id: 'rintawa.execution', version: 3,
    }) as Caller[];
    if (owners.length !== 1) throw new DomainError(owners.length ? 'ambiguous-owner' : 'unavailable', 'not-started');
    return Object.freeze({ ...owners[0] });
  }
  // A missing response can be transient. Only recheck selection after a failed
  // read, never to redirect a handle or to infer that no effect occurred.
  private async checkOwner(error: unknown, provider: Readonly<Caller>): Promise<void> {
    if (!(error instanceof DomainError || error instanceof BridgeError) || error.code !== 'unavailable') return;
    const current = await this.selected().catch(() => null);
    if (current && (current.instanceId !== provider.instanceId || current.componentId !== provider.componentId
      || current.activation !== provider.activation)) throw new DomainError('execution-provider-changed');
  }
  private bound(ref: ExecutionReference) {
    if (!ref?.provider || typeof ref.operation !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ref.operation))
      throw new DomainError('invalid-operation','not-started');
    return DomainClient.forPeer(this.client, endpoint, ref.provider);
  }
  async describe(signal?: AbortSignal): Promise<unknown> {
    stopped(signal);
    const owner = await this.selected();
    return DomainClient.forPeer(this.client, endpoint, owner).request('describe', {}, signal);
  }
  private admission(value: unknown, ref: ExecutionReference): ExecutionOperation {
    if (!record(value) || value.status !== 'pending' || value.operation !== ref.operation || !Number.isInteger(value.deadlineMillis) || (value.deadlineMillis as number) < 1 || (value.deadlineMillis as number) > 900_000) invalid();
    return Object.freeze({ operation: ref.operation, provider: ref.provider, deadlineMillis: value.deadlineMillis as number });
  }
  async recover(ref: ExecutionReference): Promise<ExecutionOperation> {
    const domain = this.bound(ref);
    const snapshot = { operation: ref.operation, provider: Object.freeze({ ...ref.provider }) };
    try {
      return this.admission(await domain.request('recover', { operation: snapshot.operation }), snapshot);
    } catch (error) {
      await this.checkOwner(error, snapshot.provider);
      throw error;
    }
  }
  async begin(profileId: string, inputSchema: string, input: unknown, shouldStop?: () => boolean): Promise<ExecutionOperation> {
    if (shouldStop?.()) throw new DomainError('generation-stopped','not-started');
    const ref = { operation: operationToken(), provider: await this.selected() };
    const domain = this.bound(ref);
    const deadline = performance.now() + 65_000;
    // Retry only the explicit, known-not-started maintenance rejection. A
    // missing reply remains an unknown admission and gets exact recovery.
    for (;;) {
      if (shouldStop?.()) throw new DomainError('generation-stopped','not-started');
      try {
        return this.admission(await domain.request('begin', { operation: ref.operation, profileId, inputSchema, input }), ref);
      } catch(error) {
        if ((error instanceof DomainError || error instanceof BridgeError) && error.outcome==='not-started') {
          if (error instanceof DomainError && error.code==='maintenance-busy' && performance.now()<deadline) {
            await pause(); continue;
          }
          throw error;
        }
        try { return await this.recover(ref); }
        catch { throw new ExecutionAdmissionUnknown(ref); }
      }
    }
  }
  async status(operation: ExecutionOperation, after: string | null, signal?: AbortSignal): Promise<ExecutionReport> {
    const domain = this.bound(operation);
    try {
      return report(await domain.request('status', { operation: operation.operation, after }, signal));
    } catch (error) {
      stopped(signal);
      await this.checkOwner(error, operation.provider);
      throw error;
    }
  }
  async cancel(operation: ExecutionOperation): Promise<void> {
    await this.bound(operation).request('cancel', { operation: operation.operation });
  }
  async release(operation: ExecutionOperation): Promise<void> {
    // Existing bounded cleanup handling; this does not start/replay a run.
    await this.bound(operation).release(operation);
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
