import { useEffect, useRef, useState } from 'react';
import { BridgeError, resolveView, type RootBridge, type View, type PermissionRequest, type PermissionReview } from '@rintawa/bridge';
import { Button, Dialog, Status, formatError } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';

type Rights = { granted: string[]; httpOrigins: string[]; secretRead: string[] };
export type Snapshot = Rights & {
  nativeActions?: Record<string,string>;
  builtinActions?: string[];
  target: { scopeId: string; instanceId: string; componentId: string; artifact: string; activation: string };
  requested: string[];
  requestedSecretRead: string[];
  reusable: Rights;
  persisted: Rights;
};
type Inspection = { request: PermissionRequest; snapshot: Snapshot };
type Kind = 'runtime' | 'origin' | 'secret' | 'builtin';
type Choice = { key: string; kind: Kind; value: string; label: string };
export const permissionLabels: Record<string, string> = {
  'asset-import': 'Import files into this world',
  'asset-read': 'Read world assets',
  'user-resource-import': 'Import selected files',
  'profile-read': 'Read your local display name and avatar',
  'native-action': 'Use individually approved native actions',
  'websocket-connect': 'Connect to WebSocket servers',
  'websocket-insecure': 'Allow unencrypted public WebSocket connections',
  'component-secret': 'Create and read private keys for this component',
  'http-request': 'Connect to servers', 'shared-credential-read': 'Use shared provider credentials',
  'published-preference-read': 'Read shared configuration', 'published-preference-write': 'Change shared settings for all worlds',
  'user-resource-read': 'Read selected files', 'background-task': 'Run background work',
  'world-session-read': 'Read World sessions',
  'credential-manage': 'Manage saved credentials', 'secret-prompt': 'Open the saved credential picker',
};

function missing({request, snapshot}: Inspection, reuse: boolean): Choice[] {
  const rights = reuse ? snapshot.reusable : snapshot;
  const choice = (kind: Kind, value: string, label: string) =>
    ({kind, value, label, key: JSON.stringify([request.componentId, kind, value])});
  const addLocalOrigin = !reuse && request.httpOrigins.some(v => !rights.httpOrigins.includes(v));
  const runtimeGranted = (v: string) => addLocalOrigin && v === 'http-request'
    ? snapshot.persisted.granted.includes(v) : rights.granted.includes(v);
  const action = request.builtinAction;
  return [
    ...request.runtime.filter(v => !runtimeGranted(v)).map(v => choice('runtime', v, t(permissionLabels[v] ?? v))),
    ...request.httpOrigins.filter(v => !rights.httpOrigins.includes(v)).map(v => choice('origin', v, t('Access local server: {origin}',{origin:v}))),
    ...request.secretRead.filter(v => !rights.secretRead.includes(v)).map(v => choice('secret', v, t('Read saved credential: {path}',{path:v}))),
    ...(action && !Object.hasOwn(snapshot.nativeActions??{},action) ? [choice('builtin',action,
      action==='rintawa.application.replace' ? t('Update Core and the launcher') : action)] : []),
  ];
}

