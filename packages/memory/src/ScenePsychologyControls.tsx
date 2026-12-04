import { useState } from 'react';
import { Button } from '@rintawa/ui';
import type { ScenePsychologyProgress } from './scene-psychology';

export function ScenePsychologyControls({ disabled, onEnable }: {
  disabled: boolean;
  onEnable: (progress: (value: ScenePsychologyProgress) => void) => void;
}) {
  const [progress, setProgress] = useState<ScenePsychologyProgress | null>(null);
  return <section aria-label="Scene psychology">
    <h2>Scene psychology</h2>
    <p>Set up every character already in this scene. New characters automatically collect their own memories and psychology.</p>
    <small>Automatic updates may use one additional AI call per character after up to eight new messages. Existing settings are kept; setup does not immediately analyze the chat.</small>
    <div className="actions"><Button className="primary" disabled={disabled} onClick={() => onEnable(setProgress)}>Enable scene psychology</Button></div>
    {progress && <div role="status" aria-live="polite">
      <p>{progress.phase}</p>
      {!!progress.actors.length && <ul>{progress.actors.map(actor => <li key={actor.id} title={actor.id}>{actor.label}: {actor.status}</li>)}</ul>}
    </div>}
  </section>;
}
