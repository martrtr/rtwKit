import { useEffect, useRef, useState } from 'react';
import type { AssetRef, RootBridge, View } from '@rintawa/bridge';
import { AssetImage, Button, FileInput, Icon, Input, Status, uploadImage, userError } from '@rintawa/ui';
import { t } from './i18n';
import { Surface } from './Surface';
import './world-home.css';

type SettingsSection = 'settings' | 'extensions';
export type World = {
  worldId: string; title: string; description?: string | null; cover?: AssetRef | null;
  active: boolean; pendingActive: boolean | null; lastError: string | null;
};

function WorldIdentity({world}: {world: World}) {
  const state = world.pendingActive === null ? (world.active ? 'Active' : 'Not running')
    : (world.pendingActive ? 'Starting…' : 'Stopping…');
  return <div className="world-identity"><h1>{world.title}</h1>
    <span className="world-state" data-running={world.active}>{t(state)}</span></div>;
}

export function WorldHome({bridge, world, enter, canEnter}: {
  bridge: RootBridge; world: World; enter: () => void; canEnter: boolean;
}) {
  const [page, setPage] = useState(0);
  const passages = (world.description ?? '').trim().split(/\r?\n\s*\n/).filter(Boolean);
  const index = Math.min(page, Math.max(0, passages.length - 1));
  const pending = world.pendingActive !== null;
  return <section className="world-home world-overview" data-rtw-view="world-overview" aria-label={t('World home')}>
    <div className="world-dashboard">
      <div className={'world-brief' + (world.cover ? ' illustrated' : '')}>
        {world.cover && <AssetImage client={bridge.client} reference={world.cover} alt="" viewable={false} className="brief-cover"/>}
        <header className="dashboard-heading">
          <WorldIdentity world={world}/>
          {passages.length > 0 && <div className="brief-copy">
            <p aria-live="polite" key={index}>{passages[index]}</p>
            {passages.length > 1 && <div className="brief-pager">
              <button disabled={!index} aria-label={t('Previous passage')} onClick={() => setPage(index - 1)}><Icon name="arrow" size={16}/></button>
              <span>{index + 1} / {passages.length}</span>
              <button disabled={index === passages.length - 1} aria-label={t('Next passage')} onClick={() => setPage(index + 1)}><Icon name="arrow" size={16}/></button>
            </div>}
          </div>}
          <Button className="primary" disabled={!canEnter || pending} onClick={enter}>
            <Icon name={world.active ? 'arrow' : 'power'} size={18}/>{t(pending ? 'Working…' : world.active ? 'Open workspace' : 'Start World')}
          </Button>
        </header>
      </div>
    </div>
  </section>;
}

type EditProps = {bridge: RootBridge; world: World; saved: (world: World) => void};

function WorldDetails({bridge, world, saved}: EditProps) {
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

export function WorldSettings({bridge, world, saved, renderer, start, visible, extensionSettings, selectSettings}: EditProps & {
  visible: boolean; renderer: View | null; start: () => void;
  extensionSettings: boolean; selectSettings: (section: SettingsSection) => void;
}) {
  const [visited, setVisited] = useState(false);
  useEffect(() => { if (visible) setVisited(true); }, [visible]);
  if (!visited && !visible) return null;
  const live = world.active && world.pendingActive !== false;
  return <section hidden={!visible} className="world-home world-settings" data-rtw-view="world-settings" aria-label={t('World settings')}>
    <header className="world-settings-heading"><Icon name="settings"/><h1>{t('World settings')}</h1><span>{world.title}</span></header>
    <nav className="world-settings-nav" aria-label={t('World settings')}>
      <button aria-current={!extensionSettings ? 'page' : undefined} onClick={() => selectSettings('settings')}>{t('World details')}</button>
      <button aria-current={extensionSettings ? 'page' : undefined} onClick={() => selectSettings('extensions')}>{t('Extension settings')}</button>
    </nav>
    <div className="world-settings-body" hidden={extensionSettings}><WorldDetails bridge={bridge} world={world} saved={saved}/></div>
    {extensionSettings && visible && (live ? <Surface bridge={bridge} view={renderer} label={t('World settings')}/> :
      <div className="runtime-settings-start"><Icon name="power"/><p>{t('Start this world to edit its extension settings.')}</p>
        <Button className="primary" disabled={world.pendingActive !== null} onClick={start}>{t(world.pendingActive !== null ? 'Working…' : 'Start World')}</Button></div>)}
  </section>;
}
