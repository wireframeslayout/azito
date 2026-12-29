// A conversation moved from a window the user made is in no workspace of the chats: its starts are written all the same.
import { describe, expect, it, vi } from 'vitest';
import { CliConversationHooks, type SessionStart } from './CliConversationHooks';

const started: SessionStart = { serverName: 'local', paneHandle: '%1', sessionId: 's', configDir: '/c', explicit: false, timestamp: '1' };

describe('a session start in a workspace of the user', () => {
  const hooks = (holds: boolean, record = vi.fn()) => ({
    record,
    starts: new CliConversationHooks({
      conversations: { holds: () => holds, isOpenOn: () => true, doubt: vi.fn() },
      locate: async () => ({ workspaces: ['work'], ordinal: 1, windowId: 7 }),
      record, warn: vi.fn(),
    }),
  });

  it('is written for a window that holds a conversation', async () => {
    const { starts, record } = hooks(true);
    starts.offer(started);
    await vi.waitFor(() => expect(record).toHaveBeenCalledWith(7, started));
    starts.stop();
  });

  it('is nothing of the chats for any other window', async () => {
    const { starts, record } = hooks(false);
    starts.offer(started);
    expect(await starts.settle('local')).toBe(true);
    expect(record).not.toHaveBeenCalled();
    starts.stop();
  });
});
