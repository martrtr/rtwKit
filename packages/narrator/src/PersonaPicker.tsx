import { useEffect, useRef, useState } from 'react';
import { type AssetRef, type Client } from '@rintawa/bridge';
import { DomainClient } from '@rintawa/domain';
import { AssetImage, Button, Dialog, Icon, Input, Status, readTextAsset } from '@rintawa/ui';
import { t } from './i18n.ts';

export type PlayerProfile = {
  revision: string;
  name: string;
  description: AssetRef | null;
  personality: AssetRef | null;
  portrait: AssetRef | null;
};
type Persona = { id: string; profile: PlayerProfile; worlds: string[] };
export type PersonaCopy = { profile: PlayerProfile; description: string; personality: string };

function PersonaAvatar({ client, profile, thumbnail = false }: {
  client: Client; profile: PlayerProfile; thumbnail?: boolean;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(!thumbnail);
  const portrait = profile.portrait;
  const initials = profile.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase();
  useEffect(() => {
    if (!portrait || visible || !element.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [portrait, visible]);
  return <span ref={element} className={`persona-avatar${thumbnail ? ' persona-thumbnail' : ''}`} aria-hidden="true">
    <AssetImage client={client} reference={visible ? portrait : null} alt="" viewable={false}
      fallback={initials || <Icon name="user" size={20}/>}/>
  </span>;
}

export function PersonaPicker({ client, domain, close, copy }: {
  client: Client;
  domain: DomainClient;
  close: () => void;
  copy: (persona: PersonaCopy) => void;
}) {
  const [personas, setPersonas] = useState<Persona[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Persona | null>(null);
  const [preview, setPreview] = useState<PersonaCopy | null>(null);
  const [previewError, setPreviewError] = useState(false);

  useEffect(() => {
    const stop = new AbortController();
    void domain.request<Persona[]>('list-player-personas', {}, stop.signal).then(result => {
      if (stop.signal.aborted) return;
      setPersonas(result);
      if (result.length === 1) setSelected(result[0]);
    }).catch(() => { if (!stop.signal.aborted) setCatalogError(true); });
    return () => stop.abort();
  }, [domain]);

  useEffect(() => {
    setPreview(null); setPreviewError(false);
    if (!selected) return;
    const stop = new AbortController();
    const profile = selected.profile;
    const read = (reference: AssetRef | null) => reference ? readTextAsset(client, reference, {
      mediaTypes: ['text/plain'], maximumBytes: 4 * 1024 * 1024, signal: stop.signal,
    }) : Promise.resolve('');
    void Promise.all([read(profile.description), read(profile.personality)]).then(([description, personality]) => {
      if (!stop.signal.aborted) setPreview({ profile, description, personality });
    }).catch(() => { if (!stop.signal.aborted) setPreviewError(true); });
    return () => stop.abort();
  }, [client, selected]);

  const needle = search.trim().toLocaleLowerCase();
  const matches = (personas ?? []).filter(persona =>
    [persona.profile.name, ...persona.worlds].some(value => value.toLocaleLowerCase().includes(needle)));

  return <Dialog open title={t('Copy a player persona')} onClose={close}>
    {catalogError ? <Status error>{t('The shared persona library is unavailable.')}</Status>
    : !personas ? <Status>{t('Loading personas…')}</Status>
    : !personas.length ? <Status>{t('No player personas from other Worlds yet.')}</Status>
    : <>
      <label className="persona-search">
        <Icon name="search" size={18}/>
        <Input type="search" aria-label={t('Search personas')} placeholder={t('Search personas')} autoFocus
          value={search} onChange={event => {
            setSearch(event.target.value); setSelected(null); setPreview(null);
          }}/>
      </label>
      <div className="persona-browser">
        <ul className="persona-list">
          {matches.map(persona => <li key={persona.id}>
            <button type="button" aria-pressed={selected?.id === persona.id} onClick={() => {
              if (selected?.id !== persona.id) { setPreview(null); setSelected(persona); }
            }}>
              <PersonaAvatar client={client} profile={persona.profile} thumbnail/>
              <span className="persona-row-label">
                <strong className="persona-name">{persona.profile.name}</strong>
                <small title={persona.worlds.join(', ')}>{persona.worlds.join(', ')}</small>
              </span>
            </button>
          </li>)}
          {!matches.length && <li><Status>{t('No matching personas.')}</Status></li>}
        </ul>
        {selected && <section className="persona-preview" aria-label={selected.profile.name}>
          <header className="persona-preview-heading">
            <PersonaAvatar client={client} profile={selected.profile}/>
            <h3>{selected.profile.name}</h3>
          </header>
          {previewError ? <Status error>{t('Could not load this persona.')}</Status>
            : !preview ? <Status>{t('Loading personas…')}</Status>
            : <>
              {preview.description && <div className="persona-detail"><small>{t('Description')}</small><p>{preview.description}</p></div>}
              {preview.personality && <div className="persona-detail"><small>{t('Personality')}</small><p>{preview.personality}</p></div>}
            </>}
        </section>}
      </div>
      {selected && <footer><Button className="primary" disabled={!preview} onClick={() => { if (preview) copy(preview); }}>
        {t('Copy persona')}
      </Button></footer>}
    </>}
  </Dialog>;
}
