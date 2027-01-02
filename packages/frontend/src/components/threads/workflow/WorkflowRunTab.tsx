import { readPrOtherBase } from '@azito/shared';
import { useContext, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../../hooks/useAuthSelf';
import { pressValue, usePressGuard, type PressValue } from '../../../hooks/usePressGuard';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { hubTime } from '../../../lib/hubTime';
import QuoteCard from '../../actions/detail/QuoteCard';
import { useActionStore } from '../../actions/useWaitingItems';
import { useOpenActions } from '../../frame/next/useOpenActions';
import { Button, CopyableCommand, EmptyState, FormSelect, LoadingState, Notice, VisibleText } from '../../ui';
import { ThreadActivityContext, type ActivityHost } from '../activity/threadActivityContext';
import BatchRunEnd from './batch/BatchRunEnd';
import { countAtWork, countItems } from './batch/batchModel';
import RunSteps from './RunSteps';
import { useStopRun } from './useStopRun';
import { useWorkflowRun, useWorkflowRuns, type WorkflowRunSummary } from './useWorkflowRun';
import './workflow.css';

interface WorkflowRunTabProps {
  /** Absent: the newest. */
  runId?: number;
  isVisible: boolean;
  onSelectRun: (runId: number) => void;
}

/** A workflow run of the thread the tab is in: how far it is, and stopping it. */
export default function WorkflowRunTab(props: WorkflowRunTabProps) {
  const host = useContext(ThreadActivityContext);
  if (!host) throw new Error('A workflow tab outside a thread');
  // A tab not seen yet reads nothing.
  const [seen, setSeen] = useState(props.isVisible);
  if (props.isVisible && !seen) setSeen(true);
  // What is said above the rows comes and goes as the run moves: a press is done where it began, wherever that has gone.
  const pressed = usePressedTarget();
  return <div className="workflow-tab" {...pressed}>{seen && <Runs host={host} {...props} />}</div>;
}

function Runs({ host, runId, isVisible, onSelectRun }: WorkflowRunTabProps & { host: ActivityHost }) {
  const { t, i18n } = useTranslation('workspace');
  const { runs, error, refresh } = useWorkflowRuns(host, isVisible);
  const selectId = useId();
  const guard = usePressGuard(() => {});
  if (!runs) {
    return error
      ? <div role="alert"><EmptyState title={t('workflow.loadFailed')} description={error.error} action={<Button onClick={refresh}>{t('workflow.retry')}</Button>} /></div>
      : <LoadingState />;
  }
  // One just started may not be listed yet.
  const selected = runId ?? runs[0]?.id;
  if (selected === undefined) return <EmptyState title={t('workflow.run.none')} />;
  // The newest first; one not listed yet is not older than any.
  const newer = runs.findIndex((run) => run.id === selected) > 0 ? runs[0] : undefined;
  const name = (run: WorkflowRunSummary) => t('workflow.run.option', { number: run.number, date: new Date(hubTime(run.startedAt)).toLocaleString(i18n.language) });
  return (
    <>
      {runs.length > 1 && (
        <div className="workflow-runs">
          <label htmlFor={selectId}>{t('workflow.run.which')}</label>
          <FormSelect id={selectId} value={selected} onChange={(event) => onSelectRun(Number(event.target.value))}>
            {runs.map((run) => <option key={run.id} value={run.id}>{name(run)}</option>)}
          </FormSelect>
        </div>
      )}
      {newer && (
        <div {...guard.handlers}>
          <Notice tone="info" role="status" action={(
            // Another run may start under the finger: what is opened is what was offered as the press began.
            <Button size="sm" data-press={pressValue('newer', 'run', newer.id)} data-press-snapshot=""
              onClick={(event) => onSelectRun((JSON.parse(guard.valueAtPress(event.currentTarget)) as PressValue)[2] as number)}>
              {t('workflow.run.openNewer')}
            </Button>
          )}>
            {t('workflow.run.newer', { number: newer.number })}
          </Notice>
        </div>
      )}
      <Run key={selected} host={host} runId={selected} runs={runs} isVisible={isVisible} onSelectRun={onSelectRun} />
    </>
  );
}

/** The first run after this one that worked in its worktree. */
function resumedBy(runs: readonly WorkflowRunSummary[], runId: number, worktreePath: string | null): number | null {
  const own = runs.find((run) => run.id === runId);
  if (!own || worktreePath === null) return null;
  // The newest first.
  return runs.filter((run) => run.number > own.number && run.worktreePath === worktreePath).at(-1)?.id ?? null;
}

interface RunProps extends Pick<WorkflowRunTabProps, 'isVisible' | 'onSelectRun'> {
  host: ActivityHost;
  runId: number;
  runs: readonly WorkflowRunSummary[];
}

function Run({ host, runId, runs, isVisible, onSelectRun }: RunProps) {
  const { t } = useTranslation('workspace');
  const readOnly = useIsReadOnly();
  const store = useActionStore();
  const openActions = useOpenActions();
  const { data, error, refresh, request } = useWorkflowRun(host, runId, isVisible);
  const { waiting, failure, stop } = useStopRun(host.threadId, runId, request);
  const retry = <Button size="sm" onClick={refresh}>{t('workflow.retry')}</Button>;
  if (!data) {
    return error
      ? <div role="alert"><EmptyState title={t('workflow.loadFailed')} description={error.error} action={retry} /></div>
      : <LoadingState />;
  }
  const stopping = waiting || data.stopping;
  const projectId = host.detail.data?.projectId;
  const items = data.steps.flatMap((step) => step.items ?? []);
  // Every sub-thread that could move waits for the person.
  const counts = countItems(items, data.active);
  const asking = data.active && !stopping && counts.running === 0 ? counts.confirm : 0;
  // A pull request that was there already and goes elsewhere than was shown: said at the head, while and after.
  const otherBases = data.steps.flatMap((step) => step.partners)
    .flatMap(({ reasonParts }) => (reasonParts ?? []).flatMap(({ hub }) => (hub === null ? [] : readPrOtherBase(hub) ?? [])));
  // Not said to be over while a partner of it may still be at work.
  const atWork = data.active || stopping || data.unstopped;
  const outcome = stopping ? 'stopping' : data.unstopped ? 'unstopped' : data.active ? data.status : data.status === 'review' ? (data.nothingMerged ? 'nothing_merged' : 'finished') : data.stoppedByPerson ? 'stopped' : 'ended';
  return (
    <section className="workflow-run" aria-label={t('workflow.run.label', { number: data.number })}>
      <header className="workflow-run-head">
        <div className="workflow-run-title">
          <h3><VisibleText text={data.workflowLabel ?? t('workflow.run.label', { number: data.number })} oneLine /></h3>
          <p className="workflow-meta" role="status">
            {asking > 0 ? t('workflow.batch.asking', { count: asking }) : t(`workflow.outcome.${outcome}`, { defaultValue: data.status })}
          </p>
        </div>
        {!readOnly && atWork && (
          <Button size="sm" variant="danger" onClick={() => void stop(stopping, countAtWork(items))}>
            {t(stopping ? 'workflow.run.stopping' : 'workflow.run.stop')}
          </Button>
        )}
      </header>
      {error && <Notice tone="danger" role="alert" sub={error.error} action={retry}>{t('workflow.loadFailed')}</Notice>}
      {failure && <Notice tone="warning" role="alert"><VisibleText text={failure} /></Notice>}
      {data.unstopped && !failure && <Notice tone="warning">{t('workflow.problem.steps_still_running')}</Notice>}
      {data.held && <Notice tone="warning">{t('workflow.run.held')}</Notice>}
      {otherBases.map((other) => (
        <Notice key={other.number} tone="warning"><VisibleText text={t('workflow.run.prOtherBase', { ...other })} /></Notice>
      ))}
      {data.worktreePath !== null && (
        <div className="workflow-place">
          <p className="workflow-meta">
            <VisibleText text={t(atWork ? 'workflow.run.worktree' : 'workflow.run.worktreeLeft', { branch: data.branch })} />
          </p>
          <CopyableCommand command={data.worktreePath} />
        </div>
      )}
      {data.request !== null && <QuoteCard label={t('workflow.start.request')} content={data.request} />}
      {!atWork && items.length > 0 && (
        <BatchRunEnd host={host} run={data} resumedBy={resumedBy(runs, runId, data.worktreePath)} onSelectRun={onSelectRun} />
      )}
      <RunSteps
        steps={data.steps}
        active={data.active}
        onOpenChat={(sessionId) => host.open('chat', { projectId: projectId!, sessionId })}
        onOpenItem={(item) => {
          store.requestOpen(item, host.threadId);
          openActions({ threadId: host.threadId });
        }}
      />
    </section>
  );
}
