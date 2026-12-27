import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AssetRef, RootBridge } from '@rintawa/bridge';
import { IMAGE_TYPES, AssetImage, Button, Icon, Input, Status, uploadImage, userError } from '@rintawa/ui';
import { t } from './i18n';

import './world-settings.css';


export type World = {
  worldId: string; title: string; description?: string | null; cover?: AssetRef | null;
  active: boolean; pendingActive: boolean | null; lastError: string | null;
};

type EditProps = {bridge: RootBridge; world: World; saved: (world: World) => void; onDelete: () => void; children: ReactNode};

export function WorldDetails({bridge, world, saved, onDelete, children}: EditProps) {
  const [titleEdit, setTitle] = useState<string | null>(null);
  const [descriptionEdit, setDescription] = useState<string | null>(null);
  const title = titleEdit ?? world.title;
  const description = descriptionEdit ?? world.description ?? '';
  const [file, setFile] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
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
    if (saving.current || !dirty || !title.trim()) return;
    saving.current = true;
    setBusy(true); setError(''); setConfirmed(false);
    try {
      const cover = file ? await uploadImage(bridge.client, file) : removeCover ? null : world.cover ?? null;
      const updated = await bridge.client.request('world-sessions.set-metadata', {
        worldId: world.worldId, title: title.trim(), description: description.trim() || null, cover
      }) as World;
      saved(updated); setTitle(null); setDescription(null);
      setFile(null); setRemoveCover(false); setConfirmed(true);
    } catch (failure) { setError(userError(failure)); }
    finally { saving.current = false; setBusy(false); }
  }
  const hasCover = !!file || (!!world.cover && !removeCover);
  return <form className="world-page-form" onSubmit={event => {event.preventDefault(); void save();}}>
    <fieldset disabled={busy} aria-label={t('World details')}>
      <div className="world-banner" data-filled={hasCover}>
        {file ? preview && <img src={preview} alt=""/> : hasCover &&
          <AssetImage client={bridge.client} reference={world.cover} alt="" className="settings-cover-preview" viewable={false}/>}
        <input hidden ref={picker} type="file" accept={IMAGE_TYPES.join(",")} onChange={event => {
          const next = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (next) { setFile(next); setRemoveCover(false); }
        }}/>
        <Button onClick={()=>picker.current?.click()} title={t('Choose cover')}>
          <Icon name={hasCover?'edit':'image'}/>{t('Choose cover')}
        </Button>
        {hasCover && <Button aria-label={t('Remove cover')} title={t('Remove cover')}
          onClick={()=>{setFile(null);setRemoveCover(!!world.cover)}}><Icon name="trash"/></Button>}
        {(removeCover || (file && world.cover)) && <Button aria-label={t('Restore cover')} title={t('Restore cover')}
          onClick={()=>{setFile(null);setRemoveCover(false)}}><Icon name="refresh"/></Button>}
      </div>
      <div className="world-links">{children}</div>
      <label>{t('Name')}<Input required maxLength={256} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>{t('Description')}<textarea rows={3} maxLength={4096} value={description} onChange={event => setDescription(event.target.value)} /></label>
    </fieldset>
    {error && <Status error>{error}</Status>}
    <footer>
      <Button className="world-delete" disabled={busy} onClick={onDelete}><Icon name="trash"/>{t('Delete World')}</Button>
      <Button type="submit" className="primary" disabled={busy || !title.trim() || !dirty}>
        <span aria-live="polite">{t(confirmed && !dirty ? 'Changes saved' : 'Save changes')}</span>
      </Button>
    </footer>
  </form>;
}
