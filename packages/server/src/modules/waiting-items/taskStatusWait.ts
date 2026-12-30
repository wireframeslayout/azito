// What a notice of a task's status is about, so that it can be told from the request a screen has open.
import type { SourceKind } from '../held-answers/AnswerSource';

export type TaskWaitSource = Extract<SourceKind, 'run_decision' | 'execution_approval'>;

export interface TaskWait {
  source: TaskWaitSource;
  itemId: string;
  rev: string;
}

/** The statuses that tell of a request, and where each is kept. */
const SOURCE_OF_STATUS: Record<string, TaskWaitSource> = {
  waiting_for_human: 'run_decision', phase_review: 'run_decision', pending_approval: 'execution_approval',
};

export interface TaskStatusPayload {
  taskId: number;
  status: string;
}

/**
 * Sends the notice of a task's status, with the request it tells of where there is one. Those are sent a turn later: the run is
 * written as waiting right after its status is logged, and only then is the request read.
 */
export function emitTaskStatus<P extends TaskStatusPayload>(
  waitOf: (taskId: number, source: TaskWaitSource) => TaskWait | undefined,
  payload: P,
  emit: (payload: P & { wait?: TaskWait }) => void,
  warn: (message: string) => void,
): void {
  const source = SOURCE_OF_STATUS[payload.status];
  if (source === undefined) {
    emit(payload);
    return;
  }
  queueMicrotask(() => {
    try {
      const wait = waitOf(payload.taskId, source);
      emit(wait ? { ...payload, wait } : payload);
    } catch (err) {
      // The name of the error only: its message could quote what is asked.
      warn(`[task-status] the notice of task ${payload.taskId} could not be sent (${err instanceof Error ? err.name : typeof err})`);
    }
  });
}
