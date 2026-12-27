import { useEffect, useState } from 'react';
import type { Caller, RootBridge, View } from '@rintawa/bridge';
import { DomainClient, observeResource } from '@rintawa/domain';
import { Button, Dialog, Icon } from '@rintawa/ui';
import { Surface } from './Surface';
import type { Snapshot } from './Permissions';
import { t } from './i18n';

const updateState = { presentation: 'application-update' };
type Badge = { componentId: string; behind: number | null; needsAccess?: boolean };

export function UpdateIndicator({ bridge, views }: { bridge: RootBridge; views: View[] }) {
  const [badge, setBadge] = useState<(Badge & { instanceId: string }) | null>(null);
  const [open, setOpen] = useState<View | null>(null);
  useEffect(() => {
    const client = bridge.client;
    const watch = observeResource({
      client, points: ['rintawa/packages/update-changed/v1'], interval: 30_000,
      read: async signal => {
        const owners = await client.request('runtime-context.selected-providers', { id: 'rintawa.packages', version: 1 }) as Caller[];
        if (owners.length !== 1) return null;
        const owner = owners[0];
        const domain = new DomainClient({ query: (point, bytes, abort) => client.queryPeer(point, bytes, owner, abort) }, 'rintawa/packages/v1');
        const policy = await client.request('runtime-policy.live-component', {
          scopeId:'host', instanceId:owner.instanceId, componentId:owner.componentId,
        }) as Snapshot;
        if (policy.target.activation !== owner.activation) return null;
        const hints = policy.builtinActions?.length ? {builtinActions:policy.builtinActions} : {};
        const result = await domain.request<Badge | null>('application-badge', hints, signal);
        if (!result || typeof result.componentId !== 'string' ||
            (result.behind !== null && (!Number.isSafeInteger(result.behind) || result.behind < 1))) return null;
        return { ...result, instanceId: owner.instanceId };
      },
      apply: setBadge,
      failed: () => setBadge(null),
    });
    return () => watch.close();
  }, [bridge]);

  const target = badge && views.find(view => view.worldId === null &&
    view.restoreKey.instanceId === badge.instanceId && view.restoreKey.componentId === badge.componentId);
  const title = t('Rintawa update');
  const close = () => setOpen(null);
  return <>
    {target && <Button className="update-indicator" title={title} aria-label={title} onClick={() => setOpen(target)}>
      <Icon name={badge.needsAccess?'lock':'download'} size={19}/>{badge.behind!==null && <span>{badge.behind}</span>}
    </Button>}
    {open && <div className="update-overlay">
      <Dialog open title={title} onClose={close}>
        <Surface bridge={bridge} view={open} label={title} state={updateState} onClose={close}/>
      </Dialog>
    </div>}
  </>;
}
