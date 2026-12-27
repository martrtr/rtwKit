import { useEffect, useState } from 'react';
import type { Client, View } from '@rintawa/bridge';
import { observeResource } from '@rintawa/domain';
import { viewFacet, contextFacet } from '@rintawa/ui/contributions';

function chatPlan(scope: string | null) {
  const scenes = viewFacet(scope, 'rintawa/chat/scenes/v1', 'title');
  const messages = contextFacet(scope, 'rintawa.chat.entry-ref@1');
  const composer = contextFacet(scope, 'rintawa.chat.composer@1');
  const timelines = contextFacet(scope, 'rintawa.chat.timeline@1');
  return (views: View[]) => {
    const a = scenes(views), b = messages(views), c = composer(views), d = timelines(views);
    return {
      scenes: a.items, messages: b.items, composer: c.items, timelines: d.items,
      error: a.rejected || b.rejected || c.rejected || d.rejected ? 'Some actions are invalid or ambiguous.' : '',
    };
  };
}

const empty = chatPlan(null)([]);

export function useChatTools(client: Client | null) {
  const [catalog, update] = useState(empty);
  useEffect(() => {
    if (!client) { update(empty); return; }
    const tools = chatPlan(client.worldId);
    const watch = observeResource({
      client,
      read: async () => tools(await client.views()),
      apply: next => update(prev => prev.scenes === next.scenes && prev.messages === next.messages &&
        prev.timelines === next.timelines && prev.composer === next.composer && prev.error === next.error ? prev : next),
      failed: error => update({...empty, error: error instanceof Error ? error.message : 'Actions unavailable.'}),
    });
    return () => watch.close();
  }, [client]);
  return catalog;
}
