import type { ActivityTitleData } from '../../lib/windowDisplay';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { useAgentActivity } from '../../hooks/useAgentActivity';
import { useActiveWindowRows } from '../../hooks/useActiveWindowRows';
import { BrailleSpinner, BlockedDot, FinishedIndicator } from '../ui/WindowActivityIndicator';
import { formatRelativeTime } from '../../utils/time';
import { buildWindowTaskMap, lookupWindowTask } from '../../lib/windowTask';
import { selectTaskTerminal } from './TaskPanel';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { useOpenTerminalTarget } from '../../hooks/useTerminalTargetOpener';
import type { TerminalRef } from '../../lib/terminalRef';

const COLLAPSE_STORAGE_KEY = 'active-windows-collapsed';
const HEADER_HEIGHT = 36;

function loadUserCollapsed(storageKey: string): boolean {
  try {
    return localStorage.getItem(storageKey) === '1';
  } catch {
    return false;
  }
}

function saveUserCollapsed(storageKey: string, value: boolean): void {
  try {
    localStorage.setItem(storageKey, value ? '1' : '0');
  } catch {
    /* best-effort */
  }
}

export interface ActiveWindowsSectionProps {
  titleData: ActivityTitleData;
  connectPane: (refOrServerName: TerminalRef | string, targetOrProjectId?: string | number, projectId?: number) => void;
  openTask: (taskId: number, title: string, projectId?: number) => void;
  taskWindows: Array<{ serverName: string; tmuxTarget: string; taskId: number }>;
  /** Where the open / closed state is kept; a screen of its own gives its own. */
  collapseStorageKey?: string;
  /**
   * For a screen that asks before it opens a terminal or a task: called just before `connectPane` / `openTask` with
   * what marks a finished row as seen, to be called once the person says yes. Without it the row is marked at once.
   */
  holdSeen?: (markSeen: () => void) => void;
  /**
   * Under a list that keeps the whole of a phone: nothing at all without a row, no height of its own (what holds it gives
   * it), and what was folded stays folded when a window starts. It lists what is at work or waits for an answer; what has
   * ended is behind a row of its own, folded to begin with.
   */
  pinnedUnderList?: boolean;
}

