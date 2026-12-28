import { describe, expect, it, vi } from 'vitest';
import type { TranscriptEntry } from '../transcripts/sources/TranscriptSource';
import { ForkPoints, forkRecords, type ForkPointsDeps } from './forkPoint';

const entry = (uuid: string, type: TranscriptEntry['type']): TranscriptEntry => ({ uuid, type, timestamp: null, blocks: [] });
/** Lines of the fork's file: `own…` are messages and commands this conversation sent. */
const a1 = entry('a1', 'assistant');
const sourceReply = entry('a2', 'assistant');
const sourceCommand = entry('c-source', 'command');
const ownMessage = entry('own-m', 'user');
const ownCommand = entry('own-c', 'command');

/** A fork from `a1` whose file holds `entries`; with `window`, only the last that many are read at first. */
async function check(entries: TranscriptEntry[], window = entries.length) {
  const markForkVerified = vi.fn();
  const setProblem = vi.fn();
  const source = {
    readSession: async () => ({ entries: entries.slice(-window), nextOffset: 0, truncated: false, startOffset: entries.length - window, hasOlder: window < entries.length }),
    readSessionBefore: async (_id: string, before: number) => ({ entries: entries.slice(0, before), prevOffset: 0, hasOlder: false }),
  };
  const session = { id: 1, problem: null, archivedAt: null, serverName: 's', harnessSessionId: 'new', configDir: null, forkSource: { target: 'new', entryUuid: 'a1', verified: false } };
  const points = new ForkPoints({
    sessions: { find: () => session, markForkVerified, setProblem },
    turns: { recent: () => [{ state: 'completed' }], command: (uuid: string) => (uuid.startsWith('own') ? { sessionId: 1 } : null) },
    serverRepo: { findByName: () => ({ name: 's' }) },
    read: forkRecords({ forConversation: () => source } as never),
  } as unknown as ForkPointsDeps);
  const problem = await points.stopIfWrong(1);
  return { problem, verified: markForkVerified.mock.calls.length > 0 };
}

describe('whether a fork went on from the reply asked for', () => {
  const right = { problem: null, verified: true };
  const wrong = { problem: 'fork_point_missing', verified: false };

  it('did when the first new line is its own message or command', async () => {
    expect(await check([a1, ownMessage, entry('x', 'assistant')])).toEqual(right);
    expect(await check([a1, ownCommand])).toEqual(right);
    expect(await check([a1, entry('s', 'system'), ownMessage])).toEqual(right);
  });

  it('did not when a line of the source stands before it', async () => {
    expect(await check([a1, sourceReply, ownMessage])).toEqual(wrong);
    expect(await check([a1, sourceCommand, ownCommand])).toEqual(wrong);
    expect(await check([a1, entry('t', 'tool'), ownMessage])).toEqual(wrong);
  });

  it('counts no line that was taken over and written again', async () => {
    const earlier = entry('u0', 'user');
    expect(await check([earlier, a1, earlier, a1, ownMessage])).toEqual(right);
    // Also one from before what was read to find the reply.
    expect(await check([earlier, a1, earlier, ownMessage], 3)).toEqual(right);
  });

  it('is not said yet while nothing new is there', async () => {
    expect(await check([entry('u0', 'user'), a1])).toEqual({ problem: null, verified: false });
  });
});
