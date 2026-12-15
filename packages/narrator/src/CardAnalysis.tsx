import { Button, Icon, PromptAction } from '@rintawa/ui';
import { t } from './i18n';

type Enrichment = {
  label: string;
  instance: string;
  component: string;
  fields: Record<string,string>;
};

type Entity = {
  enrichments?: Record<string,Enrichment>;
  kind: string; label: string; instance: string; component: string;
  name: string; description: string; fields: Record<string,string>;
  evidence: string; selected: boolean; present: boolean; attach: boolean;
};
export type Review = { items: Entity[]; partial: boolean };

export type AnalysisProgress = { stage:'saving'|'reading' } | { stage:'model'; bytes:number };

type Props = {
  review?: Review | null;
  busy: boolean;
  progress: AnalysisProgress | null;
  translate: ()=>void;
  analyze: (comment:string) => Promise<void>;
  change: (review: Review) => void;
};

export function CardAnalysis({ review, busy, progress, analyze, translate, change }: Props) {
  const running = !!progress;
  const phase = progress?.stage === 'model'
    ? progress.bytes ? t('Receiving response…') : t('Waiting for AI…')
    : progress?.stage === 'reading' ? t('Reading card…') : t('Saving draft…');
  const items = review?.items ?? [];
  const selected = items.filter(item => item.selected);
  const groups = [...new Set(items.map(item => item.kind))];
  function update(item: Entity, patch: Partial<Entity>) {
    if (review) change({ ...review, items: items.map(row => row === item ? { ...row, ...patch } : row) });
  }
  return <section className="card-analysis" aria-busy={running}>
    <header>
      <div>
        <h2>{review ? t('{count} selected', { count: selected.length }) : t('Discover your world')}</h2>
        <p className="setup-note">{review ? t('Selected objects will be created when you start the story.') : t('Your AI provider can find characters, places and other objects in this card.')}</p>
      </div>
      <Button disabled={busy} onClick={translate}><Icon name="world"/>{t('Translate card')}</Button>
      <PromptAction textButton disabled={busy} run={analyze}
        label={running ? t('Analyzing…') : review ? t('Analyze again') : t('Analyze card')}/>
    </header>
    {progress && <div className="analysis-progress">
      <span role="status">{phase}</span>
      {progress.stage==='model' && progress.bytes>0 && <span>{(progress.bytes/1024).toFixed(1)} KiB</span>}
      <div role="progressbar" aria-label={phase}><span/></div>
    </div>}
    {review?.partial && <p className="setup-warning">{t('Analysis reached its limit. The full lorebook is still imported.')}</p>}
    {review && !items.length && <p>{t('No matching objects found.')}</p>}
    {groups.map(kind => {
      const group = items.filter(item => item.kind === kind);
      return <section className="analysis-group" key={kind}>
        <h3>{t(group[0].label)} <span>{group.filter(item=>item.selected).length} / {group.length}</span></h3>
        <div className="analysis-grid">
          {group.map(item => <article key={items.indexOf(item)} data-selected={item.selected}>
            <label className="checkbox-label">
              <input type="checkbox" checked={item.selected} disabled={busy} onChange={event=>update(item,{selected:event.target.checked})}/>
              {item.name}
            </label>
            <p>{item.description}</p>
            {Object.entries(item.fields).map(([field,value])=><p key={field}><b>{t(field[0].toUpperCase()+field.slice(1))}</b> {value}</p>)}
            <details>
              <summary>{t('Source & details')}</summary>
              <blockquote>{item.evidence}</blockquote>
              <FieldEditor fields={item.fields} disabled={busy} change={fields=>update(item,{fields})}/>
              <label>{t('Description')}<textarea value={item.description} disabled={busy} onChange={event=>{
                if(new TextEncoder().encode(event.target.value).length<=1024) update(item,{description:event.target.value});
              }}/></label>
            </details>
            {Object.entries(item.enrichments ?? {}).map(([id,extra])=>
              <details key={id} className="analysis-extension">
                <summary>{t(extra.label)}</summary>
                <FieldEditor fields={extra.fields} disabled={busy || !item.selected} change={fields=>
                  update(item,{enrichments:{...item.enrichments,[id]:{...extra,fields}}})}/>
              </details>
            )}
            {item.attach && <label className="checkbox-label scene-inclusion">
              <input type="checkbox" disabled={!item.selected||busy} checked={item.selected&&item.present} onChange={event=>update(item,{present:event.target.checked})}/>
              {t('In the opening scene')}
            </label>}
          </article>)}
        </div>
      </section>;
    })}
  </section>;
}

function FieldEditor({ fields, disabled, change }: {
  fields: Record<string,string>;
  disabled: boolean;
  change: (fields: Record<string,string>) => void;
}) {
  return Object.entries(fields).map(([field,value]) => <label key={field}>
    {t(field[0].toUpperCase()+field.slice(1))}
    <input value={value} disabled={disabled} onChange={event=>{
      const text = event.target.value;
      if (new TextEncoder().encode(text).length <= 512) change({...fields,[field]:text});
    }}/>
  </label>);
}
