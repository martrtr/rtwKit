/** Panel-owned drafts and inert proposals. This module never sends messages. */
import type { ViewState } from '@rintawa/bridge';
export const MAX_DRAFT_BYTES = 16 * 1024;
export type DraftContext = { conversationId: string; conversationRevision: string; draftId: string; draftRevision: string; text: string };
export type Selection = { start: number; end: number };
export type DraftProposal = { kind: 'insert' | 'replace'; text: string } | { kind: 'open-view'; state: ViewState };
const encoded = (text: string) => new TextEncoder().encode(text).length;
const validText = (text: string) => encoded(text) <= MAX_DRAFT_BYTES && encoded(JSON.stringify({role:'user',text})) <= 48 * 1024;
function boundary(text: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return false;
  return !(offset > 0 && offset < text.length && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]));
}
export function selection(text: string, value: Selection): boolean {
  return boundary(text, value.start) && boundary(text, value.end) && value.start <= value.end;
}
export class Draft {
  conversationId: string | null = null;
  id = crypto.randomUUID();
  revision = 0n;
  text = '';
  select(conversationId: string | null, text: string): void {
    if (this.conversationId !== conversationId) { this.id = crypto.randomUUID(); this.revision = 0n; this.conversationId = conversationId; }
    this.update(text);
  }
  update(text: string): void {
    if (text === this.text) return;
    if (this.revision === 18446744073709551615n) throw Error('draft-revision-exhausted');
    this.text = text; this.revision++;
  }
  capture(conversationRevision: string): DraftContext {
    if (!this.conversationId || !validText(this.text)) throw Error('invalid-draft');
    return { conversationId: this.conversationId, conversationRevision, draftId: this.id, draftRevision: this.revision.toString(), text: this.text };
  }
  apply(context: DraftContext, proposal: DraftProposal, range: Selection, explicit = false): 'applied' | 'stale' | 'foreign' {
    if (context.conversationId !== this.conversationId || context.draftId !== this.id) return 'foreign';
    if (!explicit && context.draftRevision !== this.revision.toString()) return 'stale';
    if (proposal.kind === 'open-view') throw Error('view-proposal-is-not-text');
    if (!selection(this.text, range)) throw Error('invalid-selection');
    const text = proposal.kind === 'replace' ? proposal.text : this.text.slice(0, range.start) + proposal.text + this.text.slice(range.end);
    if (!validText(text)) throw Error('message-too-large');
    this.update(text); return 'applied';
  }
}
