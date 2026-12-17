import { t } from './i18n';

const errors: Record<string, string> = {
  unpublished: 'No release for this platform on the selected branch.',
  permission: 'Network permission required', network: 'Could not reach the update server', download: 'Download failed',
  signature: 'Invalid signature', version: 'Not a newer build', platform: 'Incompatible platform',
  identity: 'Mismatched build', busy: 'Installation busy', invalid: 'Invalid release',
  'stale-release': 'Ignored an older release. The current version is still in use.',
};

export function updateError(code?:string) {
  return t(code && Object.hasOwn(errors,code) ? errors[code] : 'Update not confirmed. Check the installed build before retrying.');
}
