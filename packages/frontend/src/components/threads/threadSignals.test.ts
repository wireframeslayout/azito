import { describe, expect, it } from 'vitest';
import type { AgentActivityInfo } from '../../hooks/useAgentActivity';
import type { FinishedEntry } from '../../lib/finishedWindows';
import { buildThreadTree } from './threadList';
import { markSources, mustShow, ownSignals, pickMark, totalSignals, type ThreadSignals } from './threadSignals';
import { aChat, aThread } from './testThreads';

const windowOf = (windowId: number, taskId: number, status: 'working' | 'blocked') =>
  ({ serverName: 'local', target: `s:${windowId}`, windowId, taskId, running: true, source: 'manual', status }) as AgentActivityInfo;
const finished = (over: Partial<FinishedEntry>): FinishedEntry => ({ serverName: 'local', target: '', finishedAt: 1, ...over });
const sources = (windows: AgentActivityInfo[] = [], ended: FinishedEntry[] = []) =>
  markSources(new Map(windows.map((w) => [`wid:${w.windowId}`, w])), ended);
const run = (status: string, stoppedByPerson = false, nothingMerged = false) => ({ run: { id: 1, status, stoppedByPerson, nothingMerged } as never });
const NONE: ThreadSignals = { stopped: false, mine: 0, working: false, fresh: false, halted: false, empty: false, batchDone: false };

function signals(thread: Parameters<typeof aThread>[1], chats: Parameters<typeof aChat>[2][] = [], from = sources()) {
  const [node] = buildThreadTree([aThread(1, thread)], chats.map((over, i) => aChat(i + 1, 1, over)));
  return ownSignals(node, from);
}

describe('the mark of a thread', () => {
  it.each([
    ['a failed conversation', {}, [{ problem: { kind: 'x' } as never }], { stopped: true }],
    ['an unreachable one', {}, [{ activity: 'unreachable' as const }], { stopped: true }],
    ['a failed run', run('failed'), [], { stopped: true }],
    ['a run a person stopped', run('failed', true), [], { halted: true }],
    ['a waiting conversation', {}, [{ activity: 'waiting' as const }], { mine: 1 }],
    ['one to be resolved', {}, [{ activity: 'needs_resolution' as const }], { mine: 1 }],
    ['confirmations and to-dos', { openActions: { confirm: 2, todo: 3 } }, [], { mine: 5 }],
    ['a run waiting for input', run('waiting_input'), [], { mine: 1 }],
    ['a run at a phase review', run('phase_review'), [], { mine: 1 }],
    ['a run waiting for approval', run('pending_approval'), [], { mine: 1 }],
    ['a running conversation', {}, [{ activity: 'running' as const }], { working: true }],
    ['work behind an answer', {}, [{ activity: 'background' as const }], { working: true }],
    ['a running run', run('running'), [], { working: true }],
    ['a run in progress', run('in_progress'), [], { working: true }],
    ['a run in review', run('review'), [], {}],
    ['a batch that took nothing in, which is not told as done', run('review', false, true), [], { empty: true }],
    ['a state not known', run('something_new'), [], {}],
  ])('reads %s', (_name, thread, chats, expected) => {
    expect(signals(thread, chats)).toEqual({ ...NONE, ...expected });
  });

  it('reads the windows of its task, and counts a run and its window once', () => {
    expect(signals({}, [], sources([windowOf(5, 1, 'blocked')]))).toEqual({ ...NONE, mine: 1 });
    expect(signals({}, [], sources([windowOf(5, 1, 'working')]))).toEqual({ ...NONE, working: true });
    expect(signals(run('waiting_input'), [], sources([windowOf(5, 1, 'blocked'), windowOf(6, 1, 'blocked')]))).toEqual({ ...NONE, mine: 1 });
  });

  it('takes what a conversation in the CLI does from its window, once', () => {
    const cli = [{ owner: 'cli' as const, windowId: 5 }];
    expect(signals({}, cli, sources([windowOf(5, 1, 'blocked')]))).toEqual({ ...NONE, mine: 1 });
    expect(signals({}, cli, sources([windowOf(5, 1, 'working')]))).toEqual({ ...NONE, working: true });
    expect(signals({}, cli, sources([], [finished({ windowId: 5 })]))).toEqual({ ...NONE, fresh: true });
  });

  it('counts an ending that has not been seen, of a conversation or of a window of the task', () => {
    expect(signals({}, [{}], sources([], [finished({ sessionId: 1 })])).fresh).toBe(true);
    expect(signals({}, [], sources([], [finished({ taskId: 1, windowId: 5 })])).fresh).toBe(true);
    expect(signals({}, [{}], sources([], [finished({ sessionId: 1, seenAt: 2 })])).fresh).toBe(false);
  });

  it('shows one of them, stopped first, and adds subthreads up', () => {
    const all = { stopped: true, mine: 2, working: true, fresh: true, halted: true, empty: false, batchDone: false };
    expect(pickMark(all)).toBe('stopped');
    expect(pickMark({ ...all, stopped: false })).toBe('mine');
    expect(pickMark({ ...all, stopped: false, mine: 0 })).toBe('working');
    expect(pickMark({ ...NONE, fresh: true, halted: true })).toBe('fresh');
    expect(pickMark({ ...NONE, halted: true })).toBe('halted');
    expect(pickMark({ ...NONE, empty: true, batchDone: true })).toBe('nothingMerged');
    expect(pickMark(NONE)).toBeNull();
    const [node] = buildThreadTree([
      aThread(1, { openActions: { confirm: 1, todo: 0 } }),
      aThread(2, { parentId: 1, openActions: { confirm: 0, todo: 2 }, ...run('failed') }),
    ], []);
    expect(totalSignals(node, sources())).toEqual({ ...NONE, stopped: true, mine: 3 });
  });

  it('says of a row only that its own run was stopped by a person, not of the subthreads under it', () => {
    const [node] = buildThreadTree([aThread(1, {}), aThread(2, { parentId: 1, ...run('failed', true) })], []);
    expect(pickMark(totalSignals(node, sources()))).toBeNull();
    expect(mustShow(ownSignals(node.children[0], sources()))).toBe(false);
  });

  it('does not keep a row that has only stopped', () => {
    expect(mustShow({ ...NONE, stopped: true })).toBe(false);
    expect(mustShow({ ...NONE, stopped: true, mine: 1 })).toBe(true);
  });
});
