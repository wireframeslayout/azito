import { windowKey } from '@azito/shared';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useHotkey } from '../../hooks/useHotkeys';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { useFreshWorkspaceCatalog } from '../../hooks/useFreshWorkspaceCatalog';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { useRecentTasks } from '../../hooks/useRecentTasks';
import { useProjectRail } from '../../hooks/useProjectRail';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useVirtualKeyboard } from '../../hooks/useVirtualKeyboard';
import { useActiveWindowRows } from '../../hooks/useActiveWindowRows';
import { useSearchServerStatus } from '../../hooks/useSearchServerStatus';
import { useSearchChats } from '../../hooks/useSearchChats';
import { buildWindowIndex } from '../../lib/windowDisplay';
import { recentItems } from '../../lib/globalSearch/recentItems';
import { buildSearchIndex, compareOwnMatch, searchIndex, type SearchItem, type SearchKind } from '../../lib/globalSearch/searchIndex';
import { paths } from '../../paths';
import { findSessionWindow } from '../../lib/windowMatch';
import type { Session } from '../../pages/workspace/types';
import { SearchMoreRow, SearchResultRow } from './SearchResultRow';
import { Overlay } from '../ui/Overlay';
import { Icon } from '../ui/Icon';
import { Notice } from '../ui/Notice';
import { LoadingState } from '../ui/LoadingState';
import { EmptyState } from '../ui/EmptyState';
import { SearchResultList } from '../ui/SearchResultList';

const Context = createContext<((fallbackFocusTo?: HTMLElement | null) => void) | null>(null);
export function useOpenGlobalSearch(): (fallbackFocusTo?: HTMLElement | null) => void {
  const open = useContext(Context);
  if (!open) throw new Error('GlobalSearchProvider is required');
  return open;
}

type Category = 'all' | SearchKind;
const categories: Category[] = ['all', 'window', 'task', 'chat', 'project'];
/** Rows of each kind while all kinds are shown; the rest is one row away (`more`). */
const PER_KIND = 5;
const PER_KIND_RECENT: Record<SearchKind, number> = { window: 6, task: 4, chat: 3, project: 3 };
const MAX_ROWS = 50;

/** A row the arrow keys stop at: a result, or the one that shows all results of its kind. */
type Row = { type: 'item'; item: SearchItem } | { type: 'more'; kind: SearchKind; count: number };
const rowId = (row: Row): string => row.type === 'item' ? `search-${row.item.kind}-${row.item.id}` : `search-more-${row.kind}`;

export function GlobalSearchProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [fallbackFocusTo, setFallbackFocusTo] = useState<HTMLElement | null>(null);
  useHotkey({ action: 'search.open', scope: 'global', when: 'not-editable', handler: () => { setFallbackFocusTo(null); setOpen(true); } });
  return <Context.Provider value={fallback => { setFallbackFocusTo(fallback ?? null); setOpen(true); }}>{children}{open && <GlobalSearchPalette fallbackFocusTo={fallbackFocusTo} onClose={() => setOpen(false)} />}</Context.Provider>;
}

function resolveWindowStatus(item: SearchItem, unreachable: readonly string[], sessions: Record<string, Session[]>): 'sleeping' | 'offline' | undefined {
  const window = item.window;
  if (!window) return undefined;
  if (window.sleeping) return 'sleeping';
  if (unreachable.includes(window.serverName)) return 'offline';
  const listed = sessions[window.serverName];
  if (!listed) return undefined;
  const match = findSessionWindow(window, listed);
  return !match || match.session.stale ? 'offline' : undefined;
}

