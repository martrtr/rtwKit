// Import boundary for Chat Completion presets. Only enumerated fields leave this
// module. In particular, extension blocks may contain provider credentials.
type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('Expected a JSON object.');
  return value as ObjectValue;
}
function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw Error('Invalid preset field: ' + field);
  return value;
}
function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw Error('Invalid preset field: ' + field);
  return value;
}
export const samplerLimits = {
  temperature: [0, 2], top_p: [0, 1], top_k: [-1, 2147483647], min_p: [0, 1],
  typical_p: [0, 1], repetition_penalty: [0, 10], repetition_penalty_range: [0, 2147483647],
  frequency_penalty: [-2, 2], presence_penalty: [-2, 2], tfs: [0, 1], top_a: [0, 1],
  mirostat_mode: [0, 2], mirostat_tau: [0, 100], mirostat_eta: [0, 1], seed: [-1, 2147483647],
} as const;
export type Sampler = keyof typeof samplerLimits;
export type ImportedPrompt = {
  identifier: string; role?: string; name?: string; content?: string; marker?: boolean;
  system_prompt?: boolean; injection_position?: number; injection_depth?: number; injection_order?: number;
  forbid_overrides?: boolean; injection_trigger?: string[];
};
function array(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw Error('Invalid preset field: ' + field);
  return value;
}
function id(value: unknown) {
  const result = text(value, 'identifier', 256);
  if (!result.trim()) throw Error('Empty prompt identifier.');
  return result;
}
function flag(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw Error('Invalid preset field: ' + field);
  return value;
}
function prompt(value: unknown): ImportedPrompt {
  const record = object(value);
  const p: ImportedPrompt = {identifier: id(record.identifier)};
  for (const name of ['name','content'] as const) {
    if (record[name] !== undefined) p[name] = text(record[name], name, name === 'name' ? 256 : 131072);
  }
  if (record.role !== undefined) {
    const role = text(record.role, 'role', 32);
    if (!['system','user','assistant','developer'].includes(role)) throw Error('Invalid prompt role.');
    p.role = role;
  }
  for (const name of ['marker','system_prompt','forbid_overrides'] as const) {
    if (record[name] !== undefined) p[name] = flag(record[name], name);
  }
  for (const name of ['injection_position','injection_depth','injection_order'] as const) {
    if (record[name] !== undefined) p[name] = integer(record[name], name, 0, 2147483647);
  }
  if (record.injection_trigger !== undefined) {
    p.injection_trigger = array(record.injection_trigger, 'injection_trigger', 32).map(v => text(v, 'trigger', 128));
  }
  return p;
}

export function importTavernPreset(source: string, fileName: string) {
  if (new TextEncoder().encode(source).length > 1024 * 1024) throw Error('Preset exceeds 1 MiB.');
  let value: unknown;
  try { value = JSON.parse(source.replace(/^\uFEFF/, '')); } catch { throw Error('Invalid preset JSON.'); }
  const raw = object(value);
  if (!['openai_max_tokens','openai_max_context','prompts','prompt_order','stream_openai'].some(k => k in raw)) {
    throw Error('Expected a Chat Completion preset.');
  }
  const samplers: Partial<Record<Sampler, number>> = {};
  for (const name of Object.keys(samplerLimits) as Sampler[]) {
    const v = raw[name];
    if (v === undefined) continue;
    const [low, high] = samplerLimits[name];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < low || v > high ||
        (['top_k','seed','mirostat_mode','repetition_penalty_range'].includes(name) && !Number.isInteger(v))) {
      throw Error('Invalid sampler: ' + name);
    }
    samplers[name] = v;
  }
  const prompts = array(raw.prompts ?? [], 'prompts', 512).map(prompt);
  if (new Set(prompts.map(p => p.identifier)).size !== prompts.length) throw Error('Duplicate prompt identifier.');
  const order = array(raw.prompt_order ?? [], 'prompt_order', 512).map(item => {
    const row = object(item);
    const entries = array(row.order, 'order', 512).map(entry => {
      const e = object(entry);
      return { identifier: id(e.identifier), enabled: flag(e.enabled, 'enabled') };
    });
    return {characterId: integer(row.character_id, 'character_id', 0, Number.MAX_SAFE_INTEGER), entries};
  });
  const known = new Set([...Object.keys(samplerLimits), 'preset_name', 'openai_max_context', 'openai_max_tokens',
    'stream_openai', 'stop_sequences', 'prompts', 'prompt_order']);
  return {
    name: text(raw.preset_name ?? fileName.replace(/\.json$/i, ''), 'preset_name', 256).trim() || 'Imported preset',
    contextTokens: raw.openai_max_context === undefined ? undefined : integer(raw.openai_max_context, 'openai_max_context', 1, 2147483647),
    responseTokens: raw.openai_max_tokens === undefined ? undefined : integer(raw.openai_max_tokens, 'openai_max_tokens', 1, 2147483647),
    stream: raw.stream_openai === undefined ? undefined : flag(raw.stream_openai, 'stream_openai'),
    stops: array(raw.stop_sequences ?? [], 'stop_sequences', 64).map(v => text(v, 'stop sequence', 1024)),
    samplers, prompts, order, ignoredFieldCount: Object.keys(raw).filter(k => !known.has(k)).length,
  };
}

export type Preset = Omit<ReturnType<typeof importTavernPreset>, 'ignoredFieldCount'>;
export type SavedPreset = Preset & {id: string};
export type PresetSummary = Pick<SavedPreset,'id'|'name'|'contextTokens'|'responseTokens'> & {promptCount:number;builtIn?:boolean;customized?:boolean};
export function newPreset(name = 'New preset'): Preset {
  return {name, contextTokens: 1000000, responseTokens: 8192, stream: true,
    stops: [], samplers: {temperature: 1, top_p: 0.95, top_k: 40}, prompts: [], order: []};
}
export function editablePreset(saved: SavedPreset): Preset {
  const {id, ...preset} = saved;
  return structuredClone(preset);
}
export function exportTavernPreset(preset: Preset): string {
  return JSON.stringify({
    preset_name: preset.name, openai_max_context: preset.contextTokens ?? undefined,
    openai_max_tokens: preset.responseTokens ?? undefined, stream_openai: preset.stream ?? undefined,
    ...preset.samplers, stop_sequences: preset.stops,
    prompts: preset.prompts,
    prompt_order: preset.order.map(row => ({character_id: row.characterId, order: row.entries})),
  }, null, 2);
}
