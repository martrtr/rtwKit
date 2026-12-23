import { BridgeError } from '@rintawa/bridge';

export type CreatedWorldIdentity = { worldId: string };

/** Reconcile only the caller-assigned identity; names are never evidence. */
export async function findCreatedWorld<T extends CreatedWorldIdentity>(worldId: string, read: () => Promise<T[]>): Promise<T | null> {
  const matches = (await read()).filter(world => world.worldId === worldId);
  if (matches.length > 1) throw new Error('Duplicate World identity in catalog.');
  return matches[0] ?? null;
}

/** One mutation at most. An uncertain response becomes a read obligation. */
export async function createWorldOnce<T extends CreatedWorldIdentity>(worldId: string, invoke: () => Promise<T>, read: () => Promise<T[]>): Promise<T | null> {
  try {
    const world = await invoke();
    if (world.worldId === worldId) return world;
  } catch (error) {
    if (error instanceof BridgeError && error.outcome === 'not-started') throw error;
  }
  try { return await findCreatedWorld(worldId, read); }
  catch { return null; } // Unknown outcome remains explicitly pending in the shell.
}
