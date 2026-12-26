// The list of conversation files is the newest of every folder, up to a limit: what it cuts off is not known to be older.
import { describe, expect, it } from 'vitest';
import { unreportedConversation, type UnreportedDeps } from './unreportedConversation';
import type { Session } from './Session';

const session = { id: 1, cwd: '/work', cliOpened: true, cliSessionId: 'a', cliConfigDir: '/c', configDir: null, windowId: null, seenConversations: [] } as unknown as Session;

function unreported(files: number, mtimeMs: number): Promise<boolean> {
  const source = {
    agentType: 'claude',
    getSessionMtimeMs: async () => 1000,
    getSessionCreatedMs: async () => mtimeMs,
    listSessions: async () => Array.from({ length: files }, (_, i) => ({ sessionId: `other-${i}`, cwd: '/elsewhere', mtimeMs })),
  };
  const deps = {
    sessions: { knownConversationIds: () => ['a'] },
    windows: { findAll: () => [], findById: () => null },
    transcriptSourceProvider: { forServer: () => [source] },
    claudeFolder: async () => ({ folder: '/c' }),
    warn: () => {},
  } as unknown as UnreportedDeps;
  return unreportedConversation(deps)({ name: 'local' } as never, session);
}

describe('unreportedConversation', () => {
  it('cannot tell when the list is full of files newer than the recorded one', async () => {
    await expect(unreported(200, 2000)).resolves.toBe(true);
  });

  it('tells when the list was not cut, or reaches back past the recorded one', async () => {
    await expect(unreported(199, 2000)).resolves.toBe(false);
    await expect(unreported(200, 500)).resolves.toBe(false);
  });
});
