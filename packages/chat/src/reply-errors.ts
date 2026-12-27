import { t } from './i18n.ts';

export const generationError = (code: string) => {
  if (code === 'no-eligible-subject') return 'Add a speaker to the scene or enable the narrator.';
  if (code === 'invalid-classic-speaker') return 'The model used an invalid speaker heading. Try again or select a speaker.';
  if (code === 'too-many-replies') return 'The model exceeded the number of replies per turn. Try again.';
  if (code === 'primary-provider-required') return 'Your message is saved. Select an AI provider in settings to get a reply.';
  if (code === 'stale-context') return 'The scene or conversation changed while the reply was being generated. The unfinished reply was not saved. Your previous messages are safe. Send an empty message to reply in the updated scene.';
  if (code === 'deadline-exhausted') return 'The conversation turn reached its time limit. Slower models may need a longer execution budget. Saved replies remain in the chat.';
  if (code === 'provider-cooldown') return 'The AI provider is still cooling down after a rate limit. No new request was sent. Wait before sending an empty message. Your messages are saved.';
  if (code === 'http-status-429') return 'AI provider rate limit reached (HTTP 429). Wait before continuing. Saved replies remain in the chat.';
  if (code === 'http-status-401' || code === 'http-status-403') return 'The AI provider rejected access. Check the API key and account permissions in AI Provider settings.';
  if (code === 'prompt-too-large' || code === 'direction-context-too-large') return 'The required prompt exceeds the available input budget. Increase the context window, reduce the output reserve, or shorten the instructions in the active preset.';
  if (code === 'answer-too-large') return 'The response exceeded the maximum size of a saved chat message. Reduce the response limit before continuing.';
  if (code === 'configuration-changed') return 'AI settings changed while this reply was being prepared. Send an empty message to use the current settings.';
  if (code === 'output-token-limit') return 'The model reached its output token limit. Increase Max output tokens in AI Provider settings before continuing.';
  if (code === 'http-failed' || code === 'http-unavailable') return 'The connection to the AI provider was interrupted. Saved text remains in the chat. Check the connection and send an empty message when ready.';
  if (code === 'invalid-provider-stream') return 'The AI provider returned an unreadable response. Saved replies remain in the chat. Check the selected model and API settings before continuing.';
  if (/^http-status-5[0-9]{2}$/.test(code)) return 'The AI provider is temporarily unavailable. Your conversation is saved. Try sending an empty message when the service is available again.';
  if (code === 'http-timeout') return 'The AI provider timed out. Saved replies remain in the chat. Increase the request timeout in AI Provider settings if the model is slow.';
  if (['unavailable','queue-full','limit-exceeded'].includes(code)) return 'Rintawa could not finish preparing the reply. Your conversation is saved. Send an empty message when ready.';
  if (code === 'invalid-direction-output' || code === 'subject-not-eligible') return 'The model could not choose the next speaker. Saved replies remain in the chat. Try sending an empty message or address a character directly.';
  return t('The reply could not be completed. Saved replies remain in the chat. Try sending an empty message. (Details: {code})', {code});
};
