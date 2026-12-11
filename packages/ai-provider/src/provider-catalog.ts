import { t } from '@rintawa/ui/i18n';
import { getLocale } from '@rintawa/bridge';
export type Kind = 'ollama' | 'openai-compatible';
export const capabilities = ['Text', 'Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription', 'Reranking'] as const;
export type Capability = typeof capabilities[number];
export type ProviderFilter = 'Local' | Capability;
export type ProviderTemplate = {
  label: string;
  template: Kind;
  baseUrl: string;
  description: string;
  capabilities: readonly Capability[];
  logo?: string;
  local?: boolean;
  model?: string;
  aliases?: string;
  urlHint?: string;
};

// Presets are editable connection defaults, not protocol implementations.
// Capabilities describe the provider's model offering, not the text adapter.
const cloud = (label: string, baseUrl: string, description: string, tags: Capability[], logo?: string, extra?: Partial<Pick<ProviderTemplate, 'aliases' | 'model' | 'urlHint'>>): ProviderTemplate => ({
  label, baseUrl, description, template: 'openai-compatible', capabilities: ['Text', ...tags], logo, ...extra,
});
const local = (label: string, port: number, description: string, tags: Capability[], logo?: string, aliases?: string): ProviderTemplate => ({
  ...cloud(label, `http://127.0.0.1:${port}/v1`, description, tags, logo, { aliases }), local: true,
});

