import { displayProviderError } from './provider-errors';
import { t } from './i18n.ts';
import { useEffect, useState } from 'react';
import { BridgeError, type Client, type CredentialAction, type CredentialEntry, type CredentialPage } from '@rintawa/bridge';
import { Button, Dialog, Icon, Input, Notice, Status } from '@rintawa/ui';
export type Credential = CredentialEntry;
export type KeyChoice = { value: string; id?: string | null; preview?: string; bound?: boolean };
export const credentialSlot = (id: string, localOnly = false) => `shared.${localOnly ? 'local' : 'global'}.ai.connection_${id.replaceAll('-', '')}.api_key`;
export async function listCredentials(client: Client, id: string, localOnly: boolean, signal?: AbortSignal) {
  const entries: Credential[] = []; let offset = 0; let selected: string | null = null;
  for (;;) {
    const page = await client.credential<CredentialPage>('backend', credentialSlot(id, localOnly), {action: 'list', offset}, signal);
    entries.push(...page.items); selected = page.selected;
    if (page.nextOffset >= page.total) {
      if (page.selectedEntry && !entries.some(entry => entry.id === page.selectedEntry!.id)) entries.push({...page.selectedEntry, owned: false});
      return {entries, selected};
    }
    if (page.nextOffset <= offset) throw new Error('Invalid credential page');
    offset = page.nextOffset;
  }
}
export function ApiKeyField({client, id, localOnly, label, choice, onChange, disabled, onBusyChange, usingKey, unsaved}: {
  client: Client; id: string; localOnly: boolean; label: string; choice: KeyChoice; usingKey: boolean; unsaved:boolean; onChange: (choice: KeyChoice) => void; disabled: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const [entries, setEntries] = useState<Credential[]>([]), [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false), [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Credential | 'new' | null>(null), [name, setName] = useState(''), [value, setValue] = useState('');
  const [removing, setRemoving] = useState<Credential | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => client.onPermissionsChanged(() => setRefresh(n => n + 1)), [client]);
  useEffect(() => {setEntries([]); setSelected(null); setEditing(null); setRemoving(null); setValue('');}, [id, localOnly]);
  useEffect(() => {
    const stop = new AbortController();
    setLoading(true); setError('');
    const load = async () => {
      try { return await listCredentials(client, id, localOnly, stop.signal); }
      catch (failure) {
        // A stale read can be retried; never replay a credential mutation.
        if (stop.signal.aborted || !(failure instanceof BridgeError) || failure.code !== 'stale') throw failure;
        return listCredentials(client, id, localOnly, stop.signal);
      }
    };
    void load().then(result => {
      if (!stop.signal.aborted) { setEntries(result.entries); setSelected(result.selected); setUncertain(false); }
    }).catch(failure => { if (!stop.signal.aborted) setError(failure instanceof Error ? failure.message : 'Keys unavailable'); }).finally(() => {if (!stop.signal.aborted) setLoading(false);});
    return () => stop.abort();
  }, [client, id, localOnly, refresh]);
  const currentId = choice.id !== undefined ? choice.id : usingKey ? selected : null;
  const current = !choice.value && entries.find(entry => entry.id === currentId);
  const locked = disabled || busy || uncertain || loading;
  const closePicker = () => {if (!busy) {setExpanded(false); setEditing(null); setRemoving(null); setValue('');}};
  const mutate = async (request: CredentialAction, done?: (entry: Credential) => void) => {
    setBusy(true); onBusyChange(true); setError('');
    try {
      const result = await client.credential<Credential>('backend', credentialSlot(id, localOnly), request);
      done?.(result); setEditing(null); setRemoving(null); setRefresh(n => n + 1);
    } catch (failure) {
      const unknown = !(failure instanceof BridgeError && failure.outcome === 'not-started');
      setUncertain(unknown);
      const stale = failure instanceof BridgeError && failure.code === 'stale';
      setError(stale ? 'stale' : `${failure instanceof Error ? failure.message : 'Key operation failed'}${unknown ? '. Checking saved keys before another change.' : ''}`);
      if (unknown || stale) setRefresh(n => n + 1);
    } finally { setBusy(false); onBusyChange(false); }
  };
  const selectKey = (entryId:string) => {
    if (!unsaved) {
      if(entryId!==choice.id||!choice.preview)onChange({value:'',id:entryId,bound:entryId===selected});
      return;
    }
    void mutate({action:'select',id:entryId},()=>onChange({value:'',id:entryId,bound:true}));
  };
  const status = <>
    {error === 'permission-denied' && <Status error>{t('Allow this settings panel to manage keys for its providers.')}</Status>}
    {error && error !== 'stale' && error !== 'permission-denied' && <Notice level="error" message={
      error.endsWith('. Checking saved keys before another change.')
        ? t('{error}. Checking saved keys before another change.', {error:displayProviderError(error.slice(0,-'. Checking saved keys before another change.'.length))})
        : displayProviderError(error)
    } />}
    {(error === 'permission-denied' || error === 'stale') && <Button disabled={disabled || busy} onClick={() => void client.request('ui.request-permissions', {
      reuseAcrossScopes: !localOnly, components: [
        {componentId: 'settings', runtime: ['secret-prompt', 'credential-manage']},
        {componentId: 'backend', runtime: ['shared-credential-read', 'published-preference-write']},
      ],
    }).catch(failure => setError(failure instanceof Error ? failure.message : 'Access unavailable'))}>{t('Allow key access…')}</Button>}
  </>;
  const setup=client.initialState.presentedAs==='setup';
  const keys=<div className="ai-key-list">
      {entries.map(entry => <div className="ai-key-row" key={entry.id}>
        <button type="button" className="ai-key-select" disabled={locked} aria-pressed={!choice.value && currentId === entry.id}
          onClick={() => void selectKey(entry.id)}><strong>{entry.label}</strong><span>••••••{entry.suffix ?? ''}</span></button>
        <span className="ai-key-check" aria-label={!choice.value && currentId === entry.id ? t('Selected') : undefined}>{!choice.value && currentId === entry.id && <Icon name="check" size={18}/>}</span>
        <button type="button" className="icon-button" disabled={locked || entry.owned === false} aria-label={t('{action} {name}', {action:t('Edit'),name:entry.label})} title={t('Edit key')} onClick={() => { setEditing(entry); setName(entry.label); setValue(''); setRemoving(null); }}><Icon name="edit" size={18}/></button>
        <button type="button" className="icon-button" disabled={locked || entry.owned === false} aria-label={t('{action} {name}', {action:t('Delete'),name:entry.label})} title={t('Delete key')} onClick={() => { setRemoving(entry); setEditing(null); setValue(''); }}><Icon name="close" size={18}/></button>
      </div>)}
      <Button disabled={locked} onClick={() => {
        setBusy(true); onBusyChange(true); setError('');
        void client.requestSecret('backend', credentialSlot(id, localOnly)).then(async outcome => {
          if (outcome === 'bound') {
            const result = await listCredentials(client, id, localOnly);
            setEntries(result.entries); setSelected(result.selected);
            onChange({value: '', id: result.selected,bound:true});
          } else if (outcome === 'stale') setRefresh(n => n + 1);
          else if (outcome !== 'cancelled') setError('Shared key unavailable');
        }).catch(failure => setError(failure instanceof Error ? failure.message : 'Shared key unavailable'))
          .finally(() => {setBusy(false); onBusyChange(false);});
      }}>{t('Choose shared key…')}</Button>
      {loading && <p className="ai-help">{t('Loading saved keys…')}</p>}
      {!loading && !entries.length && <p className="ai-help">{t('No saved keys for this provider.')}</p>}
      {editing && <div className="ai-key-editor">
        <label htmlFor="ai-key-name">{t('Key name')}</label><Input id="ai-key-name" value={name} maxLength={128} disabled={locked} onChange={e => setName(e.target.value)}/>
        <label htmlFor="ai-key-value">{editing === 'new' ? t('API key') : t('Replacement key (leave empty to keep current value)')}</label>
        <Input id="ai-key-value" type="password" autoComplete="new-password" spellCheck={false} value={value} disabled={locked} onChange={e => setValue(e.target.value)}/>
        {editing !== 'new' && value && <p className="ai-help">{t('Replacing this key changes it for every connected World.')}</p>}
        <div><Button disabled={busy} onClick={() => {setEditing(null); setValue('');}}>{t('Cancel')}</Button><Button disabled={locked || !name.trim() || (editing === 'new' && !value)} onClick={() => {
          const entered = value; setValue('');
          void mutate(editing === 'new' ? {action: 'create', label: name.trim(), value: entered, display: {suffixChars: 4}} : {action: 'edit', id: editing.id, revision: editing.revision, label: name.trim(), value: entered || null}, editing === 'new' || (choice.id===editing.id && choice.preview && entered) ? entry => onChange({value:'',id:entry.id,preview:entered}) : undefined);
        }}>{t('Save key')}</Button></div>
      </div>}
      {removing && <div role="alert"><p>{t('Delete {name}? Connected Worlds will lose access.', {name:removing.label})}</p><Button disabled={busy} onClick={() => setRemoving(null)}>{t('Cancel')}</Button><Button disabled={locked} onClick={() => void mutate({action: 'delete', id: removing.id, revision: removing.revision}, () => {if (choice.id === removing.id) onChange({value: ''});})}>{t('Delete key')}</Button></div>}
      {status}
      {(choice.value || currentId || usingKey) && <Button disabled={locked} onClick={() => {onChange({value: '', id: null}); closePicker();}}>{t('Use without API key')}</Button>}
      <button className="ai-key-link" type="button" disabled={locked} onClick={() => { setEditing('new'); setName(label); setValue(''); setRemoving(null); }}>{t('Add new key')}</button>
    </div>;
  return <section className="ai-key-field" aria-label={t('API key')}>
    <label htmlFor="ai-api-key">{t('API key')}</label>
    <Input id="ai-api-key" type="password" autoComplete="new-password" spellCheck={false} value={choice.value} disabled={disabled || busy || uncertain}
      placeholder={current ? `${current.label} · ••••••${current.suffix ?? ''}` : t('Paste your API key')}
      onChange={event => onChange({value: event.target.value, ...(event.target.value ? {} : {id: null})})}/>
    {!locked && !error && usingKey && !choice.value && !current && <p className="ai-help">{t('API key required. Select a saved key or enter a new one.')}</p>}
    <button className="ai-key-link" type="button" disabled={disabled || busy} aria-haspopup={setup?undefined:"dialog"} aria-expanded={expanded} onClick={() => {if(expanded){closePicker();return;}setRefresh(n => n + 1); setExpanded(true);}}>{t('Use an existing key')}</button>
    <div className="ai-key-popup">
    {setup?expanded&&keys:<Dialog open={expanded} title={t('API key')} onClose={closePicker}>{keys}</Dialog>}
    </div>
    {!expanded && status}
  </section>;
}
