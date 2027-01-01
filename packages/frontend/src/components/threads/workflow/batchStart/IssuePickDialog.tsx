import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteResponse } from '@azito/contract';
import { callApiWithStatus, callApiWithStatusAt, contractPathAt } from '../../../../api/contractClient';
import { useHeldStill } from '../../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../../hooks/useKeptPlaces';
import { useLoaded } from '../../../../hooks/useLoaded';
import { pressValue, usePressGuard } from '../../../../hooks/usePressGuard';
import { OWN_GUARD } from '../../../../hooks/usePressedTarget';
import { isSupportedProvider } from '../../../../lib/gitProvider';
import { refusalOf } from '../../../chat/sessionErrors';
import Modal from '../../../Modal';
import { Button, FilterField, FormSelect, LoadingState, Notice, VisibleText } from '../../../ui';
import { problemText } from '../problemText';
import { useRemoteIssues, type RemoteIssue } from './useRemoteIssues';

const SEARCH_DELAY_MS = 300;
/** After this an adding without an answer is said to have none, so that the screen can be closed again. */
const ADD_TIMEOUT_MS = 30_000;

/** What became of adding one issue. `unanswered`: it may have been added; adding it again makes no second. */
type Added =
  | { kind: 'added' | 'there'; threadId: number }
  | { kind: 'archived'; threadId: number }
  | { kind: 'failed'; reason: string }
  | { kind: 'unanswered' };

interface IssuePickDialogProps {
  threadId: number;
  projectId: number;
  /** A sub-thread that is there for an issue now; `reused`: it was there before. */
  onAdded: (threadId: number, reused: boolean) => void;
  onOpenThread: (threadId: number, title: string) => void;
  onClose: () => void;
}

