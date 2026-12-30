import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui';
import ActivityRow from './ActivityRow';
import { useActivityRows, type RowSpec } from './activityRows';
import ActivitySection from './ActivitySection';
import type { ActivityHost } from './threadActivityContext';
import { useActivityHistory } from './useActivityHistory';
import { useSteadyRows } from './steadyRows';
import { useActivityNotices } from './useThreadActivity';

const SHOWN = 5;

function byDay(rows: RowSpec[], language: string): Array<{ day: string; rows: RowSpec[] }> {
  const format = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' });
  const days: Array<{ day: string; rows: RowSpec[] }> = [];
  for (const row of rows) {
    const day = format.format(new Date(row.at));
    if (days.at(-1)?.day === day) days.at(-1)!.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  return days;
}

/**
 * Keeps the row being read where it is on screen when something above it grows or shrinks: rows put in front of it, or a
 * section before the history. Its place is kept within what scrolls, so scrolling does not count as a move.
 */
function useKeptPlace(listRef: RefObject<HTMLDivElement | null>): void {
  const anchor = useRef<{ key: string; place: number } | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const panel = list?.closest<HTMLElement>('.activity-panel');
    if (!list || !panel) return;
    // On a phone the sheet scrolls, not the panel inside it.
    const scroller = list.closest<HTMLElement>('.bottom-sheet') ?? panel;
    const rows = () => [...list.querySelectorAll<HTMLElement>('[data-row]')];
    const edge = () => scroller.getBoundingClientRect().top;
    const placeOf = (row: HTMLElement) => row.getBoundingClientRect().top - edge() + scroller.scrollTop;
    const remember = () => {
      // While the start of the list is in view, what is new shows there.
      const first = list.getBoundingClientRect().top < edge() ? rows().find((row) => row.getBoundingClientRect().top >= edge()) : undefined;
      anchor.current = first ? { key: first.dataset.row!, place: placeOf(first) } : null;
    };
    const keep = () => {
      const kept = anchor.current && rows().find((row) => row.dataset.row === anchor.current!.key);
      if (kept) scroller.scrollTop += placeOf(kept) - anchor.current!.place;
      remember();
    };
    keep();
    // The sections before this one are drawn anew without this list being.
    const observer = new MutationObserver(keep);
    observer.observe(panel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    scroller.addEventListener('scroll', remember);
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', remember);
    };
  });
}

interface HistoryListProps {
  host: ActivityHost;
  isVisible: boolean;
  onOpened: () => void;
  /** All of it by days, with the older pages; otherwise the newest few. */
  full: boolean;
  onShowAll: () => void;
}

export default function HistoryList({ host, isVisible, onOpened, full, onShowAll }: HistoryListProps) {
  const rows = useActivityRows(host, onOpened, isVisible);
  const { t } = rows;
  const { i18n } = useTranslation();
  const { history: latest, error, refresh, request, older, loadOlder } = useActivityHistory(host.threadId, isVisible);
  const { shown: history, release } = useSteadyRows(latest);
  useActivityNotices(host, ['references', 'note', 'thread', 'action', 'task', 'conversation'], request);
  const listRef = useRef<HTMLDivElement>(null);
  useKeptPlace(listRef);
  const specs = (history?.events ?? []).map(rows.history).filter((row) => row !== null);
  const list = (entries: RowSpec[]) => (
    <ul className="activity-list">
      {entries.map((row) => <ActivityRow key={row.key} row={row} anchor={row.key} />)}
    </ul>
  );
  return (
    <ActivitySection
      name="history"
      title={t('threadActivity.section.history')}
      count={history ? `${specs.length}${history.next ? '+' : ''}` : null}
      loading={!history}
      error={error}
      onRetry={() => { release(); refresh(); }}
      emptyText={history && specs.length === 0 && !history.next ? t('threadActivity.none') : null}
    >
      <div ref={listRef}>
        {full
          ? byDay(specs, i18n.language).map(({ day, rows: ofDay }) => (
            <div key={day}>
              <h5 className="activity-day">{day}</h5>
              {list(ofDay)}
            </div>
          ))
          : list(specs.slice(0, SHOWN))}
      </div>
      {!full && (specs.length > SHOWN || history?.next) && <Button size="sm" variant="ghost" onClick={onShowAll}>{t('threadActivity.showAll')}</Button>}
      {full && older.error && <p className="activity-empty" role="alert">{t('threadActivity.loadFailed')}: {older.error}</p>}
      {full && history?.next && (
        <Button size="sm" variant="ghost" loading={older.loading} onClick={() => { release(); void loadOlder(); }}>{t('threadActivity.loadOlder')}</Button>
      )}
    </ActivitySection>
  );
}