export default function ActiveWindowsSection({ titleData, connectPane, openTask, taskWindows, collapseStorageKey = COLLAPSE_STORAGE_KEY, holdSeen, pinnedUnderList = false }: ActiveWindowsSectionProps) {
  const openTerminal = useOpenTerminalTarget(connectPane);
  const { openChat } = useCrossProjectNavigation();
  const { t } = useTranslation(['workspace', 'tasks']);
  const { dismissFinished, markFinishedSeen, clearSeenFinished, retention } = useAgentActivity();
  const { rows, totalCount: count, historyCount } = useActiveWindowRows(titleData);
  const windowTaskMap = useMemo(() => buildWindowTaskMap(taskWindows), [taskWindows]);

  const [userCollapsed, setUserCollapsed] = useState<boolean>(() => loadUserCollapsed(collapseStorageKey));
  const prevCountRef = useRef(count);

  useEffect(() => {
    if (!pinnedUnderList && prevCountRef.current === 0 && count > 0 && userCollapsed) {
      setUserCollapsed(false);
      saveUserCollapsed(collapseStorageKey, false);
    }
    prevCountRef.current = count;
  }, [count, userCollapsed, collapseStorageKey, pinnedUnderList]);

  /** Running rows come first. */
  const runningCount = rows.filter((row) => row.status === 'running').length;
  const endedCount = pinnedUnderList ? rows.length - runningCount : 0;
  const [endedShown, setEndedShown] = useState(false);
  const listed = endedCount > 0 && !endedShown ? rows.slice(0, runningCount) : rows;
  const headed = !pinnedUnderList || runningCount > 0;
  const headCount = pinnedUnderList ? runningCount : count;

  const collapsed = rows.length === 0 ? true : userCollapsed && headed;

  const handleToggle = () => {
    if (rows.length === 0) return;
    setUserCollapsed((prev) => {
      const next = !prev;
      saveUserCollapsed(collapseStorageKey, next);
      return next;
    });
  };

  if (pinnedUnderList && rows.length === 0) return null;

  const endedToggle = (
    <button type="button" className="aw-ended-toggle row-hover" aria-expanded={endedShown} onClick={() => setEndedShown(!endedShown)}>
      <Icon name={endedShown ? 'chevron-down' : 'chevron-right'} size={14} />
      <span>{t('activeWindows.ended', { count: endedCount })}</span>
      {rows.some((row) => row.status === 'finished' && row.seenAt == null) && <FinishedIndicator />}
    </button>
  );

  return (
    <div
      className={pinnedUnderList ? 'aw-pinned' : undefined}
      style={{
        // Under the phone's list what holds it gives it its half.
        maxHeight: collapsed || pinnedUnderList ? undefined : '50%',
        flexShrink: pinnedUnderList ? 1 : 0,
        minHeight: 0,
        boxShadow: '0 -1px 0 var(--hairline)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {headed && (
        <button
          type="button"
          onClick={handleToggle}
          aria-expanded={!collapsed}
          disabled={rows.length === 0}
          title={rows.length === 0 ? undefined : (collapsed ? t('activeWindows.expand') : t('activeWindows.minimize'))}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 12px',
            background: 'none',
            border: 'none',
            cursor: headCount === 0 ? 'default' : 'pointer',
            color: 'var(--text-dim)',
            fontSize: 'var(--font-xs)',
            fontWeight: 600,
            textTransform: 'uppercase',
            letterSpacing: 0.5,
            height: HEADER_HEIGHT,
            flexShrink: 0,
            width: '100%',
            textAlign: 'left',
          }}
        >
          <span aria-hidden="true" style={{ opacity: headCount === 0 ? 0.3 : 1, display: 'inline-flex' }}>
            <Icon name="chevron-right" size={14} rotate={collapsed ? 0 : 90} />
          </span>
          {headCount > 0 && (
            <span
              aria-hidden="true"
              style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)', flexShrink: 0 }}
            />
          )}
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('activeWindows.titleWithCount', { count: headCount })}
          </span>
        </button>
      )}

      {!collapsed && (
        <div style={{ minHeight: 0, overflowY: 'auto', padding: '0 var(--space-1) var(--space-2)' }}>
          {listed.map((row, index) => {
            const taskId = row.taskId ?? lookupWindowTask(windowTaskMap, row.serverName, row.target);
            const displayName = row.title;
            const isFinished = row.status === 'finished';
            const isBlocked = !isFinished && row.activityStatus === 'blocked';
            const isFailed = isFinished && row.chatMark === 'error';
            const stateLabel = row.chatMark && row.chatMark !== 'running' ? t(`chat:activity.${row.chatMark}`) : isBlocked ? t('activeWindows.planReview') : null;
            const markSeenIfFinished = () => {
              if (isFinished) markFinishedSeen(row.serverName, row.target, row.windowId, row.sessionId);
            };
            const handleRowOpen = () => {
              if (row.sessionId != null) {
                openChat(row.projectId!, row.sessionId, row.sessionTitle ?? null);
                markSeenIfFinished();
                return;
              }
              holdSeen?.(markSeenIfFinished);
              if (taskId != null) {
                selectTaskTerminal(taskId, { serverName: row.serverName, target: row.target });
                openTask(taskId, t('tasks:detail.taskRef', { id: taskId }), row.projectId);
              } else {
                openTerminal({ serverName: row.serverName, target: row.target, windowId: row.windowId }, row.projectId);
              }
              if (!holdSeen) markSeenIfFinished();
            };
            const historyStart = row.seenAt != null && (index === 0 || rows[index - 1].seenAt == null);
            return (
              <div key={row.key}>
              {endedCount > 0 && index === runningCount && endedToggle}
              {historyStart && <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', padding: 'var(--space-1) var(--space-2)', color: 'var(--text-dim)', fontSize: 'var(--font-xs)' }}><Icon name="history" size={14} /><span style={{ flex: 1 }}>{t('activeWindows.history', { count: historyCount, max: retention.maxCount })}</span><IconButton size="sm" type="button" title={t('activeWindows.clearHistory')} aria-label={t('activeWindows.clearHistory')} onClick={clearSeenFinished}><Icon name="trash" size={14} /></IconButton></div>}
              <div
                className={[`row-hover aw-history-row${!isFinished && !isBlocked ? ' aw-row-working' : ''}`, isBlocked ? 'raised-surface' : undefined].filter(Boolean).join(' ')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  padding: 'var(--space-2)',
                  borderRadius: 'var(--radius-sm)',
                  background: isBlocked ? 'var(--warning-a08)' : undefined,
                }}
              >
                {isFinished ? (row.seenAt != null ? <Icon name="check" size={14} style={{ color: 'var(--text-dim)' }} /> : isFailed ? <BlockedDot /> : <FinishedIndicator />) : isBlocked ? <BlockedDot /> : <BrailleSpinner />}
                <button
                  type="button"
                  onClick={handleRowOpen}
                  title={stateLabel ? `${displayName} (${stateLabel})` : isFinished ? `${displayName} (${t('activeWindows.done')})` : displayName}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    background: 'none',
                    border: 'none',
                    color: row.seenAt != null ? 'var(--text-dim)' : 'var(--text)',
                    textAlign: 'left',
                    cursor: 'pointer',
                    fontSize: 'var(--font-md)',
                    padding: 0,
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ flex: 1, overflow: 'hidden', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {row.sessionId != null && <Icon name="transcript" size={14} style={{ flexShrink: 0, color: 'var(--text-dim)' }} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {displayName}
                      </span>
                    </div>
                  </div>
                </button>
                {isFinished && row.seenAt == null && <span style={{ fontSize: 'var(--font-2xs)', color: isFailed ? 'var(--danger)' : 'var(--success)', background: 'var(--bg)', borderRadius: 'var(--radius-sm)', padding: '0 var(--space-1)', flexShrink: 0, whiteSpace: 'nowrap' }}>{isFailed ? stateLabel : t('activeWindows.done')}{row.finishedAt != null && ` · ${formatRelativeTime(row.finishedAt)}`}</span>}
                {!isFinished && stateLabel && !isBlocked && <span style={{ fontSize: 'var(--font-2xs)', color: 'var(--text-dim)', flexShrink: 0, whiteSpace: 'nowrap' }}>{stateLabel}</span>}
                {isBlocked && (
                  <span
                    className="raised-surface"
                    style={{
                      fontSize: 'var(--font-2xs)', color: 'var(--warning)', background: 'var(--warning-a15)',
                      borderRadius: 'var(--radius-sm)', padding: '0 var(--space-1)', flexShrink: 0,
                    }}
                  >
                    {stateLabel}
                  </span>
                )}
                {taskId != null && (
                  <span
                    style={{
                      fontSize: 'var(--font-2xs)', color: 'var(--text-dim)', background: 'var(--bg)',
                      borderRadius: 'var(--radius-sm)', padding: '0 var(--space-1)', flexShrink: 0,
                    }}
                  >
                    #{taskId}
                  </span>
                )}
                {isFinished && row.seenAt != null && <span className="aw-history-action"><span className="aw-history-time" style={{ fontSize: 'var(--font-2xs)', color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>{row.finishedAt != null && formatRelativeTime(row.finishedAt)}</span><IconButton size="sm" style={{ marginBlock: 'calc(-1 * var(--space-1))' }} className="icon-btn aw-history-delete" type="button" aria-label={t('activeWindows.deleteHistory')} onClick={() => dismissFinished(row.serverName, row.target, row.windowId, row.sessionId)}><Icon name="close" size={14} /></IconButton></span>}
              </div>
              </div>
            );
          })}
          {endedCount > 0 && !endedShown && endedToggle}
        </div>
      )}
    </div>
  );
}
