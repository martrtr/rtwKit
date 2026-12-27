import type { ExecutionProgress } from '@rintawa/domain';

export type ReplyBindings = { direction: string; inference: string; output: string };
export type ReplyPreview = { callId: string; subject: string | null; label: string | null; text: string; messageId: string | null };
export type ReplyProgress = {
  phase: 'preparing' | 'choosing' | 'responding' | 'publishing' | 'finishing';
  sequence: string | null;
  directionCallId: string | null;
  inferenceCallId: string | null;
  outputCallId: string | null;
  selected: { subject: string; label: string | null } | null;
  previews: ReplyPreview[];
};

export const initialReplyProgress = (): ReplyProgress => ({ phase: 'preparing', sequence: null, directionCallId: null, inferenceCallId: null, outputCallId: null, selected: null, previews: [] });

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const newer = (current: string | null, next: string): boolean => /^(0|[1-9]\d*)$/.test(next) && (current === null || BigInt(next) > BigInt(current));

/** Only configured call bindings can turn execution diagnostics into chat content. */
export function advanceReplyProgress(state: ReplyProgress, row: ExecutionProgress, bindings: ReplyBindings): ReplyProgress {
  if (!newer(state.sequence, row.sequence) || !string(row.callId) || !record(row.value)) return state;
  const next = { ...state, sequence: row.sequence };
  if (row.kind === 'call' && row.schema === 'rintawa.execution.call@1') {
    const binding = row.value.binding;
    if (binding === bindings.direction) return { ...next, phase: 'choosing', directionCallId: row.callId, selected: null };
    if (binding === bindings.inference) {
      // A structured check can follow drafting before the same publication.
      // Keep the first stream and attach the receipt to its preview.
      if (state.phase === 'responding' && state.inferenceCallId !== null) return next;
      const preview: ReplyPreview = { callId: row.callId, subject: state.selected?.subject ?? null, label: state.selected?.label ?? null, text: '', messageId: null };
      return { ...next, phase: 'responding', inferenceCallId: row.callId, previews: [...state.previews, preview] };
    }
    if (binding === bindings.output) return { ...next, phase: 'publishing', outputCallId: row.callId };
    return next;
  }
  if (row.kind === 'receipt' && row.schema === 'rintawa.execution.receipt@1') {
    if (row.callId === state.directionCallId && row.value.binding === bindings.direction && record(row.value.receipt)) {
      const selection = row.value.receipt.selection;
      if (!record(selection)) return next;
      if (selection.finish === true) return { ...next, phase: 'finishing', selected: null };
      if (!string(selection.subject)) return next;
      const attribution = record(selection.attribution) ? selection.attribution : null;
      return { ...next, selected: { subject: selection.subject, label: attribution && string(attribution.label) ? attribution.label : null } };
    }
    if (row.callId === state.outputCallId && row.value.binding === bindings.output && record(row.value.receipt) && string(row.value.receipt.messageId)) {
      const target = state.inferenceCallId;
      const messageId = row.value.receipt.messageId;
      return { ...next, phase: 'preparing', previews: state.previews.map(preview => preview.callId === target && !preview.messageId ? { ...preview, messageId } : preview) };
    }
    return next;
  }
  if (row.kind === 'text-delta' && row.schema === 'rintawa.inference.result@1' && row.callId === state.inferenceCallId) {
    const { offset, text } = row.value;
    const preview = state.previews.find(item => item.callId === row.callId);
    if (!preview || typeof text !== 'string' || offset !== new TextEncoder().encode(preview.text).length) return next;
    return { ...next, previews: state.previews.map(item => item === preview ? { ...item, text: item.text + text } : item) };
  }
  if (row.kind === 'text' && row.schema === 'rintawa.inference.result@1' && row.callId === state.inferenceCallId && typeof row.value.text === 'string') {
    const text = row.value.text;
    const preview = state.previews.find(item => item.callId === row.callId);
    if (!preview || !text.startsWith(preview.text)) return next;
    return { ...next, previews: state.previews.map(item => item.callId === row.callId ? { ...item, text } : item) };
  }
  return next;
}

export function visibleReplyPreviews(state: ReplyProgress, committedMessageIds: ReadonlySet<string>): ReplyPreview[] {
  return state.previews.filter(preview => !preview.messageId || !committedMessageIds.has(preview.messageId));
}

/** Hide only a selected speaker's leading identity header in provisional text. */
export function replyText(text: string, label: string | null): string {
  if (!label) return text;
  const start = text.trimStart();
  const bracketed = `[${label}]`;
  const named = `${label}:`;
  if (bracketed.startsWith(start) || named.startsWith(start)) return '';
  if (start.startsWith(bracketed)) {
    const rest = start.slice(bracketed.length).trimStart();
    return rest.startsWith(':') ? rest.slice(1).trimStart() : rest;
  }
  if (start.startsWith(named)) return start.slice(named.length).trimStart();
  return text;
}
