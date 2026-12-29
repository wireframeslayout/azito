import { describe, expect, it } from 'vitest';
import type { ConversationReference } from '@azito/shared';
import { createReferenceComposer, type ReferenceComposerDeps } from './conversationReferences';
import type { ConversationTarget, SessionTarget, WindowTarget } from './Conversations';

const chat = (id: number, number: number, extra: Partial<SessionTarget> = {}): SessionTarget => ({
  kind: 'session', asksPermission: false, id, number, title: `chat ${number}`, archivedAt: null, projectId: 1, project: 'stock', serverName: 'server-02',
  owner: 'chat', harnessSessionId: 'h', cliSessionId: null, configDir: null, cliConfigDir: null, windowId: null, enabled: false, wakePath: null, ...extra,
});
const terminal = (id: number, label: string | null = `window ${id}`): WindowTarget => ({
  kind: 'window', id, number: id, label, project: 'shop', serverName: 'server-01', windowType: 'agent', workerType: 'claude',
  configDir: null, agentSessionId: null, enabled: false, wakePath: null, canMessage: true,
});

function composer(numbers: Record<number, ConversationTarget>, deps: Partial<ReferenceComposerDeps> = {}) {
  return createReferenceComposer({
    conversations: {
      resolveNumber: (number) => numbers[number] ?? null,
      atWindow: (windowId) => numbers[windowId] ?? null,
      resolveSession: (sessionId) => Object.values(numbers).find((t): t is SessionTarget => t.kind === 'session' && t.id === sessionId) ?? null,
    },
    isWindowSleeping: () => false,
    isWindowWorking: () => false,
    chatActivity: () => 'idle',
    ...deps,
  });
}

const dataOf = (result: ReturnType<ReturnType<typeof composer>>): ConversationReference[] => {
  if (!('text' in result)) throw new Error(`refused: ${result.refusal.code}`);
  return JSON.parse(result.text.split('<azito-references>\n')[1].split('\n')[0]) as ConversationReference[];
};

describe('composing the references of a message', () => {
  it('leaves a message without references byte for byte', () => {
    const text = 'no `@W-41` here\r\n  a@W-41 \n';
    expect(composer({})(text, { sessionId: 1 })).toEqual({ text });
  });

  it('says what each number names, once for each conversation', () => {
    const compose = composer({ 41: terminal(41), 7: chat(3, 7) }, { isWindowWorking: () => true });
    expect(dataOf(compose('@W-41 @W-7 @W-41', { sessionId: 9 }))).toEqual([
      { number: 'W-41', kind: 'terminal', name: 'window 41', project: 'shop', server: 'server-01', state: 'responding' },
      { number: 'W-7', kind: 'chat', name: 'chat 7', project: 'stock', server: 'server-02', state: 'idle' },
    ]);
  });

  it('gives the number a conversation has now, and what it was written as', () => {
    const moved = chat(3, 50, { windowId: 12 });
    expect(dataOf(composer({ 12: moved, 50: moved })('@W-12 @W-50', { sessionId: 9 }))).toEqual([
      expect.objectContaining({ number: 'W-50', writtenAs: ['W-12'] }),
    ]);
  });

  it('marks the sender, a chat or a window', () => {
    expect(dataOf(composer({ 7: chat(3, 7) })('@W-7', { sessionId: 3 }))[0].self).toBe(true);
    expect(dataOf(composer({ 41: terminal(41) })('@W-41', { windowId: 41 }))[0].self).toBe(true);
  });

  it.each([
    ['running', 'responding'], ['waiting', 'responding'], ['background', 'idle'], ['idle', 'idle'], ['unreachable', 'idle'],
  ])('a chat that is %s is %s', (activity, state) => {
    expect(dataOf(composer({ 7: chat(3, 7) }, { chatActivity: () => activity })('@W-7', { sessionId: 9 }))[0].state).toBe(state);
  });

  it('looks at the window of a chat that is open in the CLI, and at sleep before work', () => {
    const inCli = chat(3, 7, { owner: 'cli', windowId: 12 });
    expect(dataOf(composer({ 7: inCli }, { isWindowWorking: (id) => id === 12 })('@W-7', { sessionId: 9 }))[0].state).toBe('responding');
    expect(dataOf(composer({ 41: terminal(41) }, { isWindowSleeping: () => true, isWindowWorking: () => true })('@W-41', { sessionId: 9 }))[0].state).toBe('sleeping');
  });

  it('names a window without a label by its number', () => {
    expect(dataOf(composer({ 41: terminal(41, null) })('@W-41', { sessionId: 9 }))[0].name).toBe('W-41');
  });

  it('refuses every number that names nothing or an archived chat', () => {
    const compose = composer({ 7: chat(3, 7, { archivedAt: '2026-01-01' }), 41: terminal(41) });
    expect(compose('@W-41 @W-7 @W-9', { sessionId: 1 })).toEqual({
      refusal: expect.objectContaining({ status: 409, code: 'reference_not_found', numbers: ['W-7', 'W-9'] }),
    });
  });

  it('refuses more than ten numbers', () => {
    const text = Array.from({ length: 11 }, (_, i) => `@W-${i + 1}`).join(' ');
    expect(composer({})(text, { sessionId: 1 })).toEqual({ refusal: expect.objectContaining({ status: 400, code: 'too_many_references' }) });
  });
});
