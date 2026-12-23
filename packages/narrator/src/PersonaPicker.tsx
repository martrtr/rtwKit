import { useEffect, useRef, useState } from 'react';
import type { AssetRef, Client } from '@rintawa/bridge';
import { DomainClient, observeResource } from '@rintawa/domain';
import { AssetImage, Button, Dialog, Icon, Input, Status, readTextAsset } from '@rintawa/ui';
import { t } from './i18n.ts';
import { loadPersonas, type Persona, type PersonaPage, type PlayerProfile } from './persona-catalog';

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
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'partial' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Persona | null>(null);
  const [preview, setPreview] = useState<PersonaCopy | null>(null);
  const [previewError, setPreviewError] = useState(false);

  useEffect(() => {
    const catalog = observeResource({
      client,
      read: signal => loadPersonas(
        after => domain.request<PersonaPage>('list-player-personas', {after}, signal),
        rows => { if (!signal.aborted) { setStatus('loading'); setPersonas(rows); } },
      ),
      apply: ({personas, partial}) => {
        setStatus(partial ? 'partial' : 'ready');
        setPersonas(personas);
        if (personas.length === 1) setSelected(personas[0]);
        if (personas.length || partial) catalog.close();
      },
      failed: () => {
        setStatus('error');
        setPersonas([]); setSelected(null); setPreview(null);
      },
    });
    return catalog.close;
  }, [client, domain, attempt]);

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
  const matches = personas.filter(persona =>
    [persona.profile.name, ...persona.worlds].some(value => value.toLocaleLowerCase().includes(needle)));

  return <Dialog open title={t('Copy a player persona')} onClose={close}>
    {status === 'partial' && <div className="persona-retry" role="status">
      {t('Some Worlds could not be read.')}
      <Button onClick={() => {
        setStatus('loading'); setPersonas([]); setSelected(null); setPreview(null);
        setAttempt(value => value + 1);
      }}>{t('Retry')}</Button>
    </div>}
    {status === 'error' && <Status error>{t('The shared persona library is unavailable.')}</Status>}
    {status === 'ready' && !personas.length && <Status>{t('Start another World once to share its player persona.')}</Status>}
    {status === 'loading' && !personas.length && <Status>{t('Loading personas…')}</Status>}
    {personas.length > 0 && <>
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
          {status === 'loading' && <li><Status>{t('Loading personas…')}</Status></li>}
          {status !== 'loading' && !matches.length && <li><Status>{t('No matching personas.')}</Status></li>}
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
