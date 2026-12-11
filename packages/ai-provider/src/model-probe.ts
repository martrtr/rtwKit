import { t } from './i18n.ts';
import type { ModelChoice } from './model-search';

const probeLabels = {
  'checking': 'Checking',
  'not-checked': 'Not checked',
  'offline': 'Offline',
  'unavailable': 'Unavailable',
  'permission-required': 'Permission required',
  'key-permission-required': 'Key permission required',
  'api-key-required': 'API key required',
  'key-unavailable': 'Key unavailable',
  'authentication-failed': 'Authentication failed',
  'invalid-api-key': 'Invalid API key',
  'incompatible-response': 'Incompatible response',
  'response-too-large': 'Response too large',
  'request-rejected': 'Request rejected',
  'rate-limited': 'Rate limited',
  'models-loaded': 'Models loaded',
} as const;
type ProbeState = keyof typeof probeLabels;
export const probeLabel = (probe: Probe, locale?: string) => t(probeLabels[probe.state], {}, locale);
export type Probe = { state: ProbeState; models: ModelChoice[]; detail: string; omitted?: number; detailCount?: number; showingCached?: boolean };
export const needsAccess = (probe: Probe) => probe.state === 'permission-required' || probe.state === 'key-permission-required';
export const waiting: Probe = { state: 'checking', models: [], detail: 'Checking the provider model list…' };
export const inactive: Probe = { state: 'not-checked', models: [], detail: 'Open the provider to check its connection.' };
export function probeFailure(code: string): Probe {
  const details: Record<string, [ProbeState, string]> = {
    'http-failed': ['offline', 'Connection failed. Check the server address and whether it is running.'],
    'http-timeout': ['offline', 'The server did not respond before the timeout.'],
    'http-unavailable': ['unavailable', 'The network request could not start. Refresh to retry.'],
    'probe-busy': ['unavailable', 'A previous model check is still closing. Refresh to retry.'],
    'http-permission-required': ['permission-required', 'Open the model list or refresh to connect to this server.'],
    'secret-read-permission-required': ['key-permission-required', 'Open the model list or refresh to use the saved key.'],
    'credentials-required': ['api-key-required', 'Select or enter this provider’s API key.'],
    'credential-store-unavailable': ['key-unavailable', 'The local credential store is unavailable.'],
    'credentials-rejected': ['authentication-failed', 'The server rejected the API key.'],
    'invalid-api-key': ['invalid-api-key', 'Enter an API key without surrounding whitespace or control characters.'],
    'invalid-configuration': ['not-checked', 'Enter a valid API base URL.'],
    'invalid-model-list': ['incompatible-response', 'The server did not return a compatible model list. Enter a model ID manually.'],
    'model-list-too-large': ['response-too-large', 'The server model list exceeds the supported limit.'],
    'model-http-status': ['request-rejected', 'The server rejected model discovery. Enter a model ID manually.'],
    'rate-limited': ['rate-limited', 'Try refreshing later.'],
  };
  const [state, detail] = (Object.hasOwn(details, code) ? details[code] : undefined) ?? ['unavailable', 'The check could not complete. Refresh to try again.'];
  return { state, detail, models: [] };
}
export function probeDetail(probe: Probe) {
  return t(probe.detail, probe.detailCount === undefined ? undefined : { count: probe.detailCount }) + (probe.showingCached ? t(' Showing the last successfully loaded list.') : '');
}
