import type { RouteResponse, WorkflowRunProgress } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import type { ActivityHost } from '../activity/threadActivityContext';
import { useActivityNotices, useSectionRead } from '../activity/useThreadActivity';

export type WorkflowRunSummary = RouteResponse<'GET /api/tasks/:id/runs'>[number];

/** The thread's workflow runs, the newest first. */
export function useWorkflowRuns(host: ActivityHost, isVisible: boolean) {
  const list = useSectionRead<RouteResponse<'GET /api/tasks/:id/runs'>>(
    `runs:${host.threadId}`,
    isVisible,
    () => callApiWithStatus('GET /api/tasks/:id/runs', { params: { id: String(host.threadId) } }),
    { poll: false },
  );
  useActivityNotices(host, ['thread', 'task'], list.request);
  return { ...list, runs: list.data && list.data.filter((run) => run.engine === 'steps').reverse() };
}

/** Where each step of one run stands. */
export function useWorkflowRun(host: ActivityHost, runId: number, isVisible: boolean) {
  const run = useSectionRead<WorkflowRunProgress>(
    `run:${host.threadId}:${runId}`,
    isVisible,
    () => callApiWithStatus('GET /api/threads/:id/workflow-runs/:runId', { params: { id: String(host.threadId), runId: String(runId) } }),
    { poll: false },
  );
  // A step's conversation is not listed, so a notice of it is taken for one that may be.
  useActivityNotices(host, ['thread', 'task', 'conversation', 'action'], run.request);
  return run;
}
