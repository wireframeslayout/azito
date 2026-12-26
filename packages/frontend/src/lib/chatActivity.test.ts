import { describe, expect, it } from 'vitest';
import type { ChatSession } from '../components/chat/sessionTypes';
import { activeChats, chatTransitions } from './chatActivity';

const chat = (id: number, over: Partial<ChatSession> = {}): ChatSession =>
  ({ id, owner: 'chat', windowId: null, activity: 'idle', lastTurn: 'completed', problem: null, ...over }) as ChatSession;
const running = (id: number) => chat(id, { activity: 'running', lastTurn: 'running' });

describe('activeChats', () => {
  it('lists what goes on or waits, and leaves out what its CLI window already shows', () => {
    const list = [chat(1), running(2), chat(3, { activity: 'waiting' }), chat(4, { activity: 'background' }),
      chat(5, { activity: 'unreachable' }), chat(6, { activity: 'needs_resolution' }),
      chat(7, { activity: 'running', owner: 'cli', windowId: 9 }), chat(8, { activity: 'needs_resolution', owner: 'cli' })];
    // 7 has a window; 8 is the CLI's but has none yet, so it is listed itself.
    expect(activeChats(list).map((c) => c.id)).toEqual([2, 3, 4, 5, 6, 8]);
  });
});

describe('chatTransitions', () => {
  it('makes a finished row when a turn ends, saying when it failed, and none when it was stopped', () => {
    const before = [running(1), running(2), running(3), chat(4, { activity: 'waiting' })];
    const after = [chat(1), chat(2, { lastTurn: 'failed' }), chat(3, { lastTurn: 'interrupted' }), chat(4)];
    expect(chatTransitions(before, after).finished.map((f) => [f.session.id, f.failed])).toEqual([[1, false], [2, true], [4, false]]);
  });

  it('makes none for what was already over when first seen', () => {
    expect(chatTransitions([], [chat(1), chat(2, { lastTurn: 'failed' })]).finished).toEqual([]);
  });

  it('takes back the rows of conversations that work again, moved to the CLI, or are no longer listed', () => {
    const { finished, outdated } = chatTransitions([chat(1), running(2), chat(3)], [running(1), chat(2, { owner: 'cli', windowId: 5 })]);
    expect(finished).toEqual([]);
    expect(outdated).toEqual([1, 2, 3]);
  });

  it('counts a conversation stopped for good as failed', () => {
    expect(chatTransitions([chat(1)], [chat(1, { problem: 'conversation_conflict' })]).finished).toEqual([expect.objectContaining({ failed: true })]);
  });
});
