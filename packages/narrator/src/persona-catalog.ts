import type { AssetRef } from '@rintawa/bridge';

export type PlayerProfile = {
  revision: string;
  name: string;
  description: AssetRef | null;
  personality: AssetRef | null;
  portrait: AssetRef | null;
};
type Publication = { id: string; world: string; profile: PlayerProfile };
export type PersonaPage = { items: Publication[]; next: string | null; partial: boolean };
export type Persona = { id: string; profile: PlayerProfile; worlds: string[] };

export async function loadPersonas(
  read: (after: string | null) => Promise<PersonaPage>,
  firstResults?: (personas: Persona[]) => void,
) {
  const groups = new Map<string, {id: string; profile: PlayerProfile; worlds: Set<string>}>();
  const snapshot = () => Array.from(groups.values(), row => ({...row, worlds: [...row.worlds].sort()}))
    .sort((a, b) => a.profile.name.localeCompare(b.profile.name));
  let after: string | null = null;
  let partial = false;
  do {
    const page = await read(after);
    if (page.next !== null && page.next <= (after ?? '')) throw Error('invalid-cursor');
    partial ||= page.partial;
    for (const {id, world, profile} of page.items) {
      const key = JSON.stringify([profile.name.trim(), profile.description?.digest,
        profile.personality?.digest, profile.portrait?.digest]);
      const group = groups.get(key);
      if (group) group.worlds.add(world);
      else groups.set(key, {id, profile, worlds: new Set([world])});
    }
    after = page.next;
    if (firstResults && after && groups.size) {
      firstResults(snapshot());
      firstResults = undefined;
    }
  } while (after !== null);
  return {personas: snapshot(), partial};
}