async function inspect(bridge: RootBridge, view: View, request: PermissionRequest): Promise<Inspection> {
  const target = {scopeId: view.worldId ? 'world:' + view.worldId : 'host', instanceId: view.restoreKey.instanceId, componentId: request.componentId};
  for (let attempt = 0; ; attempt++) {
    try {
      const snapshot = await bridge.client.request('runtime-policy.live-component', target) as Snapshot;
      if ((request.builtinAction && (view.worldId!==null || !snapshot.builtinActions?.includes(request.builtinAction))) ||
          request.runtime.some(r => !snapshot.requested.includes(r)) ||
          request.secretRead.some(path => !snapshot.requestedSecretRead.some(pattern => pattern === path || (pattern.endsWith('.*') && path.startsWith(pattern.slice(0, -1)))))) {
        throw new Error('The component did not declare the requested access.');
      }
      return {request, snapshot};
    } catch (failure) {
      if (attempt >= 9 || !(failure instanceof BridgeError) || failure.code !== 'unavailable') throw failure;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}

export function Permissions({ bridge, source, scopeTitle, close }: {
  bridge: RootBridge; source: { view: View; request: PermissionReview }; scopeTitle: string; close: () => void;
}) {
  useLocale();
  const {view, request} = source;
  const [inspections, setInspections] = useState<Inspection[]>([]);
  const [reuse, setReuse] = useState(request.reuseAcrossScopes);
  const [excluded, setExcluded] = useState(new Set<string>());
  const [busy, setBusy] = useState(false), [unknown, setUnknown] = useState(false);
  const [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let disposed = false;
    setError('');
    setInspections([]);
    void Promise.all(request.components.map(component => inspect(bridge, view, component))).then(results => {
      if (disposed) return;
      if (results.every(result => !missing(result, reuse).some(c => !excluded.has(c.key)))) {
        bridge.notifyPermissionsChanged(view.id);
        close();
      } else {
        setInspections(results);
        setUnknown(false);
      }
    }).catch(failure => { if (!disposed) setError(failure instanceof Error ? failure.message : 'Access unavailable'); });
    return () => { disposed = true; };
    // A fresh read runs on entry and explicit reconciliation. Toggling choices is local.
  }, [bridge, source, attempt, close]);

  const groups = inspections.map(inspection => ({...inspection, choices: missing(inspection, reuse)}));
  const hasChoices = groups.some(g => g.choices.length > 0);
  const checked = (choice: Choice) => !excluded.has(choice.key);
  const invalidAction = groups.some(({snapshot,choices}) => choices.some(c=>c.kind==='builtin' && checked(c))
    && !snapshot.granted.includes('native-action') && !choices.some(c=>c.kind==='runtime' && c.value==='native-action' && checked(c)));
  const invalidOrigin = groups.some(({snapshot, choices}) => choices.some(c => c.kind === 'origin' && checked(c))
    && !(reuse ? snapshot.reusable : snapshot.persisted).granted.includes('http-request')
    && !choices.some(c => c.kind === 'runtime' && c.value === 'http-request' && checked(c)));

  const apply = async () => {
    setBusy(true); setError('');
    try {
      const current = resolveView(view.restoreKey, await bridge.list());
      if (!current || current.id !== view.id || current.activation !== view.activation) throw new Error('The requesting extension stopped. Reopen its settings.');
      for (const {snapshot, choices} of groups) {
        if (!mounted.current) return;
        const selected = choices.filter(checked);
        if (!selected.length) continue;
        const values = (kind: Kind) => selected.filter(c => c.kind === kind).map(c => c.value);
        if (selected.some(c=>c.kind!=='builtin')) await bridge.client.request('runtime-policy.apply-live-change', {change: {
          target: snapshot.target, ...(reuse ? {reuseAcrossScopes: true} : {}),
          delta: {grantRuntime: values('runtime'), allowHttpOrigins: values('origin'), allowSecretRead: values('secret')},
        }});
        const [approveBuiltin] = values('builtin');
        if (approveBuiltin) await bridge.client.request('runtime-policy.apply-live-change', {
          change:{target:snapshot.target,approveBuiltin},
        });
      }
      if (mounted.current) { bridge.notifyPermissionsChanged(view.id); close(); }
    } catch (failure) {
      if (mounted.current) {
        setUnknown(true);
        setError(failure instanceof Error ? failure.message : 'Access update unavailable');
      }
    } finally { if (mounted.current) setBusy(false); }
  };
  if (!inspections.length && !error) return null;
  return <Dialog open title={t('Allow access')} onClose={() => { if (!busy) close(); }}>
    <p>{t('{name} requests access for {scope}.',{name:t(view.title),scope:view.worldId?scopeTitle:t('Home')})}</p>
    {request.reuseAcrossScopes && <label className="permission-choice orbit-row"><input className="manage-switch" type="checkbox" checked={reuse} disabled={busy || unknown}
      onChange={e => {setReuse(e.target.checked); setExcluded(new Set());}}/> {t('Remember for this extension build in Home and all current and future Worlds')}</label>}
    {groups.map(({snapshot, choices}) => choices.length > 0 && <div key={snapshot.target.componentId}>
      {groups.length > 1 && <strong>{snapshot.target.componentId}</strong>}
      <ul className="permission-summary">{choices.map(c => <li key={c.key}>{c.label}</li>)}</ul>
      {choices.some(c=>c.kind==='builtin') && <>
        <strong>{snapshot.target.instanceId}/{snapshot.target.componentId}</strong>
        <code className="permission-artifact">{snapshot.target.artifact}</code>
      </>}
      <details className="permission-details"><summary>{t('Choose individual permissions')}</summary><p className="dialog-description">{snapshot.target.instanceId}/{snapshot.target.componentId}</p>
        <code className="permission-artifact">{snapshot.target.artifact}</code>
        <div className="orbit-group">{choices.map(c => <label className="permission-choice orbit-row" key={c.key}><input className="manage-switch" type="checkbox" disabled={busy || unknown} checked={checked(c)}
          onChange={e => {const on = e.target.checked; setExcluded(old => {const next = new Set(old); if (on) next.delete(c.key); else next.add(c.key); return next;});}}/>{c.label}</label>)}</div>
      </details>
    </div>)}
    {!!inspections.length && !hasChoices && <Status>{t('Already allowed here.')}</Status>}
    {error && <Status error>{formatError(error, undefined, t)}{unknown && ' ' + t('Check current access before making another decision.')}</Status>}
    <footer><Button disabled={busy} onClick={close}>{t('Cancel')}</Button>{unknown || (!inspections.length && error)
      ? <Button onClick={() => setAttempt(v => v + 1)}>{t('Check current access')}</Button>
      : <Button className="primary" disabled={busy || invalidOrigin || invalidAction || (hasChoices && !groups.some(g => g.choices.some(checked)))} onClick={() => void apply()}>{t('Allow selected')}</Button>}</footer>
  </Dialog>;
}
