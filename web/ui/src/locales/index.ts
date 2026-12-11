import { providerChatMessages } from './provider-chat.ts';
import { extensionMessages } from './extensions.ts';
import { memoryAtlasMessages } from './memory-atlas.ts';
import { settingsMessages } from './settings.ts';
import { shellMessages } from './shell.ts';

import type { LocalizedMessage } from './table.ts';

export const messages: Record<string, Record<string, LocalizedMessage>> = Object.fromEntries(
  ['ru', 'de', 'fr', 'es', 'pt-BR', 'zh-Hans', 'ja'].map((locale) => [
    locale,
    Object.assign({}, extensionMessages[locale], providerChatMessages[locale], memoryAtlasMessages[locale], shellMessages[locale], settingsMessages[locale]),
  ]),
);

messages.en = {
  '{count} models': { one:'{count} model', other:'{count} models' },
  '{count} prompts': { one:'{count} prompt', other:'{count} prompts' },
  '{count} output tokens': { one:'{count} output token', other:'{count} output tokens' },
};
