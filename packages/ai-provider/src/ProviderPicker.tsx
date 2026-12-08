import type { Client } from '@rintawa/bridge';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Dialog, Icon } from '@rintawa/ui';
import { capabilities, searchProviders, matchesFilter, filterProviders, type ProviderFilter, type ProviderTemplate } from './provider-catalog';
import { ProviderLogo } from './ProviderLogo';

const filters: ProviderFilter[] = ['Local', ...capabilities];

export function ProviderPicker({ open, preserve, onClose, onSelect, client }: {
  client: Client | null; open: boolean; preserve: boolean; onClose: () => void; onSelect: (preset: ProviderTemplate) => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ProviderFilter[]>([]);
  const search = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query, selected]);
  useEffect(() => {
    if (open) search.current?.focus();
    else if (!preserve) { setQuery(''); setSelected([]); }
  }, [open, preserve]);
  const matches = useMemo(() => searchProviders(query), [query]);
  const counts = useMemo(() => filters.map(filter => matches.filter(provider => matchesFilter(provider, filter)).length), [matches]);
  const results = filterProviders(matches, selected);
  const toggle = (filter: ProviderFilter) => setSelected(previous => previous.includes(filter) ? previous.filter(value => value !== filter) : [...previous, filter]);
  return <div className="ai-provider-picker">
    <Dialog open={open} title="Add provider" onClose={onClose}>
      <div className="ai-picker-search">
        <Icon name="search" size={18}/>
        <input ref={search} className="rtw-input" type="search" aria-label="Search providers" placeholder="Search providers…" value={query} onChange={e => setQuery(e.target.value)}/>
      </div>
      <div className="ai-picker-filters" role="group" aria-label="Provider capabilities">
        <Button aria-pressed={!selected.length} onClick={() => setSelected([])}>All <span>{matches.length}</span></Button>
        {filters.map((value, index) =>
          <Button key={value} aria-pressed={selected.includes(value)} onClick={() => toggle(value)}>{value} <span>{counts[index]}</span></Button>
        )}
      </div>
      <div className="ai-picker-count" role="status">{results.length} {results.length === 1 ? 'provider' : 'providers'}</div>
      <div className="ai-template-list" ref={list}>
        {results.map(preset => {
          return <button type="button" className="ai-provider-row" aria-label={preset.label} key={preset.label} onClick={() => onSelect(preset)}>
            <ProviderLogo client={client} preset={preset}/>
            <span className="ai-provider-details">
              <strong>{preset.label}</strong>
              <span className="ai-provider-description">{preset.description}</span>
              <span className="ai-provider-tags">{preset.local && <span>Local</span>}{preset.capabilities.map(tag => <span key={tag}>{tag}</span>)}</span>
            </span>
            <Icon name="plus" size={18}/>
          </button>;
        })}
        {!results.length && <div className="ai-picker-empty">No matching providers.<Button onClick={() => {setQuery(''); setSelected([]);}}>Clear filters</Button></div>}
      </div>
    </Dialog>
  </div>;
}
