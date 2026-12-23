import {
  BridgeError, MAX_CSS_SNIPPET_BYTES, MAX_CSS_SNIPPET_NAME,
  type CssSnippet, type CssSnippetReply,
} from '@rintawa/bridge';

const storageKey = 'rintawa.ui.custom-themes';
const encoder = new TextEncoder();
const changes = new EventTarget();
let library: CssSnippet[] | undefined;
let paused = false;

function readSource(name: unknown, css: unknown) {
  if (typeof name !== 'string' || !name.trim() || name.length > MAX_CSS_SNIPPET_NAME ||
      typeof css !== 'string' || css.length > MAX_CSS_SNIPPET_BYTES || encoder.encode(css).length > MAX_CSS_SNIPPET_BYTES) return null;
  return { name: name.trim(), css };
}

export function parseCssSnippets(value: unknown): CssSnippet[] {
  if (!value || typeof value !== 'object') return [];
  const stored = value as Record<string, unknown>;
  const rows = Array.isArray(stored.snippets) ? stored.snippets : stored.themes;
  if (!Array.isArray(rows)) return [];
  const snippets = new Map<string, CssSnippet>();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id) continue;
    const source = readSource(row.name, row.css);
    if (!source) continue;
    const enabled = typeof row.enabled === 'boolean' ? row.enabled : row.id === stored.activeId;
    snippets.set(row.id, { id: row.id, ...source, enabled });
  }
  return [...snippets.values()];
}

function readLibrary(): CssSnippet[] {
  try { return parseCssSnippets(JSON.parse(localStorage.getItem(storageKey) ?? 'null')); }
  catch { return []; }
}

function snippets(): CssSnippet[] { return library ??= readLibrary(); }

function writeLibrary(next: CssSnippet[]): void {
  localStorage.setItem(storageKey, JSON.stringify({ snippets: next }));
  library = next;
  changes.dispatchEvent(new Event('change'));
}

export function subscribeCssSnippets(listener: () => void): () => void {
  changes.addEventListener('change', listener);
  return () => changes.removeEventListener('change', listener);
}

export function activeCssSnippets(): string[] {
  return paused ? [] : snippets().filter(snippet => snippet.enabled && snippet.css).map(snippet => snippet.css);
}

export function disableCssSnippets(): void {
  const current = snippets();
  if (!current.some(snippet => snippet.enabled)) return;
  const disabled = current.map(snippet => ({ ...snippet, enabled: false }));
  try { writeLibrary(disabled); }
  catch {
    library = disabled;
    changes.dispatchEvent(new Event('change'));
  }
}

function snapshot(snippet?: CssSnippet): CssSnippetReply {
  return { snippets: snippets().map(({ id, name, enabled }) => ({ id, name, enabled })), paused, ...(snippet && { snippet }) };
}

function exportSnippet(snippet: CssSnippet) {
  const href = URL.createObjectURL(new Blob([snippet.css], { type: 'text/css;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = href;
  link.download = `${snippet.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '-').replace(/\.css$/i, '') || 'snippet'}.css`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function cssSnippetIntent(args: Record<string, unknown>): CssSnippetReply {
  const hasFields = (fields: string) => Object.keys(args).sort().join(',') === fields;
  const invalid = () => new BridgeError('invalid-request', 'not-started');
  if (args.action === 'list' || args.action === 'resume' || args.action === 'disable') {
    if (!hasFields('action')) throw invalid();
    if (args.action === 'disable') disableCssSnippets();
    if (args.action === 'resume' && paused) {
      paused = false;
      changes.dispatchEvent(new Event('change'));
    }
    return snapshot();
  }

  const next = [...snippets()];
  const index = next.findIndex(snippet => snippet.id === args.id);
  const existing = next[index];
  if (args.action === 'save') {
    const source = readSource(args.name, args.css);
    if (!hasFields('action,css,id,name') || (args.id !== null && !existing) || !source) throw invalid();
    const snippet = {
      id: existing?.id ?? crypto.randomUUID(), ...source, enabled: existing?.enabled ?? false,
    };
    next.splice(existing ? index : next.length, existing ? 1 : 0, snippet);
    persist(next);
    return snapshot(snippet);
  }
  if (!existing) throw invalid();

  switch (args.action) {
    case 'read':
      if (!hasFields('action,id')) throw invalid();
      return snapshot(existing);
    case 'export':
      if (!hasFields('action,id')) throw invalid();
      exportSnippet(existing);
      return snapshot();
    case 'toggle':
      if (!hasFields('action,enabled,id') || typeof args.enabled !== 'boolean') throw invalid();
      next[index] = { ...existing, enabled: args.enabled };
      break;
    case 'move': {
      if (!hasFields('action,id,offset') || (args.offset !== -1 && args.offset !== 1)) throw invalid();
      const neighbor = index + args.offset;
      if (!next[neighbor]) return snapshot();
      [next[index], next[neighbor]] = [next[neighbor], next[index]];
      break;
    }
    case 'delete':
      if (!hasFields('action,id')) throw invalid();
      next.splice(index, 1);
      break;
    default:
      throw invalid();
  }
  persist(next);
  return snapshot();
}

function persist(next: CssSnippet[]) {
  try { writeLibrary(next); }
  catch { throw new BridgeError('unavailable', 'not-started'); }
}

export function applyCssSnippets(sheets: string[]): void {
  const nodes = [...document.head.querySelectorAll('style[data-rtw-css-snippet]')];
  for (const [index, css] of sheets.entries()) {
    const node = nodes[index] ?? document.createElement('style');
    if (node.textContent !== css) node.textContent = css;
    if (!nodes[index]) {
      node.setAttribute('data-rtw-css-snippet', '');
      document.head.append(node);
    }
  }
  for (const node of nodes.slice(sheets.length)) node.remove();
}

export function cssRecoveryKey(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.code === 'F9';
}

export function installCssSnippets(): void {
  const apply = () => applyCssSnippets(activeCssSnippets());
  const enterSafeMode = () => {
    if (location.hash !== '#safe-theme') return;
    // The browser bridge also uses the launch fragment.
    history.replaceState(history.state, '', location.pathname);
    paused = true;
    changes.dispatchEvent(new Event('change'));
  };
  subscribeCssSnippets(apply);
  enterSafeMode();
  apply();
  window.addEventListener('hashchange', enterSafeMode);
  window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage || (event.key !== storageKey && event.key !== null)) return;
    library = readLibrary();
    changes.dispatchEvent(new Event('change'));
  });
  window.addEventListener('keydown', event => {
    if (!cssRecoveryKey(event)) return;
    event.preventDefault();
    if (!event.repeat) disableCssSnippets();
  }, true);
}