/** Issues of the project's repositories, chosen several at a time and made into sub-threads. */
export default function IssuePickDialog({ threadId, projectId, onAdded, onOpenThread, onClose }: IssuePickDialogProps) {
  const { t } = useTranslation('workspace');
  const project = useLoaded<RouteResponse<'GET /api/projects/:id'>>(`project:${projectId}`,
    () => callApiWithStatusAt('GET /api/projects/:id', contractPathAt('GET /api/projects/:id', `/projects/${projectId}`)));
  const repositories = project.data?.repositories.filter((repo) => isSupportedProvider(repo.provider)) ?? null;
  const [repo, setRepo] = useState<number | null>(null);
  const repoId = repo ?? repositories?.[0]?.id ?? null;
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), typed.trim() === '' ? 0 : SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const read = useRemoteIssues(projectId, repoId, query);
  const [chosen, setChosen] = useState<ReadonlyMap<string, RemoteIssue>>(new Map());
  const [results, setResults] = useState<ReadonlyMap<string, Added>>(new Map());
  const [adding, setAdding] = useState(false);

  const { still, handlers: hold } = useHeldStill();
  const guard = usePressGuard(() => {});
  const [group] = useKeptPlaces(
    [{ id: 'issues', rows: read.issues.map((issue) => ({ key: issue.htmlUrl, issue, gone: false })) }], still, `${repoId}:${query}`,
  );

  // What was chosen is on the screen also while the list shows something else.
  const listed = new Set(group.rows.map((row) => row.key));
  const unlisted = [...chosen].filter(([url]) => !listed.has(url));

  const toggle = (issue: RemoteIssue, checked: boolean) => setChosen((held) => {
    const next = new Map(held);
    if (checked) next.set(issue.htmlUrl, issue);
    else next.delete(issue.htmlUrl);
    return next;
  });

  const addOne = async (issue: RemoteIssue): Promise<Added> => {
    try {
      const { status, body } = await callApiWithStatus('POST /api/threads/:id/subthreads/from-issue', {
        params: { id: String(threadId) }, body: { url: issue.htmlUrl, title: issue.title, body: issue.body },
      }, { signal: AbortSignal.timeout(ADD_TIMEOUT_MS) });
      if (status === 200) {
        const made = body as { threadId: number; created: boolean; archived: boolean };
        return { kind: made.archived ? 'archived' : made.created ? 'added' : 'there', threadId: made.threadId };
      }
      // A gateway's answer does not say what the hub did.
      if (status === 502 || status === 504) return { kind: 'unanswered' };
      const refusal = refusalOf(body);
      return { kind: 'failed', reason: problemText(t, refusal?.code) ?? refusal?.error ?? `HTTP ${status}` };
    } catch {
      return { kind: 'unanswered' };
    }
  };

  const resultOf = (issue: RemoteIssue) => {
    const url = issue.htmlUrl;
    const result = results.get(url);
    if (!result) return null;
    return (
      <>
        <p className={result.kind === 'failed' || result.kind === 'unanswered' ? 'batch-problem' : 'workflow-meta'} role="status">
          {result.kind === 'failed' ? <VisibleText text={result.reason} /> : t(`workflow.batchStart.issues.${result.kind}`)}
        </p>
        {result.kind === 'archived' && (
          <Button size="sm" data-press={pressValue('open', url)} onClick={() => onOpenThread(result.threadId, issue.title)}>
            {t('workflow.batchStart.open')}
          </Button>
        )}
      </>
    );
  };

  // One after the other, so that what was made is known as far as it got.
  const add = async () => {
    setAdding(true);
    let all = true;
    for (const [url, issue] of chosen) {
      const result = await addOne(issue);
      setResults((held) => new Map(held).set(url, result));
      if (result.kind === 'added' || result.kind === 'there') {
        onAdded(result.threadId, result.kind === 'there');
        setChosen((held) => { const next = new Map(held); next.delete(url); return next; });
      } else {
        all = false;
      }
    }
    setAdding(false);
    if (all) onClose();
  };

  return (
    <Modal
      title={t('workflow.batchStart.issues.title')}
      open
      onClose={onClose}
      busy={adding}
      maxWidth={560}
      actions={(
        <Button variant="primary" onClick={() => void add()} loading={adding} disabled={chosen.size === 0}>
          {t('workflow.batchStart.issues.add', { count: chosen.size })}
        </Button>
      )}
    >
      <div className="batch-issues">
        <p className="workflow-meta">{t('workflow.batchStart.kept')}</p>
        {project.error && (
          <Notice tone="danger" role="alert" sub={project.error.error} action={<Button size="sm" onClick={() => project.refresh()}>{t('workflow.retry')}</Button>}>
            {t('workflow.loadFailed')}
          </Notice>
        )}
        {repositories?.length === 0 && <Notice tone="info">{t('workflow.batchStart.issues.noRepository')}</Notice>}
        {repositories && repositories.length > 1 && (
          <FormSelect aria-label={t('workflow.batchStart.issues.repository')} value={repoId ?? ''} disabled={adding}
            onChange={(event) => setRepo(Number(event.target.value))}
          >
            {repositories.map((each) => <option key={each.id} value={each.id}>{each.name || `${each.owner}/${each.repoName}`}</option>)}
          </FormSelect>
        )}
        {repoId !== null && <FilterField label={t('workflow.batchStart.issues.search')} value={typed} onChange={setTyped} />}
        {unlisted.length > 0 && (
          <ul className="batch-issue-list" aria-label={t('workflow.batchStart.issues.chosen')}>
            {unlisted.map(([url, issue]) => (
              <li key={url} className="batch-issue">
                <label>
                  <input type="checkbox" checked disabled={adding} onChange={() => toggle(issue, false)} />
                  <span className="batch-issue-title"><span className="workflow-meta">#{issue.number}</span> <VisibleText text={issue.title} /></span>
                </label>
                {resultOf(issue)}
              </li>
            ))}
          </ul>
        )}
        {repoId !== null && (
          <ul className="batch-issue-list" {...{ [OWN_GUARD]: true }} {...hold}
            onPointerDownCapture={(event) => { hold.onPointerDownCapture(); guard.handlers.onPointerDownCapture(event); }}
            onPointerCancelCapture={guard.handlers.onPointerCancelCapture} onKeyDownCapture={guard.handlers.onKeyDownCapture}
            onClickCapture={guard.handlers.onClickCapture}
          >
            {group.rows.map(({ key, issue, gone }) => {
              return (
                <li key={key} className="batch-issue">
                  <label data-press={pressValue('issue', key)}>
                    <input type="checkbox" checked={chosen.has(key)} disabled={adding || gone}
                      onChange={(event) => toggle(issue, event.target.checked)} />
                    <span className="batch-issue-title">
                      <span className="workflow-meta">#{issue.number}</span> <VisibleText text={issue.title} />
                    </span>
                  </label>
                  {resultOf(issue)}
                </li>
              );
            })}
          </ul>
        )}
        {repoId !== null && read.loading && <LoadingState />}
        {read.error && (
          <Notice tone="danger" role="alert" sub={read.error} action={<Button size="sm" onClick={read.retry}>{t('workflow.retry')}</Button>}>
            {t('workflow.batchStart.issues.loadFailed')}
          </Notice>
        )}
        {repoId !== null && !read.loading && !read.error && !read.hasMore && read.issues.length === 0 && (
          <p className="workflow-meta">{t('workflow.batchStart.issues.none')}</p>
        )}
        {read.hasMore && <Button size="sm" onClick={read.more}>{t('workflow.batchStart.issues.more')}</Button>}
      </div>
    </Modal>
  );
}
