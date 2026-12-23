/** Descriptions are inert. Peer invocation never broadcasts captured context. */
import type { Caller, Client } from '@rintawa/bridge';
import { viewState, parseUniqueJson } from '@rintawa/bridge';
import { DomainClient, DomainError } from '@rintawa/domain';
import { MAX_DRAFT_BYTES, selection, type DraftContext, type DraftProposal, type Selection } from './drafts.ts';
type ActionTarget = { key: string; id: string; label: string; order: number; point: string; provider: Caller };
export type MessageAction = ActionTarget & { kind: 'message' };
export type DraftAction = ActionTarget & { kind: 'draft'; shareText: boolean };
type Action = MessageAction | DraftAction;
type Discovered<T extends Action> = { items: T[]; rejected: number };
export type MessageContext = { conversationId: string; entryId: string; messageId: string; expectedRevision: string; conversationRevision: string; sourceFormat: 'rintawa.chat.source@4'; sourceHeadEntryId: string };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[\x21-\x7e]{1,64}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const revision = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= 18446744073709551615n;
const bytes = (v: string) => new TextEncoder().encode(v).length;
const point = (v: unknown): v is string => typeof v === 'string' && v.length <= 256 && v.split('/').length <= 5 && v.split('/').every(s => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s) && !s.includes('..'));
function discover(client: Client, kind: 'message', signal?: AbortSignal): Promise<Discovered<MessageAction>>;
function discover(client: Client, kind: 'draft', signal?: AbortSignal): Promise<Discovered<DraftAction>>;
async function discover(client: Client, kind: Action['kind'], signal?: AbortSignal): Promise<Discovered<Action>> {
  const replies = await client.querySourced(kind === 'draft' ? 'rintawa/chat/composer-context-actions/v1' : 'rintawa/chat/message-actions/v2', new TextEncoder().encode('{"method":"describe"}'), signal);
  const items: Action[] = [], seen = new Set<string>(), duplicate = new Set<string>(); let rejected = 0;
  for (const reply of replies) {
    const owner = JSON.stringify([reply.provider.instanceId, reply.provider.componentId, reply.provider.activation]);
    if (seen.has(owner)) { duplicate.add(owner); rejected++; continue; } seen.add(owner);
    try {
      if (reply.payload.length > 65536) throw Error();
      const data: unknown = parseUniqueJson(new TextDecoder('utf-8', { fatal: true }).decode(reply.payload));
      if (!object(data) || Object.keys(data).sort().join(',') !== 'actionPoint,actions' || !point(data.actionPoint) || !Array.isArray(data.actions) || data.actions.length > 16) throw Error();
      const local = new Set<string>(), next: Action[] = [];
      for (const value of data.actions) {
        if (!object(value) || Object.keys(value).sort().join(',') !== (kind === 'draft' ? 'id,label,order,shareText' : 'id,label,order') || !identifier(value.id) || local.has(value.id) || typeof value.label !== 'string' || !value.label.trim() || bytes(value.label) > 128 || !Number.isInteger(value.order) || Math.abs(value.order as number) > 1000 || kind === 'draft' && typeof value.shareText !== 'boolean') throw Error();
        local.add(value.id);
        const target = { key: `${owner}/${value.id}`, id: value.id, label: value.label, order: value.order as number, point: data.actionPoint, provider: { ...reply.provider } };
        next.push(kind === 'draft' ? { ...target, kind, shareText: value.shareText as boolean } : { ...target, kind });
      }
      items.push(...next);
    } catch { rejected++; }
  }
  return { items: items.filter(item => !duplicate.has(JSON.stringify([item.provider.instanceId, item.provider.componentId, item.provider.activation]))).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label) || a.key.localeCompare(b.key)), rejected };
}
export const messageActions = (client: Client, signal?: AbortSignal) => discover(client, 'message', signal);
export const composerActions = (client: Client, signal?: AbortSignal) => discover(client, 'draft', signal);

