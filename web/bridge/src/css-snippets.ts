export const MAX_CSS_SNIPPET_BYTES = 1024 * 1024;
export const MAX_CSS_SNIPPET_NAME = 80;

export type CssSnippetSummary = { id: string; name: string; enabled: boolean };
export type CssSnippet = CssSnippetSummary & { css: string };
export type CssSnippetLibrary = { snippets: CssSnippetSummary[]; paused: boolean };
export type CssSnippetRequest =
  | { action: 'list' | 'resume' | 'disable' }
  | { action: 'read' | 'delete' | 'export'; id: string }
  | { action: 'save'; id: string | null; name: string; css: string }
  | { action: 'toggle'; id: string; enabled: boolean }
  | { action: 'move'; id: string; offset: -1 | 1 };
export type CssSnippetReply = CssSnippetLibrary & { snippet?: CssSnippet };
