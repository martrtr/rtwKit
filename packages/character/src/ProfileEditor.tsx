import { t } from './i18n.ts';
import { useEffect, useState } from 'react';
import { type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient } from '@rintawa/domain';
import { PromptAction, generateDraft, readTextAsset, Notice, FileInput, AssetImage, Button, Dialog, Status } from '@rintawa/ui';

export type Profile = { revision: string; name: string; description: AssetRef | null; personality: AssetRef | null; portrait: AssetRef | null };
export type Character = { id: string; profile: Profile };
type Draft = { name: string; description: string; personality: string; portrait: AssetRef | null };
const blank = (): Draft => ({ name: '', description: '', personality: '', portrait: null });
function readText(client: Client, reference: AssetRef | null, signal: AbortSignal): Promise<string> {
  return reference ? readTextAsset(client, reference, { mediaTypes: ['text/plain'], maximumBytes: 4 * 1024 * 1024, signal }) : Promise.resolve('');
}
async function importAsset(client: Client, domain: DomainClient, blob: Blob, name: string): Promise<AssetRef> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const digest = 'sha256:' + Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
  const resource = await client.upload(blob, name);
  try {
    const operation = await domain.begin('begin-store-asset', { resource });
    const result = await domain.wait(operation);
    if (result.status === 'failed') throw new Error(result.reason);
    if (result.status === 'unknown') throw new Error('Asset outcome unknown; reread the exact asset before retrying.');
    return { digest, size: String(bytes.length), mediaType: blob.type };
  } finally { void domain.request('discard-resource', { resource }).catch(() => {}); }
}
export function ProfileEditor({ client, player, selected, onSaved, onCancel, onDeleted, onBusyChange }: { client: Client; player?:boolean; selected: Character | null; onSaved: (item: Character) => void; onCancel: () => void; onDeleted:(id:string)=>void; onBusyChange:(busy:boolean)=>void }) {
  const [draft, setDraft] = useState<Draft>(blank);
  const [original, setOriginal] = useState<{ selected: Character; draft: Draft } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, retryLoad] = useState(0);
  const source = selected && original?.selected.id === selected.id && original.selected.profile.revision === selected.profile.revision ? original.draft : null;
  const loading = !!selected && !source;
  const [busy, setBusy] = useState(false);
  const [confirmDelete,setConfirmDelete]=useState(false);
  useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
  const [error, setError] = useState('');
  useEffect(() => {
    const stop = new AbortController();
    setError(''); setLoadError(''); setDraft(blank()); setOriginal(null);
    if (selected) {
      Promise.all([readText(client, selected.profile.description, stop.signal), readText(client, selected.profile.personality, stop.signal)])
        .then(([description, personality]) => {
          if (stop.signal.aborted) return;
          const loaded = { name: selected.profile.name, description, personality, portrait: selected.profile.portrait };
          setDraft(loaded); setOriginal({ selected, draft: loaded });
        })
        .catch(error => { if (!stop.signal.aborted) setLoadError(error instanceof Error ? error.message : String(error)); });
    }
    return () => stop.abort();
  }, [client, selected?.id, selected?.profile.revision, loadAttempt]);
  const domain = new DomainClient(client, 'rintawa/character/v2');
  const useProfile = async () => {
    setBusy(true); setError('');
    try {
      const local = await client.localProfile();
      if (!local) {setError('Set up your local profile first.');return;}
      const portrait = local.avatar ? await importAsset(client,domain,local.avatar,'avatar.png') : null;
      setDraft(previous=>({...previous,name:local.name,portrait}));
    } catch (failure) {
      setError((failure as {code?:string}).code==='permission-denied'?'Local profile access is disabled.':'Could not copy the local profile.');
    } finally {setBusy(false);}
  };
  const save = async () => {
    if (loading || busy) return;
    setBusy(true); setError('');
    try {
      if (!draft.name.trim()) throw new Error('Enter a name.');
      const textAsset = async (text: string, label: string) => text ? importAsset(client, domain, new Blob([text], { type: 'text/plain' }), label) : null;
      const description = selected && draft.description === source?.description ? selected.profile.description : await textAsset(draft.description, 'description.txt');
      const personality = selected && draft.personality === source?.personality ? selected.profile.personality : await textAsset(draft.personality, 'personality.txt');
      const itemId = selected?.id ?? (await domain.allocate(1))[0];
      const profile: Profile = { revision: selected ? String(BigInt(selected.profile.revision) + 1n) : '0', name: draft.name.trim(), description, personality, portrait: draft.portrait };
      const operation = await domain.begin(selected ? 'begin-update-profile' : 'begin-ensure-profile', { itemId, profile, ...(selected ? { expectedRevision: selected.profile.revision } : {}) });
      const outcome = await domain.wait(operation);
      if (outcome.status === 'failed') throw new Error(outcome.reason);
      if (outcome.status === 'unknown') throw new Error('Save outcome unknown; reread this Character before trying again.');
      onSaved(await domain.request<Character>('get', { itemId }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const remove=async()=>{
    if(!selected||busy)return;
    setBusy(true);setError('');
    try{
      const operation=await domain.begin('begin-delete-profile',{itemId:selected.id,expectedRevision:selected.profile.revision});
      const outcome=await domain.wait(operation);
      if(outcome.status==='failed')throw Error(outcome.reason==='protected-character'?'The current Narrator and player cannot be deleted.':outcome.reason);
      if(outcome.status==='unknown')throw Error('Deletion outcome unknown. Reopen the Character list before retrying.');
      setConfirmDelete(false);onDeleted(selected.id);
    }catch(e){setConfirmDelete(false);setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  };
  return <section className="profile-editor manage-stack" aria-label={t('Character editor')}>
    {!selected && <div className="rtw-prompt-row"><h2>{t('New Character')}</h2>
      <PromptAction label={t('Generate character')} disabled={busy} onBusyChange={setBusy} onError={setError}
        run={async (prompt,signal)=>{
          const profile = await generateDraft(client,signal,prompt,
            'Invent a roleplay character. Give a proper name, a vivid appearance and background, and a distinct personality with a speaking style.',
            {name:512,description:8192,personality:8192});
          setDraft(previous=>({...previous,...profile}));
        }}/>
    </div>}
    {error && <Notice level="error" message={t(error)} />}
    {loading && !loadError && <Status>{t('Loading Character…')}</Status>}
    {loadError && <><Notice level="error" message={loadError} /><Button onClick={() => retryLoad(n => n + 1)}>{t('Retry')}</Button></>}
    {(!selected||player)&&<Button disabled={busy||loading} onClick={()=>void useProfile()}>{t('Use local profile')}</Button>}
    <label>{t('Name')}<input value={draft.name} maxLength={512} disabled={busy || loading} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
    <label>{t('Description')}<textarea value={draft.description} disabled={busy || loading} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
    <label>{t('Personality')}<textarea value={draft.personality} disabled={busy || loading} onChange={e => setDraft({ ...draft, personality: e.target.value })} /></label>
    <label>{t('Portrait (PNG)')}<FileInput accept="image/png" disabled={busy || loading} onChange={e => {
      const file = e.target.files?.[0]; e.target.value = '';
      if (!file) return; setBusy(true); setError('');
      void importAsset(client, domain, file, file.name).then(portrait => setDraft(d => ({ ...d, portrait }))).catch(e => setError(String(e))).finally(() => setBusy(false));
    }} /></label>
    {draft.portrait && <AssetImage client={client} reference={draft.portrait} alt={t('Character portrait')} className="portrait-preview" />}
    {draft.portrait && <Button disabled={busy || loading} onClick={() => setDraft({ ...draft, portrait: null })}>{t('Remove portrait')}</Button>}
    <div className="profile-actions"><Button className="primary" disabled={busy || loading || !draft.name.trim()} onClick={() => void save()}>{t('Save Character')}</Button><Button disabled={busy} onClick={onCancel}>{t('Cancel')}</Button>{selected&&<Button className="danger character-delete" disabled={busy} onClick={()=>setConfirmDelete(true)}>{t('Delete Character')}</Button>}</div>
    <Dialog open={confirmDelete} title={t('Delete Character')} onClose={()=>{if(!busy)setConfirmDelete(false);}}><p>{t('Remove {name} from the Character catalog? Their saved messages and other extensions’ records will remain.', {name:selected?.profile.name ?? ''})}</p><footer><Button disabled={busy} onClick={()=>setConfirmDelete(false)}>{t('Cancel')}</Button><Button className="danger" disabled={busy} onClick={()=>void remove()}>{t('Delete')}</Button></footer></Dialog>
  </section>;
}
