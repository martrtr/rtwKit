import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';

type Props = {
  label: string;
  disabled: boolean;
  textButton?: boolean;
  showHint?: boolean;
  run: (prompt: string, signal: AbortSignal) => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onError?: (message: string) => void;
};

export function PromptAction({label, disabled, textButton, showHint, run, onBusyChange, onError}: Props) {
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const hint = textButton ? t('Analysis instructions') : t('Generation prompt');
  async function submit() {
    if (disabled || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setRunning(true);
    onBusyChange?.(true);
    onError?.('');
    try {
      await run(prompt.trim(), controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) onError?.(error instanceof Error ? error.message : String(error));
    } finally {
      task.current = null;
      if (!controller.signal.aborted) {
        setRunning(false);
        onBusyChange?.(false);
      }
    }
  }
  return <div className="rtw-prompt" data-filled={!!prompt} aria-busy={running}>
    <input type="text" className="rtw-prompt-input" placeholder={showHint?hint:undefined} aria-label={hint} title={hint}
      maxLength={1024} disabled={disabled || running} value={prompt}
      style={{width: Math.min(42, Array.from(prompt).length + 2) + 'ch'}}
      onChange={event => setPrompt(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); void submit(); }
        if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.blur(); }
      }}/>
    <button type="button" className={textButton ? 'rtw-button rtw-ai-action' : 'rtw-button rtw-ai-action rtw-ai-icon'}
      aria-label={label} title={label} disabled={disabled || running} onClick={()=>void submit()}>
      <svg className="rtw-magic" aria-hidden="true" viewBox="0 0 36 36" width={textButton ? 20 : 24} height={textButton ? 20 : 24}>
        <g transform="translate(0 1)">
          <path className="rtw-flare" fill="currentColor" d="M14 4Q16 16 27 18Q16 20 14 32Q12 20 1 18Q12 16 14 4Z"/>
          <path fill="var(--rtw-ai-light,var(--rtw-text))" d="M28 0Q29 7 36 8Q29 9 28 16Q27 9 20 8Q27 7 28 0Z"/>
        </g>
      </svg>
      {textButton && label}
    </button>
  </div>;
}
