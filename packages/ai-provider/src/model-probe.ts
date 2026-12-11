import { t } from '@rintawa/ui/i18n';
import type { ModelChoice } from './model-search';

export type Probe = { state: string; models: ModelChoice[]; detail: string; omitted?: number; detailCount?: number; showingCached?: boolean };
export const needsAccess = (probe: Probe) => probe.state === 'Permission required' || probe.state === 'Key permission required';
export const waiting: Probe = { state: 'Checking', models: [], detail: 'Checking the provider model list…' };
export const inactive: Probe = { state: 'Not checked', models: [], detail: 'Open the provider to check its connection.' };
export function probeFailure(code: string): Probe {
  const details: Record<string, [string, string]> = {
    'http-failed': ['Offline', 'Connection failed. Check the server address and whether it is running.'],
    'http-timeout': ['Offline', 'The server did not respond before the timeout.'],
    'http-unavailable': ['Unavailable', 'The network request could not start. Refresh to retry.'],
    'probe-busy': ['Unavailable', 'A previous model check is still closing. Refresh to retry.'],
    'http-permission-required': ['Permission required', 'Open the model list or refresh to connect to this server.'],
    'secret-read-permission-required': ['Key permission required', 'Open the model list or refresh to use the saved key.'],
    'credentials-required': ['API key required', 'Select or enter this provider’s API key.'],
    'credential-store-unavailable': ['Key unavailable', 'The local credential store is unavailable.'],
    'credentials-rejected': ['Authentication failed', 'The server rejected the API key.'],
    'invalid-api-key': ['Invalid API key', 'Enter an API key without surrounding whitespace or control characters.'],
    'invalid-configuration': ['Not checked', 'Enter a valid API base URL.'],
    'invalid-model-list': ['Incompatible response', 'The server did not return a compatible model list. Enter a model ID manually.'],
    'model-list-too-large': ['Response too large', 'The server model list exceeds the supported limit.'],
    'model-http-status': ['Request rejected', 'The server rejected model discovery. Enter a model ID manually.'],
    'rate-limited': ['Rate limited', 'Try refreshing later.'],
  };
  const [state, detail] = details[code] ?? ['Unavailable', 'The check could not complete. Refresh to try again.'];
  return { state, detail, models: [] };
}
export function probeDetail(probe: Probe) {
  return t(probe.detail, probe.detailCount === undefined ? undefined : { count: probe.detailCount }) + (probe.showingCached ? t(' Showing the last successfully loaded list.') : '');
}
