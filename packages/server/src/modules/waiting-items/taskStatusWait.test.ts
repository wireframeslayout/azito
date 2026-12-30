import { describe, expect, it } from 'vitest';
import { emitTaskStatus, type TaskWait } from './taskStatusWait';

const sent = async (status: string, written: () => TaskWait | undefined): Promise<unknown[]> => {
  const emitted: unknown[] = [];
  let wait: TaskWait | undefined;
  emitTaskStatus(() => wait, { taskId: 3, status }, (payload) => emitted.push(payload));
  // The run is written as waiting after its status is logged.
  wait = written();
  await Promise.resolve();
  return emitted;
};

describe('the notice of a task status', () => {
  const wait: TaskWait = { source: 'run_decision', itemId: '9', rev: 'abc' };

  it.each(['waiting_for_human', 'phase_review', 'pending_approval'])('of %s says which request it tells of', async (status) => {
    expect(await sent(status, () => wait)).toEqual([{ taskId: 3, status, wait }]);
  });

  it('says none where none can be read', async () => {
    expect(await sent('phase_review', () => undefined)).toEqual([{ taskId: 3, status: 'phase_review' }]);
  });

  it('of any other status goes at once', () => {
    const emitted: unknown[] = [];
    emitTaskStatus(() => wait, { taskId: 3, status: 'done' }, (payload) => emitted.push(payload));
    expect(emitted).toEqual([{ taskId: 3, status: 'done' }]);
  });
});
