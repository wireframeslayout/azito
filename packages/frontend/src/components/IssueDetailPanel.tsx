import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiAt } from '../api/contractClient';
import { isWebUrl } from './threads/references/referenceKinds';
import { timeAgo } from '../utils/time';
import MarkdownRenderer from './MarkdownRenderer';
import { Button, LoadingState, Notice } from './ui';
import { failureOf } from '../lib/failureReason';

interface RemoteIssue { number: number; title: string; body: string | null; state: string; labels: { name: string; color: string }[]; user: { login: string; avatarUrl: string }; createdAt: string; updatedAt: string; htmlUrl: string; }

export default function IssueDetailPanel({
  projectId, repoId, owner, repo, issueNumber, onImportAsTask, onBackToList, linkedTask, onOpenTask,
  onStartThread, onViewThread, refreshKey,
}: {
  projectId: number;
  repoId: number;
  owner: string;
  repo: string;
  issueNumber: number;
  onImportAsTask?: (issue: RemoteIssue) => void;
  onStartThread?: (issue: RemoteIssue) => void;
  /** Absent where a thread cannot be opened: the threads of the issue are then not asked for. */
  onViewThread?: (thread: { id: number; title: string }) => void;
  /** A new value reads the issue and its threads again, keeping what is shown. */
  refreshKey?: number;
  onBackToList?: () => void;
  linkedTask?: { id: number; title: string } | null;
  onOpenTask?: (taskId: number, title: string) => void;
}) {
  const { t } = useTranslation(['git', 'common']);
  const [issue, setIssue] = useState<RemoteIssue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [linkedThreads, setLinkedThreads] = useState<Array<{ id: number; title: string; archived: boolean }>>([]);
  const request = useRef(0);
  const [retry, setRetry] = useState(0);

  /** The issue that has been read: reading it again leaves it on the screen. */
  const shownIssue = useRef('');
  useEffect(() => {
    const id = ++request.current;
    const asked = `${projectId}:${repoId}:${issueNumber}`;
    const again = shownIssue.current === asked;
    if (!again) setLoading(true);
    setError(null);
    callApiAt('GET /api/projects/:id/remote-issues/:number', `/projects/${projectId}/remote-issues/${issueNumber}?repo_id=${repoId}`)
      .then(async (next) => { const failure = await failureOf(Promise.resolve(next)); if (failure) throw new Error(failure); return next; })
      .then((next) => {
        if (id !== request.current) return;
        shownIssue.current = asked;
        setIssue(next);
      })
      .catch((err: Error) => {
        if (id !== request.current) return;
        setError(err.message);
        if (!again) setIssue(null);
      })
      .finally(() => { if (id === request.current) setLoading(false); });
  }, [projectId, repoId, issueNumber, retry, refreshKey]);

  const lookupUrl = onViewThread ? issue?.htmlUrl : undefined;
  useEffect(() => { setLinkedThreads([]); }, [lookupUrl]);
  useEffect(() => {
    if (!lookupUrl) return;
    let active = true;
    // A lookup that fails only leaves the buttons out.
    callApiAt('GET /api/threads/by-issue', `/threads/by-issue?url=${encodeURIComponent(lookupUrl)}`)
      .then(async (response) => {
        const failure = await failureOf(Promise.resolve(response));
        if (active) setLinkedThreads(failure ? [] : response.threads);
      })
      .catch(() => { if (active) setLinkedThreads([]); });
    return () => { active = false; };
  }, [lookupUrl, refreshKey]);

  // In every state: where the list is hidden behind the issue, this is the way back.
  const back = onBackToList && (
    <button data-issue-back onClick={onBackToList} title={t('issues.backToList')}
      style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', color: 'var(--text-dim)', cursor: 'pointer', padding: '4px 10px', fontSize: 'var(--font-md)', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, alignSelf: 'flex-start' }}>
      &larr; {t('issues.title')}
    </button>
  );
  const failed = error !== null && (
    <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => setRetry((value) => value + 1)}>{t('common:actions.retry')}</Button>}>{t('issues.loadFailed', { error })}</Notice>
  );
  const shown = loading ? null : issue;
  // One tree for every state, so that the button that has the keyboard is not made anew when the issue arrives.
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>
      {/* Header */}
      <div style={{ padding: '12px 24px', borderBottom: '1px solid var(--border)', background: 'var(--bg-card)', flexShrink: 0, display: back || shown ? undefined : 'none' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: shown ? 8 : 0, flexWrap: 'wrap' }}>
          {back}
          {shown && <>
          <span style={{ fontSize: 'var(--font-lg)', fontWeight: 600, color: 'var(--text-dim)' }}>#{shown.number}</span>
          <span style={{ fontSize: 'var(--font-lg)', fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{shown.title}</span>
          <span className={shown.state === 'open' ? 'raised-surface' : undefined} style={{
            padding: '3px 10px', borderRadius: 'var(--radius-lg)', fontSize: 'var(--font-sm)', fontWeight: 500,
            background: shown.state === 'open' ? 'var(--success-a15)' : 'rgba(163,113,247,0.15)',
            color: shown.state === 'open' ? 'var(--success)' : 'var(--purple, #a371f7)',
          }}>{shown.state === 'open' || shown.state === 'closed' ? t(`issues.${shown.state}`) : shown.state}</span>
          </>}
        </div>
        {shown && <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 'var(--font-md)', color: 'var(--text-dim)', flexWrap: 'wrap' }}>
          <span>{owner}/{repo}</span>
          <span>{shown.user.login}</span>
          <span>{timeAgo(shown.createdAt)}</span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {isWebUrl(shown.htmlUrl) && <a href={shown.htmlUrl} target="_blank" rel="noopener noreferrer"
              style={{ padding: '4px 12px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', color: 'var(--text-dim)', fontSize: 'var(--font-sm)', textDecoration: 'none', cursor: 'pointer' }}>
              {t('issues.openOnGitHub')}
            </a>}
            {onStartThread && (
              <button onClick={() => onStartThread(shown)} className="raised-surface"
                style={{ padding: '4px 12px', background: 'var(--accent)', border: 'none', borderRadius: 'var(--radius-sm)', color: 'var(--text-on-accent, #fff)', fontSize: 'var(--font-sm)', fontWeight: 500, cursor: 'pointer' }}>
                {t('issues.startThread')}
              </button>
            )}
            {linkedTask && onOpenTask ? (
              <button className="raised-surface" onClick={() => onOpenTask(linkedTask.id, linkedTask.title)}
                style={{ padding: '4px 12px', background: 'var(--accent-a15)', border: '1px solid var(--accent)', borderRadius: 'var(--radius-sm)', color: 'var(--accent)', fontSize: 'var(--font-sm)', fontWeight: 500, cursor: 'pointer' }}>
                {t('issues.viewTask')}
              </button>
            ) : onImportAsTask ? (
              <button onClick={() => onImportAsTask(shown)}
                style={{ padding: '4px 12px', background: 'var(--accent)', border: 'none', borderRadius: 'var(--radius-sm)', color: '#fff' /* lint-allow: hex - white text on solid accent fill; no on-color token yet */, fontSize: 'var(--font-sm)', fontWeight: 500, cursor: 'pointer' }}>
                {t('issues.createTaskFull')}
              </button>
            ) : null}
          </div>
        </div>
        {/* A row of their own: they arrive later, and must not move what is already there to be pressed. */}
        {onViewThread && linkedThreads.length > 0 && (
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 'var(--space-2)' }}>
            {linkedThreads.map((thread) => (
              <Button key={thread.id} type="button" size="sm" onClick={() => onViewThread(thread)}>
                {t('issues.viewThread', { title: thread.title || `#${thread.id}` })}{thread.archived ? ` · ${t('issues.archivedThread')}` : ''}
              </Button>
            ))}
          </div>
        )}
        </>}
      </div>

      {!shown ? (
        <div style={{ padding: 'var(--space-4)' }}>{loading ? <LoadingState message={t('issues.loading', { number: issueNumber })} /> : failed}</div>
      ) : <>
      {/* Labels */}
      {shown.labels.length > 0 && (
        <div style={{ padding: '10px 24px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {shown.labels.map((l) => (
            <span key={l.name} style={{ padding: '2px 8px', borderRadius: 'var(--radius-md)', fontSize: 'var(--font-sm)', background: l.color ? `#${l.color}20` : 'var(--bg-card)', color: l.color ? `#${l.color}` : 'var(--text-dim)', border: `1px solid ${l.color ? `#${l.color}40` : 'var(--border)'}` }}>{l.name}</span>
          ))}
        </div>
      )}

      {failed && <div style={{ padding: 'var(--space-3) var(--space-4) 0' }}>{failed}</div>}

      {/* Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 24 }}>
        {shown.body ? (
          <MarkdownRenderer content={shown.body} />
        ) : (
          <div style={{ color: 'var(--text-dim)', fontStyle: 'italic', fontSize: 'var(--font-base)' }}>{t('common:states.noDescription')}</div>
        )}
      </div>
      </>}
    </div>
  );
}
