import { t } from './i18n.ts';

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
  'access-denied': 'This action requires permission.',
  'stale-context': 'This item changed. Read its latest version before editing.',
  'configuration-changed': 'This item changed. Read its latest version before editing.',
  'configuration-too-large': 'The data is too large for this operation.',
  'configuration-write-unknown': 'The result is not confirmed. Check the saved state before retrying.',
  'draft-changed': 'The draft changed. Run the action again.',
  'proposal-expired': 'The proposal expired. Run the action again.',
  'view-unavailable': 'View unavailable',
  'provider-unavailable': 'Provider unavailable.',
  'world-unavailable': 'World unavailable',
  'invalid-asset': 'This file is invalid or could not be read.',
  'invalid-request': 'Invalid request.',
  'Failed to fetch': 'This service is temporarily unavailable.',
  'NetworkError when attempting to fetch resource.': 'This service is temporarily unavailable.',
  'Load failed': 'This service is temporarily unavailable.',
  'deadline-exhausted': 'The operation reached its time limit.',
};
export function userError(error: unknown, fallback = 'Operation unavailable.'): string {
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  return Object.hasOwn(messages, text) ? messages[text] : (text.trim() || fallback);
}

/** Format raw error text at the UI boundary, leaving recovery codes on the original error. */
export function formatError(error: unknown, locale?: string, translate = t): string {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const message = raw.trim().replace(/^(?:(?:Type|Range|Syntax|DOM)Error|Error):\s*/, '');
  const friendly = userError(message);
  const localized = translate(friendly, {}, locale);
  if (localized === message && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(message)) {
    return translate('Operation unavailable ({code}).', { code: message }, locale);
  }
  return localized;
}
