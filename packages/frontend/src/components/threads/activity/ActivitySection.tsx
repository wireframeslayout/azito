import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, LoadingState, Notice, Spinner } from '../../ui';
import { Icon } from '../../ui/Icon';
import { useCollapsed, type SectionName } from './collapsedStorage';

/** Nothing is drawn for an answer that comes within this. */
export const LOADING_DELAY_MS = 300;

function useDelayed(on: boolean): boolean {
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setPassed(true), LOADING_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setPassed(false);
    };
  }, [on]);
  return on && passed;
}

interface ActivitySectionProps {
  name: SectionName;
  title: string;
  /** Null until something was read. */
  count: ReactNode;
  /** What is shown is being read again. */
  refreshing?: boolean;
  /** Nothing was read yet. */
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  /** What is said when there is nothing; null while there is something. */
  emptyText: string | null;
  children: ReactNode;
}

export default function ActivitySection({ name, title, count, refreshing, loading, error, onRetry, emptyText, children }: ActivitySectionProps) {
  const { t } = useTranslation('workspace');
  const [collapsed, toggle] = useCollapsed(name);
  const slow = useDelayed(loading && !error);
  // The popover and the pinned tab of one thread may be on the page together.
  const id = useId();
  return (
    <section className="activity-section" aria-labelledby={id} data-section={name} data-loading={(loading && !error) || undefined}>
      <h4 className="activity-heading">
        <button type="button" id={id} className="activity-toggle row-hover" aria-expanded={!collapsed} aria-controls={`${id}-body`} onClick={toggle}>
          <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={14} />
          <span className="activity-toggle-title">{title}</span>
          {count !== null && <span className="activity-count">{count}</span>}
          {refreshing && (
            <>
              <Spinner size={11} />
              <span className="sr-only">{t('threadActivity.refreshing')}</span>
            </>
          )}
        </button>
      </h4>
      <div id={`${id}-body`} className="activity-body" hidden={collapsed}>
        {slow && <LoadingState />}
        {emptyText !== null && !loading && !error ? <p className="activity-empty">{emptyText}</p> : children}
        {/* After what was read before, so that nothing moves. */}
        {error && (
          <Notice tone="danger" role="alert" sub={error} action={<Button size="sm" onClick={onRetry}>{t('threadActivity.retry')}</Button>}>
            {t('threadActivity.loadFailed')}
          </Notice>
        )}
      </div>
    </section>
  );
}
