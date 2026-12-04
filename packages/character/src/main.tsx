import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type Client } from '@rintawa/bridge';
import { DomainClient, observeResource, type Observation } from '@rintawa/domain';
import { AssetImage, Button, Icon, Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { ProfileEditor, type Character } from './ProfileEditor';

type Page = { items: Character[]; next: string | null };
function App() {
  const [client, setClient] = useState<Client | null>(null);
  const [items, setItems] = useState<Character[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [editing, setEditing] = useState<Character | null | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const observer = useRef<Observation | null>(null);
  const pages = useRef(1);
  useEffect(() => {
    let mounted = true; let connected: Client | null = null;
    void connectPanel().then(async bridge => {
      if (!mounted) { bridge.dispose(); return; }
      connected = bridge; setClient(bridge);
      const domain = new DomainClient(bridge, 'rintawa/character/v2');
      observer.current = observeResource<Page>({
        client: bridge, points: ['rintawa/character/changed/v2'],
        read: async signal => {
          const rows: Character[] = []; let next: string | null = null;
          for (let page = 0; page < pages.current; page++) {
            const result: Page = await domain.request<Page>('list', next ? { after: next } : {}, signal);
            rows.push(...result.items); next = result.next; if (!next) break;
          }
          return { items: rows, next };
        },
        apply: value => { setItems(value.items); setCursor(value.next); setError(''); },
        failed: e => setError(e instanceof Error ? e.message : String(e)),
      });
      await observer.current.refresh();
    }).catch(e => { if (mounted) setError(e instanceof Error ? e.message : String(e)); });
    return () => { mounted = false; observer.current?.close(); connected?.dispose(); };
  }, []);
  const refresh = async () => {
    setBusy(true);
    try { await observer.current?.refresh(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <main className="characters">
    <header className="character-header"><div className="character-heading"><h1>Characters</h1><span className="character-count">{items.length}{cursor ? '+' : ''}</span></div><div className="character-actions"><Button disabled={busy || !client} onClick={() => setEditing(null)}>Add Character</Button></div></header>
    <div className="character-body">
      {error && <Status error>{error}</Status>}
      {!client && !error && <Status>Connecting…</Status>}
      {client && editing !== undefined && <ProfileEditor client={client} selected={editing} onCancel={() => setEditing(undefined)} onSaved={character => { setEditing(undefined); setSelectedId(character.id); void refresh(); }} />}
      {client && editing === undefined && <>
        {items.length === 0 && <div className="character-empty"><h2>No characters yet</h2><p>Create a Character to use in a scene.</p><Button onClick={() => setEditing(null)}>Create Character</Button></div>}
        {items.length > 0 && <div className="character-grid" aria-label="Characters">{items.map(item => {
          const expanded = selectedId === item.id;
          return <article key={item.id} className={`character-card${expanded ? ' selected' : ''}`}>
            <button type="button" className="character-card-toggle" aria-expanded={expanded} aria-controls={`character-actions-${item.id}`} onClick={() => setSelectedId(expanded ? null : item.id)}>
              <span className="character-avatar"><AssetImage client={client} reference={item.profile.portrait} alt="" className="character-portrait" fallback={item.profile.name.slice(0, 1).toUpperCase()} /></span>
              <span className="character-card-text"><strong>{item.profile.name}</strong></span>
              <span className="character-chevron"><Icon name="chevron" size={18} /></span>
            </button>
            <div id={`character-actions-${item.id}`} className="character-card-actions" hidden={!expanded}><Button onClick={() => setEditing(item)}><Icon name="edit" size={16} /> Edit</Button></div>
          </article>;
        })}</div>}
        {cursor && <Button disabled={busy} onClick={() => { pages.current++; void refresh(); }}>More characters</Button>}
      </>}
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
