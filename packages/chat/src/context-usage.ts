import type { ExecutionProgress } from '@rintawa/domain';

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export type Limits = { contextTokens: number; responseTokens: number; model: string | null };
export function validLimits(value: unknown): value is Limits {
  return record(value) && count(value.contextTokens) && count(value.responseTokens)
    && (value.model === null || typeof value.model === 'string');
}

export type ReplyUsage = {
  input: number | null; output: number | null; cached: number | null;
  context: (Limits & { inputEstimate: number }) | null;
};

export function readReplyUsage(row: ExecutionProgress, inferenceBinding: string): ReplyUsage | null {
  if (row.kind !== 'receipt' || row.schema !== 'rintawa.execution.receipt@1' || !record(row.value)
      || row.value.binding !== inferenceBinding || !record(row.value.receipt)) return null;
  const { usage, context } = row.value.receipt;
  const actual = record(usage) && count(usage.input_tokens) && count(usage.output_tokens)
    ? { input: usage.input_tokens, output: usage.output_tokens, cached: count(usage.cached_input_tokens) ? usage.cached_input_tokens : null }
    : { input: null, output: null, cached: null };
  const applied = validLimits(context) && 'inputEstimate' in context && count(context.inputEstimate)
    ? { ...context, inputEstimate: context.inputEstimate } : null;
  return { ...actual, context: applied };
}

export function messageEstimate(text: string): number {
  // Mirrors inference-contracts::estimated_tokens plus per-message framing.
  let tokens = 4;
  for (const part of text.matchAll(/[A-Za-z0-9 \t]+|[^A-Za-z0-9 \t]/gu)) {
    tokens += Math.ceil(part[0].length / 4);
  }
  return tokens;
}

export function publishedReplyId(row: ExecutionProgress, outputBinding: string): string | null {
  if (row.kind !== 'receipt' || row.schema !== 'rintawa.execution.receipt@1' || !record(row.value)
      || row.value.binding !== outputBinding || !record(row.value.receipt)) return null;
  const id = row.value.receipt.messageId;
  return typeof id === 'string' && id.length ? id : null;
}
