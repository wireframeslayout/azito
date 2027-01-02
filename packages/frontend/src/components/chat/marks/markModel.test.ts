import { describe, expect, it } from 'vitest';
import { markButtons, type ActionMark, type SubthreadMark } from './markModel';

const action = (id: number, state: ActionMark['state'] = 'open', kind: ActionMark['kind'] = 'confirm'): ActionMark =>
  ({ id, sessionId: 1, kind, state, at: '2027-01-02T00:00:00.000Z' });
const sub = (threadId: number, archived = false): SubthreadMark => ({ threadId, sessionId: 1, title: 's', archived, at: '2027-01-02T00:00:00.000Z' });
const said = (actions: ActionMark[], subthreads: SubthreadMark[] = []) =>
  markButtons(actions, subthreads).map((button) => [button.labelKey, button.values, button.over]);

describe('markButtons', () => {
  it('has one button for each kind', () => {
    expect(markButtons([action(1), action(2, 'open', 'todo'), action(3)], [sub(4)]).map((button) => button.key)).toEqual(['subthread', 'confirm', 'todo']);
  });

  it.each([
    [['open'], 'marks.confirm.asked', 1],
    [['open', 'done', 'open'], 'marks.confirm.part', 2],
    [['answered', 'done'], 'marks.confirm.doneMany', 0],
    [['done', 'withdrawn'], 'marks.confirm.doneMany', 0],
    [['withdrawn', 'withdrawn'], 'marks.confirm.withdrawnMany', 0],
    [['done'], 'marks.confirm.done', 0],
  ] as const)('says %j as %s', (states, labelKey, left) => {
    expect(said(states.map((state, index) => action(index + 1, state)))).toEqual([[labelKey, { count: states.length, left }, left === 0]]);
  });

  it('takes to the first that still waits', () => {
    expect(markButtons([action(1, 'done'), action(2)], [])[0]).toMatchObject({ target: { id: 2 } });
    expect(markButtons([action(1, 'done'), action(2, 'withdrawn')], [])[0]).toMatchObject({ target: { id: 1 } });
  });

  it('says the sub-threads are put away once all are', () => {
    expect(said([], [sub(1), sub(2, true)])).toEqual([['marks.subthread.made', { count: 2 }, false]]);
    expect(said([], [sub(1, true)])).toEqual([['marks.subthread.archived', { count: 1 }, true]]);
  });
});
