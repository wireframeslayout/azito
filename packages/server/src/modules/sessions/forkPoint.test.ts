import { describe, expect, it, vi } from 'vitest';
import type { TranscriptEntry } from '../transcripts/sources/TranscriptSource';
import { ForkPoints, forkRecords, type ForkPointsDeps } from './forkPoint';
import { HubStoppingError } from './stopGate';

const entry = (uuid: string, type: TranscriptEntry['type']): TranscriptEntry => ({ uuid, type, timestamp: null, blocks: [] });
/** Lines of the fork's file: `own…` are messages and commands this conversation sent. */
const a1 = entry('a1', 'assistant');
const sourceReply = entry('a2', 'assistant');
const sourceCommand = entry('c-source', 'command');
const ownMessage = entry('own-m', 'user');
const ownCommand = entry('own-c', 'command');

type File = TranscriptEntry[] | 'gone' | 'unreadable' | 'stopping';

/**
 * A fork from `a1` whose file holds `entries`, of a conversation whose file is `source`; with `window`, only the last that
 * many of each are read at first.
 */
async function check(entries: TranscriptEntry[], options: { source?: File; window?: number } = {}) {
  const markForkVerified = vi.fn();
  const setProblem = vi.fn();
  const markForkNotCarried = vi.fn();
  const warn = vi.fn();
  const files: Record<string, File> = { new: entries, old: options.source ?? [a1, sourceReply, sourceCommand] };
  const readSession = vi.fn(async (id: string) => {
    const file = files[id];
    if (file === 'unreadable') throw new Error('offline');
    if (file === 'stopping') throw new HubStoppingError();
    if (file === 'gone') return null;
    const startOffset = Math.max(file.length - (options.window ?? file.length), 0);
    return { entries: file.slice(startOffset), nextOffset: 0, truncated: false, startOffset, hasOlder: startOffset > 0 };
  });
  const records = {
    readSession,
    readSessionBefore: async (id: string, before: number) => ({ entries: (files[id] as TranscriptEntry[]).slice(0, before), prevOffset: 0, hasOlder: false }),
  };
  const session = { id: 1, harness: 'claude', problem: null, archivedAt: null, serverName: 's', harnessSessionId: 'new', configDir: null, forkSource: { harnessSessionId: 'old', configDir: null, target: 'new', entryUuid: 'a1', verified: false } };
  const points = new ForkPoints({
    sessions: { find: () => session, markForkVerified, markForkNotCarried, setProblem },
    turns: { recent: () => [{ state: 'completed' }], command: (uuid: string) => (uuid.startsWith('own') ? { sessionId: 1 } : null) },
    serverRepo: { findByName: () => ({ name: 's' }) },
    read: forkRecords({ forConversation: () => records } as never),
    warn,
  } as unknown as ForkPointsDeps);
  const problem = await points.stopIfWrong(1);
  return { problem, verified: markForkVerified.mock.calls.length > 0, sourceRead: readSession.mock.calls.some(([id]) => id === 'old'), warned: warn.mock.calls.length > 0, notCarried: markForkNotCarried.mock.calls.length > 0 };
}

