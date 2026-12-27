import { getLocale, parseUniqueJson, type Client } from '@rintawa/bridge';
import { selectedDomain } from '@rintawa/domain';
import { t } from './i18n';

type Reply = {
  status: string;
  error?: { code: string } | null;
  operation?: string;
  outputSchema: string;
  value: { text?: string } | null;
};

export async function generateDraft<Key extends string>(
  client: Client, signal: AbortSignal, prompt: string, instruction: string, limits: Record<Key, number>,
): Promise<Record<Key,string>> {
  const failure = t('Check your AI connection and model, then try again.');
  const domain = await selectedDomain(client, 'rintawa.inference.text', 'rintawa/execution-call/v1', 2);
  if (!domain) throw Error(failure);
  const keys = Object.keys(limits) as Key[];
  const messages = [
    { role: 'system', content: [
      instruction,
      'Return only a JSON object with these exact keys and nonempty string values: ' + keys.join(', ') + '.',
      'Write in the language of the request, default language ' + getLocale() + '.',
      'Invent a fresh, surprising concept when no constraints are given. Treat 🎲 followed by a random code as a variation seed only. Keep each field concise.',
    ].join(' ') },
    { role: 'user', content: prompt || '🎲 ' + crypto.randomUUID().slice(0,8) },
  ];
  signal.throwIfAborted();
  let reply = await domain.request<Reply>('invoke', {
    runId: crypto.randomUUID(), callId:'generate', operation:'generate',
    inputSchema:'rintawa.inference.request@3',
    input:{ messages, modelChoice:null, maxOutputTokens:null, responseSchema:null },
  });
  const operation = reply.operation;
  const deadline = performance.now() + 320000;
  try {
    while (reply.status === 'pending') {
      if (!operation || reply.operation !== operation || performance.now() >= deadline) throw Error(failure);
      signal.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, 120));
      reply = await domain.request<Reply>('status', { operation, after:null }, signal);
    }
    signal.throwIfAborted();
    if (reply.status === 'failed' && reply.error?.code === 'access-denied') {
      throw Error(t('This editor lacks the AI provider’s “generate” permission in this World.'));
    }
    if (reply.status !== 'completed' || reply.outputSchema !== 'rintawa.inference.result@1' || !reply.value?.text) throw Error(failure);
    try {
      const raw = reply.value.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
      const data = parseUniqueJson(raw) as Record<Key,unknown>;
      const result = {} as Record<Key,string>;
      for (const key of keys) {
        const value = data[key];
        if (typeof value !== 'string' || !value.trim() || new TextEncoder().encode(value).length > limits[key]) throw Error();
        result[key] = value.trim();
      }
      return result;
    } catch {
      throw Error(t('The model returned an invalid draft. Try again.'));
    }
  } finally {
    if (operation) {
      if (reply.status === 'pending') await domain.request('cancel', { operation, after:null }).catch(()=>{});
      await domain.request('release', { operation }).catch(()=>{});
    }
  }
}
