/** Immediate form guidance; native owners still validate the saved draft. */
type StartDraft = {
  title: string;
  player: { name: string };
  story: {
    narrator: { name: string; promptName?: string | null };
    openings?: { id: string; text: {size:string} | null; groupOnly?: boolean }[];
    report: { unsupported?: string[]; requiresReview?: boolean };
  };
  openingId?: string | null;
  sceneDescription: string;
  acceptedLimitations: boolean;
};
export type StartRequirement = { id: string; message: string; step: number; field?: string; action?: string };
const length = (value: string) => new TextEncoder().encode(value).length;

export function importNeedsReview(report: StartDraft['story']['report']): boolean {
  return report.requiresReview === true || !!report.unsupported?.length;
}

export function selectOpening<T extends { id: string; text: unknown; groupOnly?: boolean }>(
  openings: T[], imported: boolean, selected: string | null, custom: string,
) {
  const greetings = openings.filter(opening => opening.id !== 'custom' && opening.text && !opening.groupOnly);
  const showPicker = imported && greetings.length > 1;
  const defaultId = custom.trim() ? 'custom' : greetings[0]?.id ?? null;
  const id = !showPicker || (selected === 'custom' && !custom.trim()) ? defaultId : selected;
  return { greetings, showPicker, id };
}

export function startRequirements(draft: StartDraft, custom?: string): StartRequirement[] {
  const requirements: StartRequirement[] = [];
  for (const [id, value, limit, message, step, field, action] of [
    ['title', draft.title, 256, 'story title', 2, 'story-title', 'Edit story'],
    ['narrator', draft.story.narrator.name, 512, 'Narrator name', 1, 'narrator-name', 'Edit Narrator'],
    ['player', draft.player.name, 512, 'player name', 3, 'player-name', 'Edit player'],
  ] as const) {
    if (!value.trim() || length(value) > limit) {
      requirements.push({ id, message: !value.trim() ? `Enter a ${message}.` : `Use a shorter ${message}.`, step, field, action });
    }
  }
  if (draft.story.narrator.promptName && length(draft.story.narrator.promptName) > 512) {
    requirements.push({ id: 'prompt-name', message: 'Use a shorter name in story text.', step: 1, field: 'narrator-prompt-name', action: 'Edit Narrator' });
  }
  if (length(draft.sceneDescription) > 8192) {
    requirements.push({ id: 'scene', message: 'Shorten the initial scene description.', step: 2, field: 'initial-scene', action: 'Edit story' });
  }
  const opening = draft.story.openings?.find(o=>o.id===draft.openingId);
  const openingSize = draft.openingId === 'custom' && custom !== undefined ? length(custom) : Number(opening?.text?.size ?? 0);
  if (openingSize>16384) requirements.push({id:'opening-size',message:'This opening is too long for a chat message. Choose another opening or write a shorter one (up to 16 KiB).',step:4});
  if (importNeedsReview(draft.story.report) && !draft.acceptedLimitations) {
    requirements.push({ id: 'import-review', message: 'Review and confirm the import limitations below.', step: 4 });
  }
  return requirements;
}

export function setupError(message: string): string {
  return ({
    'analysis-failed': 'Check your AI connection and model, then try again.',
    'inference-unavailable': 'Check your AI connection and model, then try again.',
    'invalid-analysis': 'The analysis could not be verified. Try again or skip it.',
    'missing-contributor': 'No matching extension is available.',
    'stale-context': 'This draft changed in another view. Reopen it before making more changes.',
    'unsupported-semantics': 'Review the import limitations and confirm that you want to continue.',
    'invalid-character': 'Check the Narrator and player names. Each needs a nonempty name within the supported length.',
    'invalid-opening': 'Choose a nonempty opening or select “No starting message”.',
    'opening-too-large': 'The opening is too long after inserting the names. Shorten it or choose another opening.',
    'invalid-card': 'The file contains invalid character card data.',
    'invalid-card-image': 'The PNG is damaged or has an invalid image structure.',
    'missing-card-metadata': 'This PNG does not contain an embedded character card.',
    'unsupported-card-version': 'Choose a Character Card V2 or V3 in PNG or JSON format.',
    'source-too-large': 'The card is too large. The limit is 4 MiB for JSON and 16 MiB for PNG.',
    'invalid-lore': 'Check the imported lore. Enabled entries need text and valid settings.',
    'invalid-draft': 'Check the story title, names, opening and lore before starting.',
  } as Record<string, string>)[message] ?? message;
}
