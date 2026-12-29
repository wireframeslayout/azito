// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { ConversationDirectoryContext, type ConversationDirectory } from '../../hooks/useConversationDirectory';
import { beginSend, forgetDrafts, getDraft, writeDraft } from '../transcript/composerDraftStore';
import { markHandOver } from '../transcript/transcriptDrafts';
import type { ChatSession } from './sessionTypes';
import { useHandoff } from './useHandoff';
import { useMoveToChat } from './useMoveToChat';
import { useStrandedDrafts } from './useStrandedDrafts';

beforeEach(() => { localStorage.clear(); forgetDrafts(); });
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTerminal: () => {} }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** A directory that lists the windows `open`. */
const listing = (open: number[], loaded = true) => ({ children }: { children: ReactNode }) => (
  <ConversationDirectoryContext.Provider value={{ loaded, entries: open.map((number) => ({ kind: 'terminal', number })) } as unknown as ConversationDirectory}>
    {children}
  </ConversationDirectoryContext.Provider>
);
const open = (windows: number[], loaded?: boolean) => (
  renderHook(() => useStrandedDrafts({ id: 3, leftWindows: [5] }), { wrapper: listing(windows, loaded) })
);

it('takes in what was left under a window that is gone, after a move whose answer never came', () => {
  markHandOver('window-5');
  localStorage.setItem('azito.transcript.draft.window-5', 'left behind');
  localStorage.setItem('azito.transcript.draft.session-3', 'already there');

  open([]);

  expect(getDraft('session-3').text).toBe('already there\n\nleft behind');
  expect(getDraft('window-5').text).toBe('');
});

it.each([['the window is still there', [5], true], ['the windows are not listed yet', [], false]])(
  'leaves it where %s',
  (_name, windows, loaded) => {
    markHandOver('window-5');
    writeDraft('window-5', 'written there');

    open(windows as number[], loaded as boolean);

    expect(getDraft('window-5').text).toBe('written there');
    expect(getDraft('session-3').text).toBe('');
  },
);

const chat = (id: number, leftWindows: number[]) => (
  renderHook(() => useStrandedDrafts({ id, leftWindows }), { wrapper: listing([]) })
);
const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const lost = () => Promise.reject(new TypeError('the connection was lost'));

/** Asks for the move of window 5, with `text` written in its chat, and takes `answers` for the requests in order. */
async function move(text: string, ...answers: (() => Promise<Response>)[]): Promise<void> {
  writeDraft('window-5', text);
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (
    init?.method === 'POST' ? answers.shift()!() : new Response(JSON.stringify({ refusal: null, draft: null, conversation: null }))
  )));
  const view = renderHook(() => useMoveToChat({ windowId: 5, projectId: 1, serverName: 'local' }, () => {}));
  await act(async () => { await view.result.current.check(); });
  await act(async () => { await view.result.current.move(); });
  view.unmount();
}

it('takes a first move whose answer was lost', async () => {
  await move('for the chat', lost);

  chat(3, [5]);

  expect(getDraft('session-3').text).toBe('for the chat');
});

it('takes nothing of a conversation that was never moved from the window left open', async () => {
  await move('moved', () => answer(201, { id: 3 }));
  writeDraft('window-5', 'for another conversation');

  chat(3, [5]);

  expect(getDraft('session-3').text).toBe('moved');
  expect(getDraft('window-5').text).toBe('for another conversation');
});

it('leaves it with the window when the move is refused because the conversation is a chat already', async () => {
  await move('for another conversation', () => answer(409, { error: 'x', code: 'conversation_taken', sessionId: 3 }));

  chat(3, [5]);

  expect(getDraft('session-3').text).toBe('');
  expect(getDraft('window-5').text).toBe('for another conversation');
});

it('gives what was written for a second move to its chat, not to the first one opened', async () => {
  await move('for the second', lost);

  chat(3, []);
  expect(getDraft('session-3').text).toBe('');
  chat(4, [5]);

  expect(getDraft('session-4').text).toBe('for the second');
});

it('takes what was left when the move failed midway and the chat was taken back', async () => {
  await move('left midway', () => answer(502, { error: 'x', code: 'terminal_failed', sessionId: 3 }));
  vi.stubGlobal('fetch', vi.fn(() => answer(200, {})));
  // The window is gone, so the way back has no window to take from.
  const back = renderHook(() => useHandoff({ id: 3, projectId: 1, serverName: 'local', windowId: null } as ChatSession, () => {}));
  await act(async () => { await back.result.current.backToChat(); });

  chat(3, [5]);

  expect(getDraft('session-3').text).toBe('left midway');
});

it('leaves what is written where the move was refused', async () => {
  await move('stays', () => answer(409, { error: 'x', code: 'busy' }));

  chat(3, [5]);

  expect(getDraft('window-5').text).toBe('stays');
});

it('waits for what is still being sent there', () => {
  markHandOver('window-5');
  writeDraft('window-5', 'on its way');
  beginSend('window-5');

  open([]);

  expect(getDraft('window-5').text).toBe('on its way');
  expect(getDraft('session-3').text).toBe('');
});
