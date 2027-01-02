import { useRef, useState, type RefCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunPreview } from '@azito/contract';
import { useHeldStill } from '../../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../../hooks/useKeptPlaces';
import { pressValue, usePressGuard } from '../../../../hooks/usePressGuard';
import { OWN_GUARD } from '../../../../hooks/usePressedTarget';
import { Button, LoadingState, Notice, SegmentedToggle, VisibleText } from '../../../ui';
import SubthreadDialog from '../../SubthreadDialog';
import BatchItemCard from './BatchItemCard';
import IssuePickDialog from './IssuePickDialog';
import { MAX_ITEMS } from './batchModel';
import { outsideKey, type BatchTarget } from './useBatchTarget';
import './batch.css';

const PARALLEL = [1, 2, 3] as const;

interface BatchTargetsProps {
  threadId: number;
  projectId: number;
  batch: BatchTarget;
  /** The last preview of the chosen workflow, and whether it is of what is chosen now. */
  preview: WorkflowRunPreview | null;
  current: boolean;
  /** The sub-threads that are not as they were last shown. */
  marks: ReadonlySet<number>;
  headRef: (threadId: number) => RefCallback<HTMLParagraphElement>;
  onOpenThread: (threadId: number, title: string) => void;
}

/** What is shown stays as it is while something is pressed, so that the thing under the finger is not moved away. */
function useUnmoved<T>(value: T, pressed: boolean): T {
  const held = useRef(value);
  if (!pressed) held.current = value;
  return held.current;
}

