import { describe, expect, it } from 'vitest';
import type { Task } from '../Task';
import { launchedTask } from './firstPhaseSources';

const task = (over: Partial<Task>): Task => ({ id: 1, title: 't', description: 'd', branch: null, baseBranch: null, worktreeBranch: null, ...over }) as Task;

describe('the task a first instruction is written from', () => {
  it('asks for what the launch read, on the branch the run made', () => {
    const launched = task({ description: 'approved', baseBranch: null });
    const current = task({ description: 'edited meanwhile', worktreeBranch: 'task/1-x', baseBranch: 'main' });

    expect(launchedTask(current, launched)).toMatchObject({ description: 'approved', worktreeBranch: 'task/1-x', baseBranch: 'main' });
  });
});
