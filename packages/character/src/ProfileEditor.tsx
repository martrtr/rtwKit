import { t } from '@rintawa/ui/i18n';
import { useEffect, useState } from 'react';
import { decodeBytes, type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient } from '@rintawa/domain';
import { FileInput, AssetImage, Button, Dialog, Status } from '@rintawa/ui';

export type Profile = { revision: string; name: string; description: AssetRef | null; personality: AssetRef | null; portrait: AssetRef | null };
export type Character = { id: string; profile: Profile };
type Draft = { name: string; description: string; personality: string; portrait: AssetRef | null };
const blank = (): Draft => ({ name: '', description: '', personality: '', portrait: null });
async function readText(client: Client, ref: AssetRef | null): Promise<string> {
  if (!ref) return '';
  if (ref.mediaType !== 'text/plain') throw new Error('Invalid Character text');
  const handle = await client.request('asset-store.open-asset', { reference: ref }) as string;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const bytes = decodeBytes(await client.request('asset-store.read-asset', { handle, maximumBytes: 32768 }));
      if (!bytes.length) break;
      parts.push(bytes);
    }
  } finally { await client.request('asset-store.close-asset', { handle }); }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0; for (const part of parts) { all.set(part, offset); offset += part.length; }
  return new TextDecoder('utf-8', { fatal: true }).decode(all);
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
export function ProfileEditor({ client, selected, onSaved, onCancel, onDeleted, onBusyChange }: { client: Client; selected: Character | null; onSaved: (item: Character) => void; onCancel: () => void; onDeleted:(id:string)=>void; onBusyChange:(busy:boolean)=>void }) {
  const [draft, setDraft] = useState<Draft>(blank);
  const [loading, setLoading] = useState(!!selected);
  const [busy, setBusy] = useState(false);
  const [confirmDelete,setConfirmDelete]=useState(false);
  useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError(''); setDraft(blank());
    setLoading(!!selected);
    if (selected) {
      Promise.all([readText(client, selected.profile.description), readText(client, selected.profile.personality)])
        .then(([description, personality]) => { if (active) { setDraft({ name: selected.profile.name, description, personality, portrait: selected.profile.portrait }); setLoading(false); } })
        .catch(e => { if (active) setError(String(e)); });
    }
    return () => { active = false; };
  }, [client, selected?.id, selected?.profile.revision]);
  const domain = new DomainClient(client, 'rintawa/character/v2');
  const save = async () => {
    setBusy(true); setError('');
    try {
      if (!draft.name.trim()) throw new Error('Enter a name.');
      const textAsset = async (text: string, label: string) => text ? importAsset(client, domain, new Blob([text], { type: 'text/plain' }), label) : null;
      const description = selected && draft.description === await readText(client, selected.profile.description) ? selected.profile.description : await textAsset(draft.description, 'description.txt');
      const personality = selected && draft.personality === await readText(client, selected.profile.personality) ? selected.profile.personality : await textAsset(draft.personality, 'personality.txt');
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
  return <section className="profile-editor" aria-label={t('Character editor')}>
    {!selected&&<h2>{t('New Character')}</h2>}
    {error && <Status error>{t(error)}</Status>}
    {loading && !error && <Status>{t('Loading Character…')}</Status>}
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
