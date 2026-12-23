/** Single-authority application operations over the raw browser transport. */
import { BridgeError, parseUniqueJson, type Caller, type Client } from '@rintawa/bridge';
export type Operation = { operation: string; itemIds: string[] };
export type OperationStatus = { status: 'committed'; itemIds: string[] } | { status: 'failed'; reason: string } | { status: 'unknown'; itemIds: string[] };
type Pending = { status: 'pending'; text?: string };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const ids = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 3 && value.every(id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id));
export class DomainError extends Error {
  readonly code: string;
  readonly outcome: 'not-started' | 'partial' | 'unknown';
  constructor(code: string, outcome: 'not-started' | 'partial' | 'unknown' = 'unknown') { super(code); this.name = 'DomainError'; this.code = code; this.outcome = outcome; }
}
function cancelled(signal?: AbortSignal): void { if (signal?.aborted) throw new DOMException('Operation observation stopped', 'AbortError'); }
async function pause(signal?: AbortSignal): Promise<void> {
  cancelled(signal);
  await new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); reject(new DOMException('Operation observation stopped', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, 40);
    signal?.addEventListener('abort', stop, { once: true });
  });
}
export class DomainClient {
  readonly client: Pick<Client, 'query'>;
  readonly point: string;
  constructor(client: Pick<Client, 'query'>, point: string) { this.client = client; this.point = point; }
  async request<T = unknown>(method: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    if ('method' in args) throw new DomainError('invalid-request', 'not-started');
    const request = new TextEncoder().encode(JSON.stringify({ method, ...args }));
    if (request.length > 65536) throw new DomainError('message-too-large', 'not-started');
    const replies = await this.client.query(this.point, request, signal);
    // Mutation outcomes cannot be inferred by picking one of several responses.
    if (replies.length !== 1) throw new DomainError(replies.length ? 'ambiguous-owner' : 'unavailable');
    if (replies[0].length > 65536) throw new DomainError('message-too-large');
    let value: unknown;
    try { value = parseUniqueJson(new TextDecoder('utf-8', { fatal: true }).decode(replies[0])); } catch { throw new DomainError('protocol-error'); }
    if (!object(value) || typeof value.ok !== 'boolean') throw new DomainError('protocol-error');
    if (value.ok) {
      if (Object.keys(value).some(key => !['ok', 'value'].includes(key)) || !('value' in value)) throw new DomainError('protocol-error');
      return value.value as T;
    }
    if (!object(value.error) || typeof value.error.code !== 'string') throw new DomainError('protocol-error');
    throw new DomainError(value.error.code, 'not-started');
  }
  async allocate(count: number): Promise<string[]> {
    if (!Number.isInteger(count) || count < 1 || count > 3) throw new DomainError('invalid-request', 'not-started');
    const result = await this.request('allocate', { count });
    if (!ids(result) || result.length !== count) throw new DomainError('protocol-error');
    return result;
  }
  async begin(method: string, args: Record<string, unknown>): Promise<Operation> {
    if (!method.startsWith('begin-')) throw new DomainError('invalid-request', 'not-started');
    const result = await this.request(method, args);
    if (!object(result) || result.status !== 'pending' || typeof result.operation !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.operation) || !ids(result.itemIds)) throw new DomainError('protocol-error');
    return { operation: result.operation, itemIds: result.itemIds };
  }
  async status(operation: Operation, signal?: AbortSignal): Promise<OperationStatus | Pending> {
    const result = await this.request('status', { operation: operation.operation }, signal);
    if (!object(result)) throw new DomainError('protocol-error');
    if (result.status === 'pending') {
      if (result.text !== undefined && (typeof result.text !== 'string' || new TextEncoder().encode(result.text).length > 16 * 1024)) throw new DomainError('protocol-error');
      return result.text === undefined ? { status: 'pending' } : { status: 'pending', text: result.text as string };
    }
    if (result.status === 'failed' && typeof result.reason === 'string' && new TextEncoder().encode(result.reason).length <= 2048) return { status: 'failed', reason: result.reason };
    if ((result.status === 'committed' || result.status === 'unknown') && ids(result.itemIds) && result.itemIds.length === operation.itemIds.length && result.itemIds.every((id, index) => id === operation.itemIds[index])) return { status: result.status, itemIds: result.itemIds };
    throw new DomainError('protocol-error');
  }
  async release(operation: Operation): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try { await this.request('release', { operation: operation.operation }); return; }
      catch (error) {
        const code = error instanceof DomainError || error instanceof BridgeError ? error.code : null;
        // A lost cleanup acknowledgement can leave the handle already retired.
        if (code === 'invalid-operation') return;
        if (attempt >= 4 || (code !== 'unavailable' && code !== 'limit-exceeded')) throw error;
        await pause();
      }
    }
  }
  /** Takes ownership of the handle. Releasing it does not cancel admitted work. */
  async wait(operation: Operation, signal?: AbortSignal, onText?: (text: string) => void): Promise<OperationStatus> {
    try { return await this.observe(operation, signal, onText); }
    finally { void this.release(operation).catch(() => {}); }
  }
  /** Observes a borrowed handle. The caller must release it when done. */
  async observe(operation: Operation, signal?: AbortSignal, onText?: (text: string) => void): Promise<OperationStatus> {
    let previous = '';
    for (;;) {
      cancelled(signal);
      let status: OperationStatus | Pending;
      try { status = await this.status(operation, signal); }
      catch (error) {
        // A status lookup is read-only. Beginning the operation is never retried.
        const code = error instanceof DomainError || error instanceof BridgeError ? error.code : null;
        if (code !== 'unavailable' && code !== 'limit-exceeded') throw error;
        await pause(signal); continue;
      }
      cancelled(signal);
      if (status.status === 'pending') {
        if (status.text !== undefined) {
          if (!status.text.startsWith(previous)) throw new DomainError('protocol-error');
          if (status.text !== previous) { previous = status.text; onText?.(status.text); }
        }
        await pause(signal); continue;
      }
      return status;
    }
  }
}

export { observeResource, type Observation } from './observe.ts';

export { ExecutionClient, ExecutionAdmissionUnknown, type ExecutionOperation, type ExecutionProgress, type ExecutionReport } from './execution.ts';

export { readRoleplayRoles, type RoleplayRoles } from "./roleplay.ts";

export async function selectedDomain(client:Client, contract:string, point:string) {
  const owners = await client.request('runtime-context.selected-providers',{id:contract,version:1}) as Caller[];
  if(owners.length!==1)return null;
  return new DomainClient({query:(name,bytes,signal)=>client.queryPeer(name,bytes,owners[0],signal)},point);
}
