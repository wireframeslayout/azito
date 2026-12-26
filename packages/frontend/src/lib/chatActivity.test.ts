import { describe, expect, it } from 'vitest';
import type { ChatSession } from '../components/chat/sessionTypes';
import { activeChats, chatEndings, chatRowHolds, type SeenEndings } from './chatActivity';

const AT = '2026-01-02 03:04:05';
const chat = (id: number, over: Partial<ChatSession> = {}): ChatSession =>
  ({ id, owner: 'chat', windowId: null, activity: 'idle', lastTurn: 'completed', lastTurnId: 1, lastTurnEndedAt: AT, problem: null, ...over }) as ChatSession;
const running = (id: number, turn = 1) => chat(id, { activity: 'running', lastTurn: 'running', lastTurnId: turn, lastTurnEndedAt: null });

describe('activeChats', () => {
  it('lists what goes on or waits, and leaves out what its CLI window already shows', () => {
    const list = [chat(1), running(2), chat(3, { activity: 'waiting' }), chat(4, { activity: 'background' }),
      chat(5, { activity: 'unreachable' }), chat(6, { activity: 'needs_resolution' }),
      chat(7, { activity: 'running', owner: 'cli', windowId: 9 }), chat(8, { activity: 'needs_resolution', owner: 'cli' })];
    // 7 has a window; 8 is the CLI's but has none yet, so it is listed itself.
    expect(activeChats(list).map((c) => c.id)).toEqual([2, 3, 4, 5, 6, 8]);
  });
});

describe('chatEndings', () => {
  /** What the device makes of one listing after another. */
  const after = (...listings: ChatSession[][]) => {
    let seen: SeenEndings | null = null;
    let finished: [number, boolean][] = [];
    for (const list of listings) {
      const result: ReturnType<typeof chatEndings> = chatEndings(seen, list, { device: 1000, hub: null });
      seen = result.seen;
      finished = result.finished.map((f) => [f.session.id, f.failed]);
    }
    return finished;
  };

  it('makes a row when a message ends, saying when it failed, and none when it was stopped', () => {
    expect(after(
      [running(1), running(2), running(3)],
      [chat(1), chat(2, { lastTurn: 'failed' }), chat(3, { lastTurn: 'interrupted' })],
    )).toEqual([[1, false], [2, true]]);
  });

  it('counts an answer that came and went between two listings', () => {
    expect(after([chat(1)], [chat(1, { lastTurnId: 2 })])).toEqual([[1, false]]);
    expect(after([], [chat(1)])).toEqual([[1, false]]);
  });

  it('does not count again what comes back after being unreachable or at work behind the same message', () => {
    expect(after([running(1)], [chat(1)], [chat(1, { activity: 'unreachable' })], [chat(1)])).toEqual([]);
    expect(after([running(1)], [chat(1)], [chat(1, { activity: 'background' })], [chat(1)])).toEqual([]);
  });

  it('takes the first listing of a device as old news', () => {
    expect(after([chat(1), chat(2, { lastTurn: 'failed' })])).toEqual([]);
  });

  it.each([-2, 2])('dates the row by how long ago the message ended on the hub, with the device %i hours apart', (hours) => {
    const ended = Date.UTC(2026, 0, 2, 3, 4, 5);
    const finishedAt = (sinceEnd: number) => {
      const hub = ended + sinceEnd;
      const device = hub + hours * 3_600_000;
      return { device, at: chatEndings({}, [chat(1)], { device, hub }).finished[0]!.finishedAt };
    };
    const justNow = finishedAt(0);
    expect(justNow.at).toBe(justNow.device);
    const earlier = finishedAt(10 * 60_000);
    expect(earlier.at).toBe(earlier.device - 10 * 60_000);
    // The response's time is cut to the second: never in the future.
    const rounded = finishedAt(-900);
    expect(rounded.at).toBe(rounded.device);
  });

  it('makes none for what its CLI window shows, also after it comes back to the chat', () => {
    const inCli = chat(1, { owner: 'cli', windowId: 5 });
    expect(after([running(1)], [inCli])).toEqual([]);
    expect(after([running(1)], [inCli], [chat(1)])).toEqual([]);
  });

  it('counts a conversation stopped for good once, as failed', () => {
    const stopped = chat(1, { problem: 'conversation_conflict' });
    expect(after([chat(1)], [stopped])).toEqual([[1, true]]);
    expect(after([chat(1)], [stopped], [stopped])).toEqual([]);
  });
});

describe('chatRowHolds', () => {
  it('keeps a row while its conversation is listed, in the chat and without a newer message', () => {
    const holds = chatRowHolds([chat(1), chat(2, { lastTurnId: 3 }), chat(3, { owner: 'cli', windowId: 5 }), chat(4, { activity: 'unreachable' })]);
    expect([holds(1, 1), holds(2, 1), holds(3, 1), holds(4, 1), holds(9, 1)]).toEqual([true, false, false, true, false]);
  });
});
