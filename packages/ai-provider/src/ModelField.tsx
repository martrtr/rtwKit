import { t, useLocale } from '@rintawa/ui/i18n';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@rintawa/ui';
import { searchModels, formatContext, type ModelChoice } from './model-search';

const PAGE_SIZE = 100;

export function ModelField({ id, value, models, disabled, onChange, onOpen }: {
  id: string; value: string; models: readonly ModelChoice[]; disabled: boolean; onChange: (id: string) => void; onOpen?: () => void;
}) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const matches = useMemo(() => searchModels(models, query), [models, query, locale]);
  const visible = matches.slice(0, limit);
  const active = activeId === null ? -1 : matches.findIndex(model => model.id === activeId);
  const close = () => { setOpen(false); setActiveId(null); };
  const show = () => { setQuery(''); setLimit(PAGE_SIZE); setActiveId(null); setOpen(true); onOpen?.(); };
  const choose = (model: ModelChoice) => { onChange(model.id); close(); };
  useEffect(() => { if (disabled) close(); }, [disabled]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    setLimit(PAGE_SIZE); setActiveId(null);
  }, [query]);
  useLayoutEffect(() => {
    if (active >= 0 && active < limit) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});
  }, [active, limit]);
  return <div className="ai-model-field" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) close();
  }}>
    <div className="ai-model-input">
      <input ref={input} id={id} className="rtw-input" role="combobox" aria-autocomplete="list" aria-expanded={open && !disabled} aria-controls={open && !disabled ? listId : undefined}
        aria-activedescendant={open && active >= 0 && active < visible.length ? `${listId}-${active}` : undefined}
        autoComplete="off" spellCheck={false} value={value} placeholder={t('Search models or enter an ID')} disabled={disabled}
        onFocus={show} onClick={() => {if (!open) show();}}
        onChange={event => {onChange(event.target.value); setQuery(event.target.value); setOpen(true);}}
        onKeyDown={event => {
          if (event.key === 'Escape' && open) {event.preventDefault(); event.stopPropagation(); close(); return;}
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) {show(); return;}
            if (!matches.length) return;
            const next = event.key === 'ArrowDown' ? Math.min(active + 1, matches.length - 1) : Math.max(active < 0 ? matches.length - 1 : active - 1, 0);
            if (next >= limit) setLimit(Math.ceil((next + 1) / PAGE_SIZE) * PAGE_SIZE);
            setActiveId(matches[next].id);
          } else if (event.key === 'Enter' && open) {
            event.preventDefault();
            if (active >= 0 && active < limit && matches[active]) choose(matches[active]); else close();
          }
        }}/>
      <button type="button" className="icon-button ai-model-expand" aria-label={open ? t('Hide models') : t('Show models')} disabled={disabled}
        onMouseDown={event => event.preventDefault()} onClick={() => {if (open) close(); else {input.current?.focus(); show();}}}>
        <Icon name="chevron" size={16}/>
      </button>
    </div>
    {open && !disabled && <div className="ai-model-suggestions" data-large={models.length > 5}>
      <div id={listId} role="listbox" aria-label={t('Available models')} className="ai-model-options" ref={list}
        onScroll={event => {const el = event.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 120 && limit < matches.length) setLimit(old => old + PAGE_SIZE);}}>
        {visible.map((model, index) => <button type="button" role="option" id={`${listId}-${index}`} aria-selected={active === index} key={model.id}
          className="ai-model-option" tabIndex={-1} data-model-id={model.id} onMouseDown={event => event.preventDefault()} onClick={() => choose(model)}>
          <span className="ai-model-option-title">{model.name || model.id}{model.id === value && <Icon name="check" size={16}/>}</span>
          {model.name && <span className="ai-model-option-id">{model.id}</span>}
          {(model.ownedBy || model.contextLength) && <span className="ai-model-option-meta">{[model.ownedBy, model.contextLength && formatContext(model.contextLength)].filter(Boolean).join(' · ')}</span>}
        </button>)}
      </div>
      {!matches.length && <p className="ai-help ai-model-empty">{models.length ? t('No matching models. You can use the entered ID.') : t('No models listed. You can enter an ID manually.')}</p>}
      {!!matches.length && <div className="ai-model-result-count">{t('{count} models', { count: matches.length })}{visible.length < matches.length && t(' · scroll for more')}</div>}
    </div>}
  </div>;
}
