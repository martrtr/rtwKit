import { t, useLocale } from './i18n.ts';
import type { Client } from '@rintawa/bridge';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Dialog, Icon } from '@rintawa/ui';
import { capabilities, searchProviders, matchesFilter, filterProviders, type ProviderFilter, type ProviderTemplate } from './provider-catalog';
import { ProviderLogo } from './ProviderLogo';

const filters: ProviderFilter[] = ['Local', ...capabilities];

// In onboarding the step itself is the navigation surface.
export function ProviderPage({inline,open,title,onClose,headerActions,children}:React.ComponentProps<typeof Dialog>&{inline:boolean}) {
  if (!inline) return <Dialog {...{open,title,onClose,headerActions}}>{children}</Dialog>;
  if (!open) return null;
  return <section className="ai-inline" aria-label={title}>
    <header>{headerActions || <button data-rtw-back="" type="button" className="icon-button" aria-label={t('Back')} onClick={onClose}><Icon name="arrowLeft"/></button>}<h2>{title}</h2></header>
    {children}
  </section>;
}

export function ProviderPicker({ open, preserve, onClose, onSelect, client }: {
  client: Client | null; open: boolean; preserve: boolean; onClose: () => void; onSelect: (preset: ProviderTemplate) => void;
}) {
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ProviderFilter[]>([]);
  const search = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query, selected]);
  useEffect(() => {
    if (open) { if (matchMedia("(pointer:fine)").matches) search.current?.focus(); }
    else if (!preserve) { setQuery(''); setSelected([]); }
  }, [open, preserve]);
  const matches = useMemo(() => searchProviders(query, locale), [query, locale]);
  const counts = useMemo(() => filters.map(filter => matches.filter(provider => matchesFilter(provider, filter)).length), [matches]);
  const results = filterProviders(matches, selected);
  const toggle = (filter: ProviderFilter) => setSelected(previous => previous.includes(filter) ? previous.filter(value => value !== filter) : [...previous, filter]);
  return <div className="ai-provider-picker">
    <ProviderPage inline={client?.initialState.presentedAs==='setup'} open={open} title={t('Add provider')} onClose={onClose}>
      <div className="ai-picker-search">
        <Icon name="search" size={18}/>
        <input ref={search} className="rtw-input" type="search" aria-label={t('Search providers')} placeholder={t('Search providers…')} value={query} onChange={e => setQuery(e.target.value)}/>
      </div>
      <div className="ai-picker-filters" role="group" aria-label={t('Provider capabilities')}>
        <Button aria-pressed={!selected.length} onClick={() => setSelected([])}>{t('All')} <span>{matches.length}</span></Button>
        {filters.map((value, index) =>
          <Button key={value} aria-pressed={selected.includes(value)} onClick={() => toggle(value)}>{t(value)} <span>{counts[index]}</span></Button>
        )}
      </div>
      <div className="ai-picker-count" role="status">{results.length} {results.length === 1 ? t('provider') : t('providers')}</div>
      <div className="ai-template-list" ref={list}>
        {results.map(preset => {
          return <button type="button" className="ai-provider-row" aria-label={preset.label} key={preset.label} onClick={() => onSelect(preset)}>
            <ProviderLogo client={client} preset={preset}/>
            <span className="ai-provider-details">
              <strong>{preset.label}</strong>
              <span className="ai-provider-description">{t(preset.description)}</span>
              <span className="ai-provider-tags">{preset.local && <span>{t('Local')}</span>}{preset.capabilities.map(tag => <span key={tag}>{t(tag)}</span>)}</span>
            </span>
            <Icon name="plus" size={18}/>
          </button>;
        })}
        {!results.length && <div className="ai-picker-empty">{t('No matching providers.')}<Button onClick={() => {setQuery(''); setSelected([]);}}>{t('Clear filters')}</Button></div>}
      </div>
    </ProviderPage>
  </div>;
}