export const providerTemplates: readonly ProviderTemplate[] = [
  cloud('OpenAI', 'https://api.openai.com/v1', 'GPT models and generative media APIs.', ['Vision', 'Embeddings', 'Text-to-image', 'Speech', 'Transcription'], 'openai'),
  cloud('OpenRouter', 'https://openrouter.ai/api/v1', 'One API for text, images, video, audio and retrieval models.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription', 'Reranking'], 'openrouter'),
  cloud('Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'Google AI Studio, Gemini, Imagen and Veo.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech'], 'gemini', { aliases: 'Google AI Studio', model: 'gemini-3.5-flash-lite' }),
  {...local('Ollama', 11434, 'Run open-weight models on your own machine.', ['Vision', 'Embeddings'], 'ollama'), template: 'ollama'},
  cloud('BotHub', 'https://bothub.chat/api/v2/openai/v1', 'Russian AI aggregator for chat, images, video, audio and embeddings.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription', 'Reranking'], undefined, { aliases: 'bothub.chat Russia Россия российский' }),
  cloud('AI21', 'https://api.ai21.com/studio/v1', 'Jamba language models.', [], 'ai21'),
  cloud('AI/ML API', 'https://api.aimlapi.com/v1', 'API for language and generative media models.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription'], 'aimlapi', { aliases: 'AIMLAPI' }),
  cloud('Azure OpenAI', '', 'Microsoft-hosted model deployments using the OpenAI v1 API.', ['Vision', 'Embeddings', 'Text-to-image', 'Speech'], 'azure', { urlHint: 'https://YOUR_RESOURCE.openai.azure.com/openai/v1', aliases: 'Microsoft Foundry' }),
  cloud('Chutes', 'https://llm.chutes.ai/v1', 'Serverless open-weight language and media model inference.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription'], 'chutes'),
  cloud('Cloudflare Workers AI', '', 'Serverless inference on your Cloudflare account.', ['Vision', 'Embeddings', 'Text-to-image', 'Speech', 'Transcription', 'Reranking'], 'cloudflare', { urlHint: 'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1' }),
  cloud('CometAPI', 'https://api.cometapi.com/v1', 'Unified API for language, image, voice and video models.', ['Vision', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech'], 'cometapi'),
  cloud('Cohere', 'https://api.cohere.ai/compatibility/v1', 'Command models, semantic search and ranking.', ['Embeddings', 'Reranking'], 'cohere'),
  cloud('DeepSeek', 'https://api.deepseek.com/v1', 'DeepSeek reasoning, vision and speech APIs.', ['Vision', 'Speech', 'Transcription'], 'deepseek'),
  cloud('Electron Hub', 'https://api.electronhub.ai/v1', 'Multi-vendor API for chat, images, audio and embeddings.', ['Vision', 'Embeddings', 'Text-to-image', 'Speech', 'Transcription'], undefined, { aliases: 'ElectronHub' }),
  cloud('Featherless', 'https://api.featherless.ai/v1', 'Hosted open-weight language, vision and audio models.', ['Vision', 'Embeddings', 'Speech'], 'featherless'),
  cloud('Fireworks AI', 'https://api.fireworks.ai/inference/v1', 'Managed inference for open models, including speech and images.', ['Vision', 'Embeddings', 'Text-to-image', 'Transcription'], 'fireworks'),
  cloud('Groq', 'https://api.groq.com/openai/v1', 'Low-latency language model inference.', ['Vision', 'Speech', 'Transcription'], 'groq'),
  cloud('Hugging Face', 'https://router.huggingface.co/v1', 'Hosted inference across model providers.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription'], 'huggingface', { aliases: 'HuggingFace inference providers' }),
  cloud('Infermatic AI', 'https://api.totalgpt.ai/v1', 'Hosted models for conversation and writing.', ['Embeddings', 'Speech'], 'infermatic'),
  cloud('Mancer', 'https://neuro.mancer.tech/oai/v1', 'Hosted language model inference.', []),
  cloud('MiniMax', 'https://api.minimax.io/v1', 'Language, image, voice and video models.', ['Vision', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech'], 'minimax'),
  cloud('Mistral AI', 'https://api.mistral.ai/v1', 'Mistral, Pixtral and Codestral models.', ['Vision', 'Embeddings', 'Transcription', 'Speech'], 'mistral'),
  cloud('Moonshot AI', 'https://api.moonshot.ai/v1', 'Kimi language and reasoning models.', ['Vision'], 'moonshot', { aliases: 'Kimi' }),
  cloud('NanoGPT', 'https://nano-gpt.com/api/v1', 'Multi-vendor catalog for chat, image, video, audio and retrieval.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription', 'Reranking'], undefined, { aliases: 'Nano-GPT' }),
  cloud('Perplexity', 'https://api.perplexity.ai', 'Search-grounded answers, model routing and semantic retrieval.', ['Vision', 'Embeddings'], 'perplexity'),
  cloud('Pollinations', 'https://gen.pollinations.ai/v1', 'Unified text, image, video, audio and embedding APIs.', ['Vision', 'Text-to-image', 'Speech', 'Embeddings', 'Image-to-video', 'Text-to-video', 'Transcription'], 'pollinations'),
  cloud('SiliconFlow', 'https://api.siliconflow.com/v1', 'Hosted open models for text and media.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription', 'Reranking'], 'siliconcloud', { aliases: 'SiliconCloud' }),
  cloud('Together AI', 'https://api.together.xyz/v1', 'Hosted open models and dedicated inference.', ['Vision', 'Embeddings', 'Text-to-image', 'Speech', 'Transcription', 'Image-to-video', 'Text-to-video', 'Reranking'], 'together'),
  cloud('xAI', 'https://api.x.ai/v1', 'Grok language, media and speech models.', ['Vision', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription'], 'xai', { aliases: 'Grok' }),
  cloud('Z.ai', 'https://api.z.ai/api/paas/v4', 'GLM models and multimodal APIs.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video'], 'zai', { aliases: 'Zhipu GLM' }),
  local('Aphrodite', 2242, 'Self-hosted high-throughput inference engine.', []),
  local('KoboldCpp', 5001, 'Local GGUF inference and creative writing.', ['Vision']),
  local('llama.cpp', 8080, 'Lightweight GGUF inference server.', ['Vision', 'Embeddings']),
  local('LM Studio', 1234, 'Desktop app for local model inference.', ['Vision', 'Embeddings'], 'lmstudio'),
  local('LiteLLM', 4000, 'Self-hosted model gateway; capabilities depend on configured upstreams.', ['Vision', 'Embeddings', 'Text-to-image', 'Image-to-video', 'Text-to-video', 'Speech', 'Transcription', 'Reranking']),
  local('TabbyAPI', 5000, 'Local ExLlama inference server.', []),
  local('Text Generation WebUI', 5000, 'Local language model interface with API enabled.', [], undefined, 'oobabooga textgen'),
  local('vLLM', 8000, 'Self-hosted high-throughput model serving.', ['Vision', 'Embeddings', 'Transcription', 'Reranking'], 'vllm'),
  cloud('OpenAI-compatible', '', 'Use any compatible endpoint or your own proxy.', [], undefined, { aliases: 'custom generic' }),
];

// Branding follows the destination, not an editable display name.
export function recognizeProvider(label: string, template: Kind, baseUrl: string): ProviderTemplate | undefined {
  let url: URL;
  try { url = new URL(baseUrl); } catch { return undefined; }
  if (template === 'ollama') return providerTemplates.find(preset => preset.template === 'ollama');
  const canonical = (value: string) => value.replace(/\/+$/, '');
  const candidates = providerTemplates.filter(preset => preset.template === template && preset.baseUrl
    && canonical(new URL(preset.baseUrl).href) === canonical(url.href));
  const named = candidates.find(preset => preset.label.toLowerCase() === label.trim().toLowerCase());
  if (named || candidates.length === 1) return named ?? candidates[0];
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    const namedLocal = providerTemplates.find(preset => preset.local && preset.template === template
      && preset.label.toLowerCase() === label.trim().toLowerCase());
    if (namedLocal) return namedLocal;
  }
  // Account-specific endpoints have no fixed base URL in the catalog.
  if (url.protocol === 'https:') {
    if (/^[^.]+\.openai\.azure\.com$/.test(url.hostname) && canonical(url.pathname) === '/openai/v1')
      return providerTemplates.find(preset => preset.label === 'Azure OpenAI');
    if (url.hostname === 'api.cloudflare.com' && /^\/client\/v4\/accounts\/[^/]+\/ai\/v1\/?$/.test(url.pathname))
      return providerTemplates.find(preset => preset.label === 'Cloudflare Workers AI');
  }
  return undefined;
}

