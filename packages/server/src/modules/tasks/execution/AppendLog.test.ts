import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { ThreadError } from '../../threads/Thread';
import type { Task } from '../Task';
import { failAsyncTaskOperation } from './AppendLog';
import type { IExecutionLogRepository } from '../ExecutionLog';

function makeDeps(current: Partial<Task> | null) {
  const taskRepo = {
    findById: vi.fn(() => (current ? current as Task : null)),
    updateStatus: vi.fn(),
  };
  const logRepo = {
    append: vi.fn(() => true),
    findByTask: vi.fn(() => []),
    findByRun: vi.fn(() => []),
    findByUnit: vi.fn(() => []),
  };
  const events = new EventEmitter();
  const log = { error: vi.fn() };
  const emitted: unknown[] = [];
  events.on('log', (entry: unknown) => emitted.push(entry));
  return {
    deps: { taskRepo, logRepo: logRepo as unknown as IExecutionLogRepository, events, log },
    taskRepo,
    logRepo,
    emitted,
  };
}

describe('failAsyncTaskOperation', () => {
  it.each(['thread_archived', 'parent_archived'] as const)(
    'does not mark the task failed when a background start is refused with %s: records the refusal on the run and keeps the current status',
    (code) => {
      const { deps, taskRepo, logRepo, emitted } = makeDeps({ status: 'archived' });
      const run = { taskId: 1, runId: 7 };

      failAsyncTaskOperation(deps, run, 20, 'execute', new ThreadError(code, 'thread is archived'), 'approved execute failed');

      expect(taskRepo.updateStatus).not.toHaveBeenCalled();
      expect(deps.log.error).not.toHaveBeenCalled();
      expect(logRepo.append).toHaveBeenCalledTimes(1);
      expect(logRepo.append).toHaveBeenCalledWith(run, 20, 'status_change', {
        status: 'archived',
        operation: 'execute',
        reason: code,
        message: 'thread is archived',
      });
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        taskId: 1,
        unitId: 20,
        type: 'status_change',
        content: { status: 'archived', operation: 'execute', reason: code, message: 'thread is archived' },
      });
    },
  );

  it('leaves the task unchanged and logs nothing about the status when the current row is gone', () => {
    const { deps, taskRepo, logRepo, emitted } = makeDeps(null);

    failAsyncTaskOperation(deps, { taskId: 1, runId: 7 }, 20, 'restore', new ThreadError('thread_archived', 'archived'), 'approved restore failed');

    expect(taskRepo.updateStatus).not.toHaveBeenCalled();
    expect(logRepo.append).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
  });
});
