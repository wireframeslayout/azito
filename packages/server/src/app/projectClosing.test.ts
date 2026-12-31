import { describe, expect, it } from 'vitest';
import { closeProjectForDeletion, type ProjectClosingDeps } from './projectClosing';
import { NOTHING_TO_CLEAR } from './testing/nothingToClear';

describe('closing a project with many threads', () => {
  it('lets go of them one after another, and looks at no more than four worktrees at once', async () => {
    const threadIds = Array.from({ length: 50 }, (_, index) => index + 1);
    let letting = 0;
    let looking = 0;
    const most = { letting: 0, looking: 0 };
    const later = () => new Promise((resolve) => setTimeout(resolve, 1));
    const close = closeProjectForDeletion({
      ...NOTHING_TO_CLEAR,
      gate: { closeProject: async () => () => {} },
      tasks: { stepsHold: () => null },
      threads: { list: () => threadIds.map((id) => ({ id })) } as unknown as ProjectClosingDeps['threads'],
      executions: { stopByTaskId: () => false, startSettled: async () => null },
      runner: {
        stopProject: async () => [],
        stopAndLetGo: async () => {
          most.letting = Math.max(most.letting, ++letting);
          await later();
          letting -= 1;
          return [];
        },
      },
      worktrees: {
        removeStepsWorktreeOf: async () => {
          most.looking = Math.max(most.looking, ++looking);
          await later();
          looking -= 1;
          return null;
        },
      },
    });

    await close(1, { evenIfUnreachable: false });

    expect(most).toEqual({ letting: 1, looking: 4 });
  });
});
