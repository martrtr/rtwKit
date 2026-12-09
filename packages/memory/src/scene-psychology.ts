// The stock scene setup is a consumer of owner contracts, not another owner of
// actor identities, Scene membership, or subscription settings.
type Owner = 'scenes' | 'roleplay' | 'characters' | 'memory';
type Page<T> = { items: T[]; next: string | null };
type Scene = { id: string; scene: { revision: string } };
type Roles = { playerId: string; narratorId: string; revision: string };
type Character = { id: string; profile: { name: string } };
type Subscription = {
  id: string; revision: string; observerId: string; conversationId: string;
  lastEntryId: string | null; enabled: boolean; narrationEnabled?: boolean; automaticEnabled?: boolean;
};
type Capture = { id: string; kind: 'subscription' | 'character'; expectedRevision?: string; checkpoint?: string | null };
type Cognition = { state: null | { revision: string; enabled: boolean } };
type Actor = { id: string; label: string; status: string };
export type ScenePsychologyProgress = { phase: string; actors: Actor[] };
type Dependencies = {
  read: <T>(owner: Owner, method: string, args?: Record<string, unknown>) => Promise<T>;
  allocate: () => Promise<string>;
  mutate: (method: string, args: Record<string, unknown>, capture: Capture) => Promise<boolean>;
  isNotFound: (error: unknown) => boolean;
  isDuplicate: (error: unknown) => boolean;
  progress: (value: ScenePsychologyProgress) => void;
};

export async function enableScenePsychology(conversationId: string, deps: Dependencies): Promise<string[] | null> {
  const { read, allocate, mutate, isNotFound, isDuplicate, progress } = deps;
  const actors: Actor[] = [];
  const enabled: string[] = [];
  const publish = (phase: string) => progress({ phase, actors: actors.map(a => ({ ...a })) });
  let current: Actor | undefined;
  try {
    publish('Reading scene members…');
    const scene = await read<Scene>('scenes', 'get-scene', { sceneId: conversationId });
    if (scene.id !== conversationId) throw new Error('Scene identity mismatch.');
    const roles = await read<Roles>('roleplay', 'get-roles');
    if (!roles.playerId || !roles.narratorId) throw new Error('Player role unavailable.');
    const members = new Set<string>();
    let after: string | null = null;
    do {
      const page: Page<{ itemId: string }> & { sceneId: string; revision: string } = await read('scenes', 'list-members', {
        sceneId: conversationId, expectedRevision: scene.scene.revision, after,
      });
      if (page.sceneId !== conversationId || page.revision !== scene.scene.revision || page.next && after && page.next <= after) throw new Error('Scene changed while reading members.');
      for (const item of page.items) members.add(item.itemId);
      after = page.next;
    } while (after);
    for (const id of members) {
      if (id === roles.playerId || id === roles.narratorId) continue;
      let character: Character;
      try { character = await read('characters', 'get', { itemId: id }); }
      catch (error) { if (isNotFound(error)) continue; throw error; }
      if (character.id !== id || !character.profile?.name?.trim()) throw new Error('Invalid character profile.');
      actors.push({ id, label: character.profile.name, status: 'Not started' });
    }
    if (!actors.length) { publish('No non-player Characters in this scene.'); return enabled; }
    publish('Reading existing subscriptions…');
    const readSubscriptions = async () => {
      const subscriptions = new Map<string, Subscription>();
      let after: string | null = null;
      do {
        const page: Page<Subscription> = await read('memory', 'list-subscriptions', after ? { after } : {});
        if (page.next && after && page.next <= after) throw new Error('Invalid subscription page.');
        for (const sub of page.items) if (sub.conversationId === conversationId) {
          if (subscriptions.has(sub.observerId)) throw new Error('Duplicate observer subscription.');
          subscriptions.set(sub.observerId, sub);
        }
        after = page.next;
      } while (after);
      return subscriptions;
    };
    const subscriptions = await readSubscriptions();
    const latest = await read<Scene>('scenes', 'get-scene', { sceneId: conversationId });
    const currentRoles = await read<Roles>('roleplay', 'get-roles');
    if (latest.id !== scene.id || latest.scene.revision !== scene.scene.revision || currentRoles.playerId !== roles.playerId || currentRoles.narratorId !== roles.narratorId || currentRoles.revision !== roles.revision) throw new Error('Scene or player role changed; try again.');

    for (const actor of actors) {
      current = actor;
      actor.status = 'Setting up…'; publish('Enabling private psychology…');
      let sub = subscriptions.get(actor.id);
      let created = !sub;
      let id = sub?.id ?? await allocate();
      if (created) {
        try {
          if (!await mutate('begin-create-subscription', { subscriptionId: id, observerId: actor.id, conversationId }, { id, kind: 'subscription' })) {
            actor.status = 'Unconfirmed; check saved state.'; publish('Stopped before further changes.'); return null;
          }
        } catch (error) {
          // A known conflict may be the background default enrollment winning.
          // Read the exact pair; never resubmit create or reset its saved cadence.
          if (!isDuplicate(error)) throw error;
          sub = (await readSubscriptions()).get(actor.id);
          if (!sub) throw error;
          id = sub.id; created = false;
        }
      }
      const refresh = async () => {
        const value = await read<Subscription>('memory', 'get-subscription', { subscriptionId: id });
        if (value.id !== id || value.observerId !== actor.id || value.conversationId !== conversationId) throw new Error('Subscription identity mismatch.');
        return value;
      };
      sub = await refresh();
      const change = async (method: string, extra: Record<string, unknown>, cognition = false) => {
        const expected = sub!;
        const revision = cognition ? { characterId: actor.id } : { subscriptionId: id, expectedRevision: expected.revision };
        if (!await mutate(method, { ...revision, ...extra }, {
          id: cognition ? actor.id : id, kind: cognition ? 'character' : 'subscription', expectedRevision: expected.revision, checkpoint: expected.lastEntryId,
        })) {
          actor.status = 'Unconfirmed; check saved state.';
          publish('Stopped before further changes.');
          return false;
        }
        sub = await refresh();
        return true;
      };
      // New pairs use one batch of up to eight messages. Do not erase a saved
      // cadence or extraction/affect settings on a pre-existing subscription.
      if (created && !await change('begin-set-automatic-policy', { targetMessages: 8 })) return null;
      if (created && !await change('begin-configure-extraction', { settings: { enabled:true, batchSize:8, maxRecords:3, maxBodyBytes:1024, instructions:'' } })) return null;
      const { state } = await read<Cognition>('memory', 'get-cognition', { characterId: actor.id });
      if (!state?.enabled && !await change('begin-configure-cognition', { expectedStateRevision: state?.revision ?? null, enabled: true, value:null }, true)) return null;
      if (!sub.narrationEnabled && !await change('begin-set-narration', { enabled: true })) return null;
      if (!sub.enabled && !await change('begin-set-enabled', { enabled: true })) return null;
      if (!sub.automaticEnabled && !await change('begin-set-automatic', { enabled: true })) return null;
      actor.status = 'Enabled';
      enabled.push(actor.id);
      publish('Enabling private psychology…');
      current = undefined;
    }
    publish('Scene psychology enabled.');
    return enabled;
  } catch (error) {
    if (current) current.status = 'Stopped; check the error and saved settings.';
    publish('Setup stopped. Earlier confirmed changes are retained.');
    throw error;
  }
}
