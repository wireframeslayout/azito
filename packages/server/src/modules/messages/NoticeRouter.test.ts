import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from './ConversationMessage';
import type { Conversations, ConversationTarget } from './Conversations';
import type { NoticeCarrier } from './MessageDispatcher';
import { NoticeRouter } from './NoticeRouter';

const message = (toNumber: number): ConversationMessage => ({
  id: '00000000-0000-0000-0000-000000000001', threadId: '00000000-0000-0000-0000-000000000001', replyTo: null,
  fromNumber: 1, toNumber, requestedToNumber: toNumber, fromName: 'W-1', body: 'x', noticeId: '00000000-0000-0000-0000-000000000002',
  state: 'pending', reason: null, createdAt: '2026-01-01 00:00:00', notifiedAt: null, notifiedVia: null, readAt: null,
});

function routerFor(target: ConversationTarget | null, moving: number | null = null): { router: NoticeRouter; calls: string[] } {
  const calls: string[] = [];
  const conversations = { resolveNumber: () => target } as unknown as Conversations;
  const chat: NoticeCarrier = { carry: async () => { calls.push('chat'); return { outcome: 'delivered' }; } };
  const terminal: NoticeCarrier = { carry: async () => { calls.push('terminal'); return { outcome: 'delivered' }; } };
  return { router: new NoticeRouter({ conversations, chat, terminal, isMoving: (windowId) => windowId === moving }), calls };
}

const session = (windowId: number | null): ConversationTarget => ({
  kind: 'session', asksPermission: false, id: 2, number: 2, title: null, archivedAt: null, projectId: 1, project: 'p', serverName: 'local', owner: 'chat',
  harnessSessionId: 'h', cliSessionId: null, configDir: null, cliConfigDir: null, windowId, enabled: true, wakePath: 'claude_socket',
});

const windowTarget: ConversationTarget = {
  kind: 'window', id: 50, number: 50, label: null, project: 'p', serverName: 'local', windowType: 'agent', workerType: 'claude',
  configDir: null, agentSessionId: null, enabled: true, wakePath: 'claude_socket', canMessage: true,
};

describe('NoticeRouter', () => {
  it('routes terminal windows and chats opened in the CLI to the terminal carrier', async () => {
    const a = routerFor(windowTarget);
    expect(await a.router.carry(message(50))).toEqual({ outcome: 'delivered' });
    expect(a.calls).toEqual(['terminal']);
    const b = routerFor(session(77));
    expect(await b.router.carry(message(2))).toEqual({ outcome: 'delivered' });
    expect(b.calls).toEqual(['terminal']);
  });

  it('routes headless chats and unknown numbers to the chat carrier', async () => {
    const a = routerFor(session(null));
    expect(await a.router.carry(message(2))).toEqual({ outcome: 'delivered' });
    expect(a.calls).toEqual(['chat']);
    const b = routerFor(null);
    expect(await b.router.carry(message(999))).toEqual({ outcome: 'delivered' });
    expect(b.calls).toEqual(['chat']);
  });

  it('hands nothing over while the window\'s conversation is being moved', async () => {
    for (const target of [windowTarget, session(50)]) {
      const { router, calls } = routerFor(target, 50);
      expect(await router.carry(message(50))).toEqual({ outcome: 'later', reason: 'conversation_moving' });
      expect(calls).toEqual([]);
    }
  });
});
