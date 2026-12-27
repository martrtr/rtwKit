import { describePeers } from '@rintawa/domain';
import type { Caller, Client } from '@rintawa/bridge';

export type Source = { provider: Caller; name: string; formats: Map<string, string> };

export function sourceFormats(extensions: unknown, mediaTypes: unknown) {
  if (!Array.isArray(extensions) || !extensions.length || !Array.isArray(mediaTypes) ||
      (mediaTypes.length !== 1 && mediaTypes.length !== extensions.length)) return null;

  const formats = new Map<string, string>();
  for (const [i, ext] of extensions.entries()) {
    const media = mediaTypes.length === 1 ? mediaTypes[0] : mediaTypes[i];
    if (typeof ext !== 'string' || !/^[a-z0-9][a-z0-9_+-]*(?:\.[a-z0-9][a-z0-9_+-]*)*$/i.test(ext) ||
        typeof media !== 'string' || media.length > 127 || !/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/i.test(media)) return null;
    const suffix = '.' + ext.toLowerCase();
    if (formats.has(suffix)) return null;
    formats.set(suffix, media.toLowerCase());
  }
  return formats;
}

/** Prefer a compound suffix over its generic extension, regardless of descriptor order. */
export function sourceFile(formats: Map<string, string>, files: File[]) {
  if (files.length !== 1) return null;
  const [file] = files;
  const name = file.name.toLowerCase();
  let match = '';
  for (const suffix of formats.keys()) {
    if (suffix.length > match.length && name.endsWith(suffix)) match = suffix;
  }
  return match ? new File([file], file.name, {type: formats.get(match)}) : null;
}

export async function storySources(client: Client, signal?: AbortSignal): Promise<Source[]> {
  const {items} = await describePeers(client, 'rintawa/world-setup/sources/v1', (data, provider) => {
    const reply = data as {ok?: unknown; value?: {name?: unknown; extensions?: unknown; mediaTypes?: unknown}} | null;
    const value = reply?.value;
    if (reply?.ok !== true || typeof value?.name !== 'string' || !value.name.trim()) return [];
    const formats = sourceFormats(value.extensions, value.mediaTypes);
    return formats ? [{provider, name:value.name, formats}] : [];
  }, signal);
  return items;
}