type Result = { status: 'pending' | 'completed' | 'failed'; operation?: string; message?: string; reason?: string; outcome?: 'not-started' | 'partial' | 'unknown'; proposal?: DraftProposal };
function result(value: unknown): Result {
  if (!object(value) || !['pending', 'completed', 'failed'].includes(value.status as string) || Object.keys(value).some(k => !['status', 'operation', 'message', 'reason', 'outcome', 'proposal'].includes(k))) throw new DomainError('protocol-error');
  if (value.status === 'pending' && (typeof value.operation !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.operation))) throw new DomainError('protocol-error');
  if (value.message !== undefined && (typeof value.message !== 'string' || bytes(value.message) > 1024)) throw new DomainError('protocol-error');
  if (value.status === 'failed' && (typeof value.reason !== 'string' || bytes(value.reason) > 2048)) throw new DomainError('protocol-error');
  if (value.outcome !== undefined && !['not-started', 'partial', 'unknown'].includes(value.outcome as string)) throw new DomainError('protocol-error');
  return value as Result;
}
async function invoke(client: Client, action: ActionTarget, args: Record<string, unknown>, signal: AbortSignal): Promise<Result> {
  const domain = new DomainClient({ query: async (point, payload, stop) => {
    const replies = await client.queryPeer(point, payload, action.provider, stop);
    if (replies.length === 1 && replies[0].length <= 65536) {
      let envelope: unknown;
      try { envelope = parseUniqueJson(new TextDecoder('utf-8',{fatal:true}).decode(replies[0])); } catch { throw new DomainError('protocol-error'); }
      if (object(envelope) && envelope.ok === false) {
        if (!object(envelope.error) || typeof envelope.error.code !== 'string' || Object.keys(envelope).sort().join(',') !== 'error,ok') throw new DomainError('protocol-error');
        const outcome = envelope.error.outcome;
        throw new DomainError(envelope.error.code, outcome === 'not-started' || outcome === 'partial' ? outcome : 'unknown');
      }
    }
    return replies;
  } }, action.point);
  let operation: string | undefined;
  const deadline = performance.now() + 30000;
  try {
    let value = result(await domain.request('invoke', { actionId: action.id, ...args }, signal));
    while (value.status === 'pending') {
      if (operation && value.operation !== operation) throw new DomainError('protocol-error');
      operation = value.operation;
      if (signal.aborted) throw new DOMException('Action observation closed', 'AbortError');
      if (performance.now() >= deadline) throw new DomainError('action-outcome-unknown');
      await new Promise(resolve => setTimeout(resolve, 80));
      value = result(await domain.request('status', { operation }, signal));
    }
    if (value.status === 'failed') throw new DomainError(value.reason!, value.outcome ?? 'unknown');
    return value;
  } finally { if (operation) void domain.release({ operation, itemIds: [] }).catch(() => {}); }
}
export async function invokeMessageAction(client: Client, action: MessageAction, context: MessageContext, signal: AbortSignal): Promise<string> {
  if (!uuid(context.conversationId) || !uuid(context.entryId) || !uuid(context.messageId) || !revision(context.expectedRevision) || !revision(context.conversationRevision) || context.sourceFormat !== 'rintawa.chat.source@4' || !uuid(context.sourceHeadEntryId)) throw new DomainError('invalid-request', 'not-started');
  return (await invoke(client, action, { context }, signal)).message ?? 'Action completed.';
}
export async function composerApplicability(client: Client, actions: DraftAction[], context: Omit<DraftContext, 'text'>, signal: AbortSignal, rejected?: (provider: Caller, error: unknown) => void): Promise<Map<string, boolean>> {
  const groups = new Map<string, DraftAction[]>();
  for (const action of actions) { const key = JSON.stringify(action.provider); const group = groups.get(key) ?? []; group.push(action); groups.set(key, group); }
  const result = new Map<string, boolean>();
  for (const group of groups.values()) {
    const first = group[0];
    try {
    const domain = new DomainClient({ query: (point, payload, stop) => client.queryPeer(point, payload, first.provider, stop) }, first.point);
    const value = await domain.request<{ items: { id: string; enabled: boolean; reason: string | null }[] }>('applicable', { actions: group.map(a => a.id), context }, signal);
    if (!object(value) || Object.keys(value).join(',') !== 'items' || !Array.isArray(value.items) || value.items.length > 16) throw new DomainError('protocol-error');
    const seen = new Set<string>();
    for (const row of value.items) {
      if (!object(row) || Object.keys(row).sort().join(',') !== 'enabled,id,reason' || !group.some(a => a.id === row.id) || seen.has(row.id) || typeof row.enabled !== 'boolean' || row.reason !== null && (typeof row.reason !== 'string' || bytes(row.reason) > 512)) throw new DomainError('protocol-error');
      seen.add(row.id); result.set(group.find(a => a.id === row.id)!.key, row.enabled);
    }
    } catch (error) {
      if (signal.aborted) throw error;
      // One optional provider cannot disable independent actions.
      for (const action of group) result.set(action.key, false);
      rejected?.(first.provider, error);
    }
  }
  return result;
}
export async function invokeComposerAction(client: Client, action: DraftAction, context: DraftContext, range: Selection, shared: boolean, signal: AbortSignal): Promise<DraftProposal> {
  if (!uuid(context.conversationId) || !uuid(context.draftId) || !revision(context.conversationRevision) || !revision(context.draftRevision) || bytes(context.text) > MAX_DRAFT_BYTES || !selection(context.text, range)) throw new DomainError('invalid-request', 'not-started');
  if (action.shareText && !shared) throw new DomainError('draft-disclosure-not-approved', 'not-started');
  const value = await invoke(client, action, { context: { ...context, text: action.shareText ? context.text : '' }, selection: action.shareText ? range : { start: 0, end: 0 } }, signal);
  const proposal: unknown = value.proposal;
  if (!object(proposal)) throw new DomainError('invalid-proposal');
  if (proposal.kind === 'open-view' && Object.keys(proposal).sort().join(',') === 'kind,state' && viewState(proposal.state)) return { kind: 'open-view', state: proposal.state };
  if (!['insert', 'replace'].includes(proposal.kind as string) || Object.keys(proposal).sort().join(',') !== 'kind,text' || typeof proposal.text !== 'string' || bytes(proposal.text) > MAX_DRAFT_BYTES) throw new DomainError('invalid-proposal');
  return proposal as DraftProposal;
}
