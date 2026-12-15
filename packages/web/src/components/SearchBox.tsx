import { forwardRef, useEffect, useId, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { SearchHit } from '../api/types';
import { api } from '../api/client';
import { t } from '../i18n';
import { flattenGroups, groupHits, hitPath, isSearchable, snippetParts } from '../lib/search';
import { ErrorBox, Loading } from './common';
import { Icon } from './icons';
import { RefChip } from './refs';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Project key of the current route, if any. */
function currentProject(pathname: string): string | null {
  const m = /^\/projects\/([^/]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/**
 * Global search (REQ-1.23) as combobox in the top bar: `/` focuses it, results are grouped by
 * type with snippet, ↑/↓ select, Enter opens, Esc closes. Inside a project the search is limited
 * to that project unless "all projects" is chosen.
 */
export const SearchBox = forwardRef<HTMLInputElement>(function SearchBox(_props, ref) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const project = currentProject(pathname);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [allProjects, setAllProjects] = useState(false);
  const listId = useId();
  const debounced = useDebounced(q.trim(), 200);
  const scope = project && !allProjects ? project : undefined;

  const result = useQuery({
    queryKey: ['search', debounced, scope ?? null],
    queryFn: () => api.search(debounced, { project: scope }),
    enabled: open && isSearchable(debounced),
    staleTime: 30_000,
  });
  const groups = groupHits(result.data ?? [], debounced);
  const flat = flattenGroups(groups);
  // Hits without a project only resolve against the project they were searched in.
  const pathOf = (h: SearchHit) => hitPath(h, scope ?? null);

  useEffect(() => setActive(0), [debounced, scope]);

  const go = (h: SearchHit | undefined) => {
    const path = h && pathOf(h);
    if (!path) return;
    setOpen(false);
    setQ('');
    navigate(path);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (flat.length ? (a + 1) % flat.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (flat.length ? (a - 1 + flat.length) % flat.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(flat[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (open && q) setOpen(false);
      else {
        setQ('');
        setOpen(false);
        e.currentTarget.blur();
      }
    }
  };

  const optionId = (i: number) => `${listId}-o${i}`;
  const showPanel = open && q.trim().length > 0;

  return (
    <div className="searchbox" role="search">
      <Icon name="search" />
      <input
        ref={ref}
        type="search"
        className="search"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showPanel && flat.length ? optionId(active) : undefined}
        placeholder={t('nav.searchPlaceholder')}
        aria-label={t('nav.search')}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <kbd aria-hidden="true">/</kbd>
      {showPanel && (
        // Mouse down must not blur the input before the click is handled.
        <div className="search-panel" onMouseDown={(e) => e.preventDefault()}>
          {project && (
            <label className="inline small search-scope">
              <input
                type="checkbox"
                checked={allProjects}
                onChange={(e) => setAllProjects(e.target.checked)}
              />
              {t('search.allProjects')}
            </label>
          )}
          {!isSearchable(q) && <p className="muted small">{t('search.minLength')}</p>}
          {isSearchable(q) && result.isFetching && !result.data && <Loading />}
          <ErrorBox error={result.error} />
          {isSearchable(q) && result.data && flat.length === 0 && (
            <p className="muted small">{t('search.none', { q: debounced })}</p>
          )}
          <div id={listId} role="listbox" aria-label={t('search.results')}>
            {groups.map((g) => (
              <div key={g.type} role="group" aria-labelledby={`${listId}-${g.type}`}>
                <div className="search-group" id={`${listId}-${g.type}`} role="presentation">
                  {g.type === 'goto'
                    ? t('search.group.goto')
                    : `${t(`search.group.${g.type}` as const)} (${g.hits.length})`}
                </div>
                {g.hits.map((h) => {
                  const i = flat.indexOf(h);
                  const path = pathOf(h);
                  return (
                    <div
                      key={`${h.project ?? h.catalog ?? ''}:${h.type}:${h.key}`}
                      id={optionId(i)}
                      role="option"
                      aria-selected={i === active}
                      aria-disabled={!path}
                      className={`search-hit${i === active ? ' active' : ''}`}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(h)}
                    >
                      {g.type === 'goto' ? (
                        <div className="search-goto">
                          <strong>{t('search.goto', { key: h.key })}</strong>{' '}
                          <RefChip
                            project={h.project ?? scope ?? ''}
                            refKey={h.key}
                            title={h.title}
                            noLink
                            peek={false}
                          />
                          {h.project && h.project !== project && (
                            <span className="badge">{h.project}</span>
                          )}
                        </div>
                      ) : (
                        <div>
                          <code>{h.key}</code> {h.title}
                          {h.type === 'control' && h.catalog && (
                            <span className="badge">
                              {h.catalog}
                              {h.revision != null && ` r${h.revision}`}
                            </span>
                          )}
                          {h.project && h.project !== project && (
                            <span className="badge">{h.project}</span>
                          )}
                        </div>
                      )}
                      {g.type !== 'goto' && h.snippet && (
                        <div className="muted small snippet">
                          {snippetParts(h.snippet).map((p, j) =>
                            p.mark ? <mark key={j}>{p.text}</mark> : <span key={j}>{p.text}</span>,
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {flat.length > 0 && <p className="muted small search-help">{t('search.help')}</p>}
        </div>
      )}
    </div>
  );
});
