import type { ChangePlace } from '@azito/contract';
import { describe, expect, it } from 'vitest';
import { markSources } from '../threadSignals';
import { aChat, aThread } from '../testThreads';
import type { ThreadDetail } from '../threadTypes';
import { diffTargetOf } from './diffTarget';
import { runningItems } from './runningItems';

const sources = markSources(new Map(), []);
const conversation = (id: number) => ({
  id, number: id, title: `Talk ${id}`, projectId: 1, activity: 'idle' as const, archivedAt: null, updatedAt: '2027-01-01 00:00:00',
});
const detail = (over: Partial<ThreadDetail> = {}): ThreadDetail => ({
  ...aThread(1), parent: null, subthreads: [], conversationList: [conversation(2), conversation(3)], hasAutomation: false, doneFireSubthreads: 0, ...over,
});

describe('runningItems', () => {
  it('lists what works and what waits, the waiting first', () => {
    const thread = detail({
      subthreads: [aThread(4, { conversations: { open: 1, working: 1, waiting: 0 } }), aThread(5)],
      run: { id: 7, status: 'waiting_input', engine: 'legacy', stoppedByPerson: false, nothingMerged: false },
    });
    const chats = [aChat(2, 1, { activity: 'running' }), aChat(3, 1)];
    expect(runningItems(thread, chats, sources).map((item) => [item.kind, item.id, item.state])).toEqual([
      ['run', 7, 'waiting'], ['conversation', 2, 'working'], ['subthread', 4, 'working'],
    ]);
  });

  it('lists nothing for an archived thread', () => {
    const thread = detail({ archivedAt: '2027-01-01 00:00:00', run: { id: 7, status: 'running', engine: 'legacy', stoppedByPerson: false, nothingMerged: false } });
    expect(runningItems(thread, [aChat(2, 1, { activity: 'running' })], sources)).toEqual([]);
  });
});

describe('diffTargetOf', () => {
  const place = (over: Partial<ChangePlace>): ChangePlace => ({
    threadId: 1, projectId: 1, serverName: 'local', path: '/work', branch: 'b', counted: 'base', baseBranch: 'main',
    files: 1, additions: 1, deletions: 0, untracked: 0, problem: null, ...over,
  });

  it('opens the diff only where it shows what was counted', () => {
    expect(diffTargetOf(place({}))).toEqual({ baseBranch: 'main' });
    expect(diffTargetOf(place({ counted: 'uncommitted', baseBranch: null, untracked: 3 }))).toEqual({});
    expect(diffTargetOf(place({ untracked: 1 }))).toBeNull();
    expect(diffTargetOf(place({ counted: 'recorded', problem: 'gone' }))).toBeNull();
    expect(diffTargetOf(place({ problem: 'unreachable' }))).toBeNull();
  });
});
