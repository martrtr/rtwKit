import { useEffect, useState } from 'react';
import { BridgeError, type Client, type CredentialAction, type CredentialEntry, type CredentialPage } from '@rintawa/bridge';
import { Button, Dialog, Icon, Input, Status } from '@rintawa/ui';
export type Credential = CredentialEntry;
export type KeyChoice = { value: string; id?: string | null };
export const credentialSlot = (id: string) => `ai.connection_${id.replaceAll('-', '')}.api_key`;
export async function listCredentials(client: Client, id: string, signal?: AbortSignal) {
  const entries: Credential[] = []; let offset = 0; let selected: string | null = null;
  for (;;) {
    const page = await client.credential<CredentialPage>('backend', credentialSlot(id), {action: 'list', offset}, signal);
    entries.push(...page.items); selected = page.selected;
    if (page.nextOffset >= page.total) {
      if (page.selectedEntry && !entries.some(entry => entry.id === page.selectedEntry!.id)) entries.push({...page.selectedEntry, owned: false});
      return {entries, selected};
    }
    if (page.nextOffset <= offset) throw new Error('Invalid credential page');
    offset = page.nextOffset;
  }
}
export function ApiKeyField({client, id, label, choice, onChange, disabled, onBusyChange, usingKey}: {
  client: Client; id: string; label: string; choice: KeyChoice; usingKey: boolean; onChange: (choice: KeyChoice) => void; disabled: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const [entries, setEntries] = useState<Credential[]>([]), [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false), [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Credential | 'new' | null>(null), [name, setName] = useState(''), [value, setValue] = useState('');
  const [removing, setRemoving] = useState<Credential | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => client.onPermissionsChanged(() => setRefresh(n => n + 1)), [client]);
  useEffect(() => {setEntries([]); setSelected(null); setEditing(null); setRemoving(null); setValue('');}, [id]);
  useEffect(() => {
    const stop = new AbortController();
    setLoading(true); setError('');
    void listCredentials(client, id, stop.signal).then(result => {
      if (!stop.signal.aborted) { setEntries(result.entries); setSelected(result.selected); setUncertain(false); if (!result.selected && choice.id === undefined && !choice.value) onChange({value: '', id: null}); }
    }).catch(failure => { if (!stop.signal.aborted) setError(failure instanceof Error ? failure.message : 'Keys unavailable'); }).finally(() => {if (!stop.signal.aborted) setLoading(false);});
    return () => stop.abort();
  }, [client, id, refresh]);
  const currentId = choice.id !== undefined ? choice.id : usingKey ? selected : null;
  const current = !choice.value && entries.find(entry => entry.id === currentId);
  const locked = disabled || busy || uncertain || loading;
  const closePicker = () => {if (!busy) {setExpanded(false); setEditing(null); setRemoving(null); setValue('');}};
  const mutate = async (request: CredentialAction, done?: (entry: Credential) => void) => {
    setBusy(true); onBusyChange(true); setError('');
    try {
      const result = await client.credential<Credential>('backend', credentialSlot(id), request);
      done?.(result); setEditing(null); setRemoving(null); setRefresh(n => n + 1);
    } catch (failure) {
      const unknown = !(failure instanceof BridgeError && failure.outcome === 'not-started');
      setUncertain(unknown);
      setError(`${failure instanceof Error ? failure.message : 'Key operation failed'}${unknown ? '. Check saved keys before another change.' : ''}`);
    } finally { setBusy(false); onBusyChange(false); }
  };
  const status = <>
    {error && <Status error>{error === 'permission-denied' ? 'Allow this settings panel to manage keys for its providers.' : error}</Status>}
    {error === 'permission-denied' && <Button disabled={disabled || busy} onClick={() => void client.request('ui.request-permissions', {componentId: 'settings', runtime: ['secret-prompt', 'credential-manage'], httpOrigins: [], secretRead: []}).catch(failure => setError(failure instanceof Error ? failure.message : 'Access unavailable'))}>Allow key access…</Button>}
    {(error || uncertain) && <Button disabled={busy || disabled} onClick={() => { setRefresh(n => n + 1); }}>Reload saved keys</Button>}
  </>;
  return <section className="ai-key-field" aria-label="API key">
    <label htmlFor="ai-api-key">API key</label>
    <Input id="ai-api-key" type="password" autoComplete="new-password" spellCheck={false} value={choice.value} disabled={locked}
      placeholder={current ? `${current.label} · ••••••${current.suffix ?? ''}` : 'Paste your API key'}
      onChange={event => onChange({value: event.target.value, ...(event.target.value ? {} : {id: null})})}/>
    {(choice.value || currentId) && <button className="ai-key-link" type="button" disabled={locked} onClick={() => onChange({value: '', id: null})}>Clear key</button>}
    {current && <p className="ai-help">Selected: {current.label} · ••••••{current.suffix ?? ''}</p>}
    <button className="ai-key-link" type="button" disabled={disabled || busy} aria-haspopup="dialog" aria-expanded={expanded} onClick={() => setExpanded(true)}>Use an existing key</button>
    <div className="ai-key-popup">
    <Dialog open={expanded} title="API key" onClose={closePicker}><div className="ai-key-list">
      {entries.map(entry => <div className="ai-key-row" key={entry.id}>
        <button type="button" className="ai-key-select" disabled={locked} aria-pressed={!choice.value && currentId === entry.id}
          onClick={() => onChange({value: '', id: entry.id})}><strong>{entry.label}</strong><span>••••••{entry.suffix ?? ''}</span></button>
        <span className="ai-key-check" aria-label={!choice.value && currentId === entry.id ? 'Selected' : undefined}>{!choice.value && currentId === entry.id && <Icon name="check" size={18}/>}</span>
        <button type="button" className="icon-button" disabled={locked || entry.owned === false} aria-label={`Edit ${entry.label}`} title="Edit key" onClick={() => { setEditing(entry); setName(entry.label); setValue(''); setRemoving(null); }}><Icon name="edit" size={18}/></button>
        <button type="button" className="icon-button" disabled={locked || entry.owned === false} aria-label={`Delete ${entry.label}`} title="Delete key" onClick={() => { setRemoving(entry); setEditing(null); setValue(''); }}><Icon name="close" size={18}/></button>
      </div>)}
      <Button disabled={locked} onClick={() => {
        setBusy(true); onBusyChange(true); setError('');
        void client.requestSecret('backend', credentialSlot(id)).then(async outcome => {
          if (outcome === 'bound') {
            const result = await listCredentials(client, id);
            setEntries(result.entries); setSelected(result.selected);
            onChange({value: '', id: result.selected});
          } else if (outcome !== 'cancelled') setError(`Shared key: ${outcome}`);
        }).catch(failure => setError(failure instanceof Error ? failure.message : 'Shared key unavailable'))
          .finally(() => {setBusy(false); onBusyChange(false);});
      }}>Choose shared key…</Button>
      {loading && <p className="ai-help">Loading saved keys…</p>}
      {!loading && !entries.length && <p className="ai-help">No saved keys for this provider.</p>}
      {editing && <div className="ai-key-editor">
        <label htmlFor="ai-key-name">Key name</label><Input id="ai-key-name" value={name} maxLength={128} disabled={locked} onChange={e => setName(e.target.value)}/>
        <label htmlFor="ai-key-value">{editing === 'new' ? 'API key' : 'Replacement key (leave empty to keep current value)'}</label>
        <Input id="ai-key-value" type="password" autoComplete="new-password" spellCheck={false} value={value} disabled={locked} onChange={e => setValue(e.target.value)}/>
        {editing !== 'new' && value && <p className="ai-help">Replacing this key changes it for every connected World.</p>}
        <div><Button disabled={busy} onClick={() => {setEditing(null); setValue('');}}>Cancel</Button><Button disabled={locked || !name.trim() || (editing === 'new' && !value)} onClick={() => {
          const entered = value; setValue('');
          void mutate(editing === 'new' ? {action: 'create', label: name.trim(), value: entered, display: {suffixChars: 4}} : {action: 'edit', id: editing.id, revision: editing.revision, label: name.trim(), value: entered || null}, editing === 'new' ? entry => onChange({value: '', id: entry.id}) : undefined);
        }}>Save key</Button></div>
      </div>}
      {removing && <div role="alert"><p>Delete {removing.label}? Connected Worlds will lose access.</p><Button disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button><Button disabled={locked} onClick={() => void mutate({action: 'delete', id: removing.id, revision: removing.revision}, () => {if (choice.id === removing.id) onChange({value: ''});})}>Delete key</Button></div>}
      {status}
      <button className="ai-key-link" type="button" disabled={locked} onClick={() => { setEditing('new'); setName(label); setValue(''); setRemoving(null); }}>Add new key</button>
    </div></Dialog>
    </div>
    {!expanded && status}
  </section>;
}
