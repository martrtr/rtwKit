import { useEffect, useRef, useState } from 'react';
import type { AssetRef, RootBridge } from '@rintawa/bridge';
import { AssetImage, Button, FileInput, Icon, Input, Status, uploadImage, userError } from '@rintawa/ui';
import { t } from './i18n';

import './world-settings.css';


export type World = {
  worldId: string; title: string; description?: string | null; cover?: AssetRef | null;
  active: boolean; pendingActive: boolean | null; lastError: string | null;
};

type EditProps = {bridge: RootBridge; world: World; saved: (world: World) => void};

export function WorldDetails({bridge, world, saved}: EditProps) {
  const [titleEdit, setTitle] = useState<string | null>(null);
  const [descriptionEdit, setDescription] = useState<string | null>(null);
  const title = titleEdit ?? world.title;
  const description = descriptionEdit ?? world.description ?? '';
  const [file, setFile] = useState<File | null>(null);
  const [fileRevision, resetFile] = useState(0);
  const [preview, setPreview] = useState('');
  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const [removeCover, setRemoveCover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const saving = useRef(false);
  const dirty = file || removeCover || title.trim() !== world.title || description.trim() !== (world.description ?? '');
  async function save() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true); setError(''); setConfirmed(false);
    try {
      const cover = file ? await uploadImage(bridge.client, file) : removeCover ? null : world.cover ?? null;
      const updated = await bridge.client.request('world-sessions.set-metadata', {
        worldId: world.worldId, title: title.trim(), description: description.trim() || null, cover
      }) as World;
      saved(updated); setTitle(null); setDescription(null);
      setFile(null); resetFile(value => value + 1); setRemoveCover(false); setConfirmed(true);
    } catch (failure) { setError(userError(failure)); }
    finally { saving.current = false; setBusy(false); }
  }
  return <form className="world-page-form" onSubmit={event => {event.preventDefault(); void save();}}>
    <fieldset disabled={busy}><legend>{t('World details')}</legend>
      <label>{t('Name')}<Input required maxLength={256} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>{t('Description')}<textarea rows={5} maxLength={4096} value={description} onChange={event => setDescription(event.target.value)} /></label>
      <label>{t('Cover (PNG)')}
        {preview ? <img className="settings-cover-preview" src={preview} alt=""/> : !removeCover && <AssetImage client={bridge.client} reference={world.cover} alt="" className="settings-cover-preview" viewable={false}/>}
        <FileInput key={fileRevision} accept="image/png" onChange={event => {setFile(event.target.files?.[0] ?? null); setRemoveCover(false);}} /></label>
      {world.cover && !file && <label className="remove-cover"><input type="checkbox" checked={removeCover} onChange={event => setRemoveCover(event.target.checked)} />{t('Remove cover')}</label>}
    </fieldset>
    {error && <Status error>{error}</Status>}
    <footer><Button type="submit" className="primary" disabled={busy || !title.trim() || !dirty}>{t('Save changes')}</Button>
      {confirmed && !dirty && <span role="status">{t('Changes saved')}</span>}</footer>
  </form>;
}