/** The sub-threads of a `many` workflow: which, what each is to do, after which, and how many at once. */
export default function BatchTargets(props: BatchTargetsProps) {
  const { threadId, projectId, batch, marks, headRef, onOpenThread } = props;
  const { t } = useTranslation('workspace');
  const [adding, setAdding] = useState<'issues' | 'new' | null>(null);
  const { still, pressed, handlers: hold } = useHeldStill();
  const guard = usePressGuard(() => {});
  const preview = useUnmoved(props.preview, pressed);
  const candidates = useUnmoved(batch.candidates, pressed);
  const [group] = useKeptPlaces(
    [{ id: 'candidates', rows: (candidates ?? []).map((candidate) => ({ key: String(candidate.threadId), candidate, gone: false })) }],
    still, String(threadId),
  );
  const { items, maxParallel } = batch.selection;
  const titleOf = (id: number) => candidates?.find((each) => each.threadId === id)?.title ?? `#${id}`;
  const views = preview?.batch?.items ?? [];
  const toChoose = views.filter((view) => view.resume?.verdict === 'choose' && items.some((item) => item.threadId === view.threadId)).length;
  const shownParallel = maxParallel ?? preview?.batch?.maxParallel;
  const press = (action: string) => pressValue(action, 'targets');
  // The workflow's own name says nothing about one sub-thread; a batch before that is not over is said above the list.
  const problemsOf = (id: number) => preview?.problems
    .filter((problem) => problem.threadId === id && problem.code !== 'previous_batch_unsettled')
    .map(({ detail, ...problem }) => ({ ...problem, ...(detail !== preview.workflow?.name && { detail }) })) ?? [];

  const adders = (
    <div className="workflow-actions">
      <Button size="sm" data-press={press('issues')} onClick={() => setAdding('issues')}>{t('workflow.batchStart.fromIssues')}</Button>
      <Button size="sm" data-press={press('new')} onClick={() => setAdding('new')}>{t('thread.newSubthread')}</Button>
    </div>
  );

  return (
    <section className="batch-targets" aria-label={t('workflow.batchStart.title')}>
      <h3 className="batch-heading">
        {t('workflow.batchStart.title')}
        {items.length > 0 && <span className="workflow-meta">{t('workflow.batchStart.summary.countValue', { count: items.length })}</span>}
      </h3>
      {batch.error && (
        <Notice tone="danger" role="alert" sub={batch.error.error} action={<Button size="sm" onClick={batch.retry}>{t('workflow.retry')}</Button>}>
          {t('workflow.loadFailed')}
        </Notice>
      )}
      {!candidates && !batch.error && <LoadingState />}
      <div aria-live="polite">
        {batch.notice && (
          <Notice tone="info">
            <VisibleText text={batch.notice.kind === 'gone'
              ? t('workflow.batchStart.gone', { names: [batch.notice.threadId, ...batch.notice.others].map((id) => `#${id}`).join(', ') })
              : t('workflow.batchStart.unlinked', { name: titleOf(batch.notice.threadId), others: batch.notice.others.map(titleOf).join(', ') })}
            />
            {!!batch.notice.unlinked?.length && (
              <p className="workflow-meta"><VisibleText text={t('workflow.batchStart.goneUnlinked', { names: batch.notice.unlinked.map(titleOf).join(', ') })} /></p>
            )}
          </Notice>
        )}
      </div>
      {candidates?.length === 0 && <p className="workflow-meta">{t('workflow.batchStart.empty')}</p>}
      {candidates && adders}
      {candidates && <p className="workflow-meta">{t('workflow.batchStart.kept')}</p>}
      {items.length >= MAX_ITEMS && <p className="workflow-meta">{t('workflow.problem.items_too_many')}</p>}
      {toChoose > 0 && <p className="batch-problem" role="status">{t('workflow.batchStart.toChoose', { count: toChoose })}</p>}
      <ul className="batch-items" aria-busy={!props.current || undefined} {...{ [OWN_GUARD]: true }} {...hold}
        onPointerDownCapture={(event) => { hold.onPointerDownCapture(); guard.handlers.onPointerDownCapture(event); }}
        onPointerCancelCapture={guard.handlers.onPointerCancelCapture} onKeyDownCapture={guard.handlers.onKeyDownCapture}
        onClickCapture={guard.handlers.onClickCapture}
      >
        {group.rows.map(({ key, candidate, gone }) => {
          const id = candidate.threadId;
          const item = items.find((each) => each.threadId === id);
          const view = views.find((each) => each.threadId === id);
          const before = batch.previous.find((each) => each.threadId === id);
          return (
            <BatchItemCard
              key={key}
              candidate={candidate}
              gone={gone}
              item={item}
              items={items}
              view={view}
              problems={item ? problemsOf(id) : []}
              request={batch.textOf(id)}
              changed={marks.has(id)}
              textChanged={batch.unseenTexts.has(id)}
              onSeenText={() => batch.seeText(id)}
              read={view !== undefined && batch.read.get(id) === outsideKey(view)}
              headRef={headRef(id)}
              titleOf={titleOf}
              reused={batch.reused.has(id)}
              wasDone={before?.state === 'done'}
              writtenNotRun={view?.resume?.verdict === 'carry' && item?.request != null && item.request.trim() !== before?.request}
              onToggle={(chosen) => batch.toggle(id, chosen)}
              onRequest={(request) => batch.setRequest(id, request)}
              onAfter={(after) => batch.setAfter(id, after)}
              onPrevious={(choice) => batch.setPrevious(id, choice)}
              onRead={(checked) => batch.setRead(view!, checked)}
              onOpen={() => onOpenThread(id, candidate.title)}
            />
          );
        })}
      </ul>
      {items.length > 0 && shownParallel !== undefined && (
        <div className="batch-parallel">
          <span className="workflow-meta">{t('workflow.batchStart.summary.parallel')}</span>
          <SegmentedToggle
            ariaLabel={t('workflow.batchStart.summary.parallel')}
            value={String(shownParallel)}
            onChange={(value) => batch.setMaxParallel(Number(value))}
            options={PARALLEL.map((value) => ({ value: String(value), label: String(value) }))}
          />
        </div>
      )}
      {adding === 'issues' && (
        <IssuePickDialog threadId={threadId} projectId={projectId} onAdded={batch.add} onOpenThread={onOpenThread}
          onClose={() => setAdding(null)} />
      )}
      {adding === 'new' && (
        <SubthreadDialog parent={{ id: threadId, projectId }} lockProject onClose={() => setAdding(null)}
          onCreated={(made) => { setAdding(null); batch.add(made.id); }} />
      )}
    </section>
  );
}
