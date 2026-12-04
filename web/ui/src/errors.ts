/** Presentation only. Keep operation outcome/code untouched for recovery logic. */
const messages: Record<string, string> = {
  'unavailable': 'This service is temporarily unavailable.',
  'limit-exceeded': 'Too many requests are in progress. Wait for them to finish.',
  'queue-full': 'The service is busy. Wait for the current work to finish.',
  'channel-closed': 'The connection was closed.',
  'protocol-error': 'The connection could not interpret the response.',
  'permission-denied': 'This action requires permission.',
  'not-authorized': 'This action requires permission.',
  'not-found': 'The requested item no longer exists.',
  'item-not-found': 'The requested item no longer exists.',
  'stale-revision': 'This item changed. Read its latest version before editing.',
  'revision-conflict': 'This item changed. Read its latest version before editing.',
  'outcome-unknown': 'The result is not confirmed. Check the saved state before retrying.',
  'message-too-large': 'The data is too large for this operation.',
  'deadline-exhausted': 'The operation reached its time limit.',
};
export function userError(error: unknown, fallback = 'Operation unavailable.'): string {
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  return Object.hasOwn(messages, text) ? messages[text] : (text.trim() || fallback);
}
