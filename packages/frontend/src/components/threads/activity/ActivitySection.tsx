import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, LoadingState, Notice } from '../../ui';
import { Icon } from '../../ui/Icon';
import { useCollapsed, type SectionName } from './collapsedStorage';

/** Nothing is drawn for an answer that comes within this. */
export const LOADING_DELAY_MS = 300;

/** The id of a section's heading button: the pinned history is scrolled to by it. */
export const sectionHeadingId = (threadId: number, name: SectionName): string => `activity-${threadId}-${name}`;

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
  threadId: number;
  title: string;
  /** Null until something was read. */
  count: ReactNode;
  /** Nothing was read yet. */
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  /** What is said when there is nothing; null while there is something. */
  emptyText: string | null;
  children: ReactNode;
}

export default function ActivitySection({ name, threadId, title, count, loading, error, onRetry, emptyText, children }: ActivitySectionProps) {
  const { t } = useTranslation('workspace');
  const [collapsed, toggle] = useCollapsed(name);
  const slow = useDelayed(loading && !error);
  const id = sectionHeadingId(threadId, name);
  return (
    <section className="activity-section" aria-labelledby={id}>
      <h4 className="activity-heading">
        <button type="button" id={id} className="activity-toggle row-hover" aria-expanded={!collapsed} aria-controls={`${id}-body`} onClick={toggle}>
          <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={14} />
          <span className="activity-toggle-title">{title}</span>
          {count !== null && <span className="activity-count">{count}</span>}
        </button>
      </h4>
      <div id={`${id}-body`} className="activity-body" hidden={collapsed}>
        {slow && <LoadingState />}
        {error && (
          <Notice tone="danger" role="alert" sub={error} action={<Button size="sm" onClick={onRetry}>{t('threadActivity.retry')}</Button>}>
            {t('threadActivity.loadFailed')}
          </Notice>
        )}
        {emptyText !== null && !loading && !error ? <p className="activity-empty">{emptyText}</p> : children}
      </div>
    </section>
  );
}
