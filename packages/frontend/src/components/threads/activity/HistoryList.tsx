import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui';
import ActivityRow from './ActivityRow';
import { useActivityRows, type RowSpec } from './activityRows';
import ActivitySection from './ActivitySection';
import type { ActivityHost } from './threadActivityContext';
import { useActivityHistory } from './useActivityHistory';
import { useActivityNotices, useSectionReload } from './useThreadActivity';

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

/** Keeps the row that was on top of the reading place where it is when rows are put in front of it. */
function useKeptPlace(listRef: RefObject<HTMLDivElement | null>): void {
  const anchor = useRef<{ key: string; top: number } | null>(null);
  useLayoutEffect(() => {
    // On a phone the sheet scrolls, not the panel inside it.
    const scroller = listRef.current?.closest<HTMLElement>('.bottom-sheet') ?? listRef.current?.closest<HTMLElement>('.activity-panel');
    if (!scroller) return;
    const rows = () => [...listRef.current!.querySelectorAll<HTMLElement>('[data-row]')];
    const top = (row: HTMLElement) => row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const remember = () => {
      // At the very top nothing is being read further down: what is new shows there.
      const first = scroller.scrollTop > 0 ? rows().find((row) => top(row) >= 0) : undefined;
      anchor.current = first ? { key: first.dataset.row!, top: top(first) } : null;
    };
    const kept = anchor.current && rows().find((row) => row.dataset.row === anchor.current!.key);
    if (kept) scroller.scrollTop += top(kept) - anchor.current!.top;
    remember();
    scroller.addEventListener('scroll', remember);
    return () => scroller.removeEventListener('scroll', remember);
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
  const rows = useActivityRows(host, onOpened);
  const { t } = rows;
  const { i18n } = useTranslation();
  const { history, error, refresh, older, loadOlder } = useActivityHistory(host.threadId);
  const request = useSectionReload(isVisible, refresh, { poll: true });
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
      threadId={host.threadId}
      title={t('threadActivity.section.history')}
      count={history ? `${history.events.length}${history.next ? '+' : ''}` : null}
      loading={!history}
      error={error}
      onRetry={refresh}
      emptyText={history && history.events.length === 0 ? t('threadActivity.none') : null}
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
        <Button size="sm" variant="ghost" loading={older.loading} onClick={() => void loadOlder()}>{t('threadActivity.loadOlder')}</Button>
      )}
    </ActivitySection>
  );
}
