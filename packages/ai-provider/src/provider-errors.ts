import { t } from '@rintawa/ui/i18n';
import { userError } from '@rintawa/ui';

// Translate at presentation time so recovery checks can still use the original code.
const messages: Record<string, string> = {
  'shared-settings-write-permission-required': 'Allow shared settings…',
  'shared-connections-unavailable': 'Cannot load shared providers. Ai Provider on Home and in this World must be running and use the same build. An imported World may need updating.',
  'shared-connections-permission-required': 'Allow access to the shared provider list for this World.',
  'configuration-changed': 'Settings changed in another window. Reopen the editor to use the latest settings.',
  'configuration-write-unknown': 'Save outcome unknown. Check saved connections before making another change.',
  'connection-unavailable': 'Provider unavailable.',
  'provider-unavailable': 'Provider unavailable.',
  'unknown-connection': 'Provider unavailable.',
  'unknown-preset': 'The requested item no longer exists.',
  'primary-provider-required': 'Choose a primary provider.',
  'invalid-configuration': 'Invalid provider configuration.',
  'invalid-label': 'Enter a valid provider name.',
  'invalid-model': 'Enter a valid model ID.',
  'invalid-preset': 'Invalid generation preset.',
  'invalid-preset-token-budget': 'Leave at least one token for input. Maximum context tokens must exceed maximum output tokens.',
  'invalid-api-key': 'Enter an API key without surrounding whitespace or control characters.',
  'credentials-required': 'API key required.',
  'credentials-rejected': 'The server rejected the API key.',
  'credential-store-unavailable': 'The local credential store is unavailable.',
  'access-denied': 'This action requires permission.',
  'world-unavailable': 'World unavailable',
  'invalid-defaults': 'Invalid provider configuration.',
  'invalid-request': 'Invalid request.',
  'invalid-stored-data': 'Saved settings are invalid.',
};

export function displayProviderError(code: string): string {
  if (Object.hasOwn(messages, code)) return t(messages[code]);
  const message = userError(code);
  if (message === code && /^[a-z]+(?:-[a-z0-9]+)+$/.test(code)) return t('Operation unavailable ({code}).', {code});
  return t(message);
}