function GlobalSearchPalette({ onClose, fallbackFocusTo }: { onClose: () => void; fallbackFocusTo: HTMLElement | null }) {
  const { t } = useTranslation('navigation');
  const { allProjects, allTasks, loading, error, refresh } = useWorkspaceCatalog();
  useFreshWorkspaceCatalog();
  const { openTask, openTerminal, openChat } = useCrossProjectNavigation();
  const { openedAt } = useRecentTasks();
  const rail = useProjectRail();
  const { rows } = useActiveWindowRows({ windowById: buildWindowIndex(allProjects, allTasks, null), taskById: new Map(allTasks.map(task => [task.id, task])) });
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const keyboardVisible = useVirtualKeyboard();
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!isMobile) return;
    if (!viewport) { setViewportHeight(window.innerHeight); return; }
    const update = () => setViewportHeight(viewport.height);
    update(); viewport.addEventListener('resize', update); viewport.addEventListener('scroll', update);
    return () => { viewport.removeEventListener('resize', update); viewport.removeEventListener('scroll', update); };
  }, [isMobile, keyboardVisible]);
  const input = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category>('all');
  const [selected, setSelected] = useState(0);
  const windows = [...allProjects.flatMap(project => project.windows ?? []), ...allTasks.flatMap(task => task.windows ?? [])];
  const { sessions, failed, unreachable, retry } = useSearchServerStatus(windows);
  // Conversations are their own results; only windows are marked active here.
  const runningRows = rows.filter(row => row.status === 'running' && row.sessionId == null);
  const activeTargets = new Set(runningRows.map(row => windowKey(row.serverName, row.target)));
  const activeIds = new Set(runningRows.flatMap(row => row.windowId == null ? [] : [row.windowId]));
  for (const window of windows) {
    if (activeTargets.has(windowKey(window.serverName, window.tmuxTarget))) activeIds.add(window.id);
  }
  const chats = useSearchChats();
  const index = buildSearchIndex(allProjects, allTasks, openedAt, activeIds, sessions, chats);
  const matches = query.trim() ? searchIndex(index, query) : recentItems(index, rail.recentIds);
  const groups = categories.slice(1).map(kind => ({ kind: kind as SearchKind, items: matches.filter(item => item.kind === kind) }));
  // A kind whose best item the query names (number, name) goes above the others, so that Enter opens what was asked for.
  groups.sort((a, b) => compareOwnMatch(a.items[0], b.items[0], query));
  const isRecent = !query.trim();
  const shownGroups = category === 'all' && isRecent
    ? [{ key: 'recent', label: t('globalSearch.recent'), rows: [
        ...groups.flatMap(group => group.items.slice(0, PER_KIND_RECENT[group.kind])).map((item): Row => ({ type: 'item', item })),
        ...groups.filter(group => group.items.length > PER_KIND_RECENT[group.kind]).map((group): Row => ({ type: 'more', kind: group.kind, count: group.items.length })),
      ] }]
    : groups.filter(group => category === 'all' || group.kind === category).map(({ kind, items }) => {
        const limit = category === 'all' ? PER_KIND : MAX_ROWS;
        const rows: Row[] = items.slice(0, limit).map(item => ({ type: 'item', item }));
        if (category === 'all' && items.length > limit) rows.push({ type: 'more', kind, count: items.length });
        return { key: kind, label: t(`globalSearch.${kind}`), rows, hidden: category === 'all' ? 0 : Math.max(0, items.length - limit) };
      });
  const shown = shownGroups.flatMap(group => group.rows);
  const current = Math.min(selected, Math.max(0, shown.length - 1));
  const currentId = shown[current] ? rowId(shown[current]) : undefined;
  useEffect(() => { if (currentId) document.getElementById(currentId)?.scrollIntoView?.({ block: 'nearest' }); }, [currentId]);
  const choose = (item: SearchItem) => {
    if (item.kind === 'task') openTask(item.id);
    else if (item.kind === 'chat') { rail.touch(item.projectId); openChat(item.projectId, item.id, item.title); }
    else if (item.window) openTerminal({ serverName: item.window.serverName, target: item.window.tmuxTarget, windowId: item.id }, item.projectId);
    else { rail.touch(item.id); navigate(paths.workspace(item.id)); }
    onClose();
  };
  const changeCategory = (next: Category) => { setCategory(next); setSelected(0); };
  // The keys are handled on the input, so a click gives the focus back. Not on phones: that would raise the keyboard.
  const clickCategory = (next: Category) => { changeCategory(next); if (!isMobile) input.current?.focus(); };
  const openRow = (row: Row) => { if (row.type === 'item') choose(row.item); else clickCategory(row.kind); };
  return <Overlay open onClose={onClose} fallbackFocusTo={fallbackFocusTo} labelledBy="global-search-title" surface="solid" initialFocusRef={input} toggleAction="search.open" maxWidth={640} style={{ padding: 0, overflow: 'hidden', ...(isMobile && viewportHeight ? { height: viewportHeight, maxHeight: viewportHeight } : {}) }}>
    <div className="global-search" onKeyDown={event => {
      if (event.target !== input.current) return;
      // IME の変換中のキー（確定の Enter、候補移動の矢印・Tab）は入力の操作。Safari は確定の Enter を keyCode 229 で送る。
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === 'F6') { event.preventDefault(); closeButton.current?.focus(); }
      if (event.key === 'Tab') { event.preventDefault(); const i = categories.indexOf(category); changeCategory(categories[(i + (event.shiftKey ? categories.length - 1 : 1)) % categories.length]); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setSelected(shown.length ? (current + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length : 0); }
      if (event.key === 'Enter' && shown[current]) { event.preventDefault(); openRow(shown[current]); }
      if (event.key === 'Backspace' && category !== 'all' && !query) { event.preventDefault(); changeCategory('all'); }
    }}>
      <header className="global-search-header"><h2 id="global-search-title" className="sr-only">{t('globalSearch.title')}</h2><Icon name="search" size={16} />
        {category !== 'all' && <button type="button" className="global-search-filter" aria-label={t('globalSearch.clearCategory', { kind: t(`globalSearch.${category}`) })} onClick={() => clickCategory('all')}>
          {t(`globalSearch.${category}`)}<Icon name="close" size={14} />
        </button>}
        <input ref={input} role="combobox" aria-label={t('globalSearch.title')} aria-describedby="global-search-help" enterKeyHint="search" aria-expanded="true" aria-controls="global-search-results" aria-activedescendant={currentId} value={query} onChange={event => { setQuery(event.target.value); setSelected(0); }} placeholder={t('globalSearch.title')} />
        <span id="global-search-help" className="sr-only">{t('globalSearch.help')}</span>
        <button ref={closeButton} type="button" className={isMobile ? 'global-search-close' : 'global-search-close is-keyboard-only'} onClick={onClose}>{t('globalSearch.close')}</button>
      </header>
      {error && <Notice tone="danger" action={<button onClick={() => void refresh()}>{t('globalSearch.retry')}</button>}>{t('globalSearch.error')}</Notice>}
      {loading ? <LoadingState message={t('globalSearch.loading')} />
        : error && allProjects.length === 0 && allTasks.length === 0 ? null
        : shown.length === 0 ? <EmptyState title={query.trim() ? t('globalSearch.noResults', { query }) : t('globalSearch.empty')} /> : null}
      <SearchResultList id="global-search-results" label={t('globalSearch.results')} className="global-search-results" groupClassName="global-search-group" moreClassName="global-search-message"
        groups={shownGroups.map(group => ({ key: group.key, label: group.label, items: group.rows, more: 'hidden' in group && group.hidden > 0 ? t('globalSearch.moreHidden', { count: group.hidden }) : undefined }))}
        renderItem={row => {
          const position = shown.indexOf(row);
          const common = { id: rowId(row), selected: position === current, onSelect: () => setSelected(position), onOpen: () => openRow(row) };
          if (row.type === 'more') return <SearchMoreRow key={common.id} {...common} label={t(`globalSearch.showAll.${row.kind}`, { count: row.count })} />;
          const { item } = row;
          const activity = item.window ? runningRows.find(running => running.windowId === item.id || (running.serverName === item.window!.serverName && windowKey(running.serverName, running.target) === windowKey(item.window!.serverName, item.window!.tmuxTarget)))?.activityStatus : undefined;
          return <SearchResultRow key={common.id} {...common} item={item} query={query} activityStatus={activity} status={resolveWindowStatus(item, unreachable, sessions)} />;
        }} />
      {failed.length > 0 && <div role="status" className="global-search-offline"><Icon name="warning" size={14} /><span>{t('globalSearch.failed', { servers: failed.join(', ') })}</span><button type="button" onClick={retry}>{t('globalSearch.retry')}</button></div>}
      <div role="status" aria-live="polite" className="sr-only">{t('globalSearch.count', { count: category === 'all' ? matches.length : groups.find(group => group.kind === category)?.items.length ?? 0 })}</div>
    </div>
  </Overlay>;
}
