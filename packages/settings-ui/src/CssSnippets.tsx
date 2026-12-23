import { useEffect, useRef, useState } from 'react';
import { MAX_CSS_SNIPPET_BYTES, MAX_CSS_SNIPPET_NAME,
  type Client, type CssSnippetReply, type CssSnippetRequest } from '@rintawa/bridge';
import { Button, Icon, Status } from '@rintawa/ui';
import { t } from './i18n.ts';

type Draft = { id: string | null; name: string; css: string; savedName: string; savedCss: string };
const blank: Draft = { id: null, name: '', css: '', savedName: '', savedCss: '' };
const changed = (draft: Draft) => draft.name.trim() !== draft.savedName || draft.css !== draft.savedCss;
const recoveryKey = (event: KeyboardEvent) => (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.code === 'F9';

export function CssSnippets({ client }: { client: Client }) {
  const [library, setLibrary] = useState<CssSnippetReply | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusName = useRef(false);
  const busy = useRef(false);
  const drafts = useRef(new Map<string | null, Draft>());

  async function run(request: CssSnippetRequest, onReply?: (reply: CssSnippetReply) => void) {
    if (busy.current) return;
    busy.current = true;
    setPending(true); setError('');
    try {
      const reply = await client.request('ui.css-snippets', request) as CssSnippetReply;
      setLibrary(reply);
      onReply?.(reply);
    } catch { setError('Could not update CSS snippets.'); }
    finally { busy.current = false; setPending(false); }
  }

  useEffect(() => {
    void run({ action: 'list' });
    const onRecovery = (event: KeyboardEvent) => {
      if (!recoveryKey(event)) return;
      event.preventDefault();
      if (!event.repeat) void run({ action: 'disable' });
    };
    window.addEventListener('keydown', onRecovery);
    return () => window.removeEventListener('keydown', onRecovery);
  }, [client]);

  useEffect(() => {
    if (draft && !pending && focusName.current) {
      focusName.current = false;
      nameInput.current?.focus();
    }
  }, [draft, pending]);

  function selectDraft(value: Draft | null) {
    setDraft(value); setError(''); setDeleting(false);
  }

  function edit(value: Draft) {
    setDraft(value);
    drafts.current.set(value.id, value);
  }

  function startDraft() {
    focusName.current = true;
    selectDraft(drafts.current.get(null) ?? blank);
  }

  function choose(id: string) {
    const cached = drafts.current.get(id);
    if (cached) { selectDraft(cached); return; }
    void run({ action: 'read', id }, ({ snippet }) => {
      if (snippet) selectDraft({ ...snippet, savedName: snippet.name, savedCss: snippet.css });
    });
  }

  async function importCss(file: File) {
    if (busy.current) return;
    if (file.size > MAX_CSS_SNIPPET_BYTES) { setError('A CSS snippet can be up to 1 MiB.'); return; }
    busy.current = true;
    setPending(true); setError('');
    let css: string;
    try { css = await file.text(); }
    catch { setError('Could not read the CSS file.'); return; }
    finally { busy.current = false; setPending(false); }
    const name = file.name.replace(/\.css$/i, '').slice(0, MAX_CSS_SNIPPET_NAME).trim() || t('New snippet');
    await run({ action: 'save', id: null, name, css }, ({ snippet }) => {
      if (snippet) selectDraft({ ...snippet, savedName: snippet.name, savedCss: snippet.css });
    });
  }

  function save() {
    if (!draft?.name.trim() || !changed(draft) || deleting) return;
    if (new TextEncoder().encode(draft.css).length > MAX_CSS_SNIPPET_BYTES) {
      setError('A CSS snippet can be up to 1 MiB.');
      return;
    }
    void run({ action: 'save', id: draft.id, name: draft.name, css: draft.css }, ({ snippet }) => {
      if (!snippet) return;
      drafts.current.delete(draft.id);
      selectDraft({ ...snippet, savedName: snippet.name, savedCss: snippet.css });
    });
  }

  const rows = library?.snippets ?? [];
  const selectedIndex = rows.findIndex(row => row.id === draft?.id);
  const currentId = rows[selectedIndex]?.id;
  function move(offset: -1 | 1) {
    if (currentId) void run({ action: 'move', id: currentId, offset });
  }

  return <section className="css-snippets" aria-labelledby="css-snippets-title" aria-busy={pending}>
    <header className="css-snippets-heading">
      <h3 id="css-snippets-title">{t('CSS snippets')}</h3>
      <div className="css-snippets-actions">
        {library?.paused && <Button disabled={pending} onClick={() => void run({ action: 'resume' })}>{t('Resume CSS')}</Button>}
        <button className="icon-button" disabled={!library||pending} title={t('Import CSS')} aria-label={t('Import CSS')}
          onClick={()=>fileInput.current?.click()}><Icon name="upload"/></button>
        <button className="icon-button primary" disabled={!library||pending} title={t('New snippet')} aria-label={t('New snippet')}
          onClick={startDraft}><Icon name="plus"/></button>
      </div>
      <input ref={fileInput} type="file" accept=".css,text/css" hidden onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void importCss(file);
      }}/>
    </header>
    {error && <div className="css-snippet-error">
      <Status error>{t(error)}</Status>
      {!library && <Button onClick={() => void run({ action: 'list' })} disabled={pending}>{t('Retry reads')}</Button>}
    </div>}
    {(rows.length > 0 || draft) && <div className="css-snippets-body" data-editing={!!draft}>
      {rows.length > 0 && <ul aria-label={t('CSS snippets')} className="orbit-group css-snippet-list">
        {rows.map(row => <li className="orbit-row" key={row.id} data-selected={draft?.id === row.id}>
          <button type="button" className="css-snippet-name" aria-pressed={draft?.id === row.id} title={row.name}
            disabled={pending} onClick={() => choose(row.id)}>{row.name}</button>
          <input type="checkbox" className="manage-switch css-snippet-switch" role="switch" aria-label={t('Enable {name}', { name: row.name })}
            checked={row.enabled} disabled={pending} onChange={event => void run({ action: 'toggle', id: row.id, enabled: event.target.checked })}/>
        </li>)}
      </ul>}
      {draft && <div className="css-snippet-editor manage-card"
        onKeyDown={event => {
          if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
          event.preventDefault();
          if (!pending) save();
        }}>
        <div className="css-snippet-filename">
          <input className="rtw-input" ref={nameInput} aria-label={t('Snippet name')} placeholder={t('Snippet name')} value={draft.name}
            maxLength={MAX_CSS_SNIPPET_NAME} disabled={pending} onChange={event => edit({ ...draft, name: event.target.value })}/>
          <span aria-hidden="true">.css</span>
          <Button className="primary" disabled={pending || deleting || !draft.name.trim() || !changed(draft)} onClick={save}>{t('Save')}</Button>
        </div>
        <textarea aria-label={t('CSS source')} dir="ltr" spellCheck={false} autoCapitalize="off" autoComplete="off"
          value={draft.css} maxLength={MAX_CSS_SNIPPET_BYTES} disabled={pending}
          onChange={event => edit({ ...draft, css: event.target.value })}/>
        <footer className="css-snippet-footer">
          {deleting && currentId ? <>
            <span>{t('Delete this snippet?')}</span>
            <div className="css-snippets-actions">
              <Button disabled={pending} onClick={() => setDeleting(false)}>{t('Cancel')}</Button>
              <Button className="css-snippet-danger" disabled={pending} onClick={() => void run({ action: 'delete', id: currentId }, () => {
                drafts.current.delete(currentId); selectDraft(null);
              })}>{t('Delete')}</Button>
            </div>
          </> : currentId ? <div className="css-snippets-actions">
            <button type="button" className="icon-button css-snippet-up" aria-label={t('Move earlier')} title={t('Move earlier')}
              disabled={pending || selectedIndex === 0} onClick={() => move(-1)}><Icon name="chevron" size={16}/></button>
            <button type="button" className="icon-button" aria-label={t('Move later')} title={t('Move later')}
              disabled={pending || selectedIndex === rows.length - 1} onClick={() => move(1)}><Icon name="chevron" size={16}/></button>
            <button type="button" className="icon-button" aria-label={t('Export CSS')} title={t('Export CSS')}
              disabled={pending || changed(draft)} onClick={() => void run({ action: 'export', id: currentId })}><Icon name="download" size={16}/></button>
            <button type="button" className="icon-button css-snippet-danger" aria-label={t('Delete snippet')} title={t('Delete snippet')}
              disabled={pending} onClick={() => setDeleting(true)}><Icon name="trash" size={16}/></button>
          </div> : <Button disabled={pending} onClick={() => { drafts.current.delete(draft.id); selectDraft(null); }}>{t('Cancel')}</Button>}
        </footer>
      </div>}
    </div>}
  </section>;
}