describe('whether a fork went on from the reply asked for', () => {
  const right = { problem: null, verified: true };
  const wrong = { problem: 'fork_point_missing', verified: false };
  const unchecked = { problem: null, verified: false };

  it('did when the first new line is its own message or command, without reading the source', async () => {
    const unread = { ...right, sourceRead: false };
    expect(await check([a1, ownMessage, entry('x', 'assistant')])).toMatchObject(unread);
    expect(await check([a1, ownCommand])).toMatchObject(unread);
    expect(await check([a1, entry('s', 'system'), ownMessage])).toMatchObject(unread);
  });

  it('did not when a line of the source stands before it', async () => {
    expect(await check([a1, sourceReply, ownMessage])).toMatchObject(wrong);
    expect(await check([a1, sourceCommand, ownCommand])).toMatchObject(wrong);
    expect(await check([a1, entry('t', 'tool'), ownMessage], { source: [a1, entry('t', 'tool')] })).toMatchObject(wrong);
    expect(await check([a1, entry('x', 'assistant'), sourceReply, ownMessage])).toMatchObject(wrong);
    expect(await check([a1, sourceReply])).toMatchObject(wrong);
  });

  it('took nothing over when the file begins with its own message or command: an earlier version started it empty', async () => {
    const empty = { problem: null, notCarried: true, sourceRead: false };
    expect(await check([ownMessage, entry('x', 'assistant')])).toMatchObject(empty);
    expect(await check([ownCommand])).toMatchObject(empty);
    expect(await check([entry('s', 'system'), ownMessage], { source: 'gone' })).toMatchObject(empty);
    // Anything spoken before it may be a part of a copy: the fork is stopped as before.
    for (const entries of [[entry('u0', 'user'), ownMessage], [entry('x', 'assistant'), ownMessage], [entry('u0', 'user')], [entry('s', 'system')]]) {
      expect(await check(entries)).toMatchObject({ ...wrong, notCarried: false });
    }
  });

  it('passes over lines that neither conversation is known to have written', async () => {
    // A background task's notice, and the reply to it, before the first message.
    expect(await check([a1, entry('n', 'system'), entry('x', 'assistant'), ownMessage])).toMatchObject(right);
    // The boundary and summary of a compaction before its command.
    expect(await check([a1, entry('b', 'system'), entry('s', 'system'), ownCommand])).toMatchObject(right);
  });

  it('waits for a message of its own when a command is written under another ID', async () => {
    const compacted = [a1, entry('b', 'system'), entry('other-id', 'command')];
    expect(await check(compacted)).toMatchObject(unchecked);
    expect(await check([...compacted, ownMessage])).toMatchObject(right);
  });

  it('counts no line that was taken over and written again', async () => {
    const earlier = entry('u0', 'user');
    expect(await check([earlier, a1, earlier, a1, ownMessage])).toMatchObject(right);
    // Also one from before what was read to find the reply.
    expect(await check([earlier, a1, earlier, ownMessage], { window: 3 })).toMatchObject(right);
    // Also when the source wrote the same line again after the reply.
    expect(await check([earlier, a1, earlier, ownMessage], { source: [earlier, a1, earlier] })).toMatchObject(right);
  });

  it('reads a long source back as far as the reply', async () => {
    const source = [a1, sourceReply, entry('y', 'user'), entry('z', 'assistant')];
    expect(await check([a1, sourceReply, ownMessage], { source, window: 3 })).toMatchObject(wrong);
  });

  it('looks further back in a source that wrote the reply again after the lines that were copied', async () => {
    const source = [a1, sourceReply, a1, entry('c', 'user'), entry('d', 'assistant')];
    expect(await check([a1, sourceReply, ownMessage], { source, window: 3 })).toMatchObject(wrong);
    expect(await check([a1, entry('x', 'assistant'), ownMessage], { source, window: 3 })).toMatchObject(right);
  });

  it('is left unchecked, and not stopped, when the source cannot be told', async () => {
    const left = { ...unchecked, sourceRead: true, warned: true, notCarried: false };
    for (const source of ['gone', 'unreadable', [sourceReply]] satisfies File[]) {
      expect(await check([a1, entry('x', 'assistant'), ownMessage], { source })).toEqual(left);
    }
  });

  it('goes no further when the hub stops while the source is read', async () => {
    await expect(check([a1, entry('x', 'assistant')], { source: 'stopping' })).rejects.toBeInstanceOf(HubStoppingError);
  });

  it('is not said yet while nothing new is there', async () => {
    expect(await check([entry('u0', 'user'), a1])).toMatchObject({ ...unchecked, sourceRead: false });
  });
});
