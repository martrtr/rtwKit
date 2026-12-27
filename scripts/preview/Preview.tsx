import { useEffect, useState } from 'react';
import { applyTheme, type Theme } from '@rintawa/bridge';
import { Button, Dialog, Input, Status } from '@rintawa/ui';
import { PanelLabel } from '../../packages/world-ui/src/PanelLabel';
const panels=['Explorer','Library','Map'];
// Real production React components, with synthetic props. No Host, credentials,
// persistent World or real bridge connection are involved.
export function Preview() {
  const [mode, setMode] = useState<Theme['mode']>('dark');
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('Edit this draft, then edit a React component.');
  const [selected, setSelected] = useState(panels[0]);
  useEffect(() => { applyTheme({mode}); }, [mode]);
  return <main className="dev-preview">
    <header><div><h1>Rintawa UI development</h1><p>Live React/Vite component previews · synthetic data only</p></div>
      <Button onClick={() => setMode(value => value === 'dark' ? 'light' : 'dark')}>Toggle theme</Button></header>
    <section><h2>Shared controls</h2>
      <Input aria-label="Preview draft" value={draft} onChange={event => setDraft(event.target.value)}/>
      <Button className="primary" onClick={() => setOpen(true)}>Open dialog</Button>
      <Status>React Fast Refresh preserves component state where supported.</Status></section>
    <section><h2>World navigation</h2>
      <nav className="world-sections">{panels.map(title=><button key={title} onClick={()=>setSelected(title)} aria-current={title===selected?'page':undefined}>
        <PanelLabel title={title} showTitle/>
      </button>)}</nav>
    </section>
    <section><h2>Chat composer actions</h2>
      <p>Exercise the real composer action component with its existing deterministic test provider.</p>
      <a href="/web/ui/tests/fixtures/composer-panels.html">Open composer fixture</a></section>
    <Dialog open={open} title="Preview dialog" onClose={() => setOpen(false)}>
      <p>{draft}</p><footer><Button onClick={() => setOpen(false)}>Close</Button></footer>
    </Dialog>
  </main>;
}