const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const searchIndex = providerTemplates.map(provider => {
  const searchable = [provider.label, provider.description, provider.baseUrl, provider.urlHint, provider.aliases, ...provider.capabilities, provider.local ? 'local self-hosted' : 'cloud',
    ...(provider.capabilities.includes('Image-to-video') ? ['image2video i2v'] : []),
    ...(provider.capabilities.includes('Text-to-image') ? ['text2image t2i'] : []),
    ...(provider.capabilities.includes('Text-to-video') ? ['text2video t2v'] : []),
    ...(provider.capabilities.includes('Speech') ? ['text2speech tts'] : []),
    ...(provider.capabilities.includes('Transcription') ? ['speech2text stt'] : []),
  ].filter(Boolean).join(' ').toLowerCase();
  return { provider, searchable, normalized: normalize(searchable) };
});

export function searchProviders(query: string, locale: string = getLocale()): ProviderTemplate[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean).map(word => ({ word, normalized: normalize(word) }));
  return searchIndex.filter(entry => {
    const provider = entry.provider;
    const localized = [t(provider.description, {}, locale), ...provider.capabilities.map(tag => t(tag, {}, locale)), provider.local ? t('Local', {}, locale) : ''].join(' ').toLowerCase();
    const localizedNormalized = normalize(localized);
    return words.every(({ word, normalized }) => entry.searchable.includes(word) || localized.includes(word)
      || (!!normalized && (entry.normalized.includes(normalized) || localizedNormalized.includes(normalized))));
  }).map(entry => entry.provider);
}

export function matchesFilter(provider: ProviderTemplate, filter: ProviderFilter): boolean {
  return filter === 'Local' ? !!provider.local : provider.capabilities.includes(filter);
}

export function filterProviders(providers: readonly ProviderTemplate[], filters: readonly ProviderFilter[] = []): ProviderTemplate[] {
  return providers.filter(provider => filters.every(filter => matchesFilter(provider, filter)));
}
