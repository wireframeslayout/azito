// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { addUploads, beginSend, forgetDrafts, getDraft, writeDraft } from '../transcript/composerDraftStore';
import { loadSentPaths } from '../transcript/transcriptDrafts';
import MoveToChatDialog from './MoveToChatDialog';

const openChat = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

const SESSION = { id: 3, projectId: 1, title: 'mine' };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
let posts: Record<string, unknown>[] = [];

/** `preview`: the GET's body; `replies`: one per POST, in order. */
function hub(preview: unknown, ...replies: Response[]): void {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return answer(200, preview);
    posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return replies.shift()!;
  }));
}

const props = () => ({ target: { windowId: 5, projectId: 1, serverName: 'local' }, onClose: vi.fn(), onLookOnly: vi.fn(), onMoved: vi.fn() });
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

beforeEach(() => { posts = []; localStorage.clear(); openChat.mockClear(); confirm.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('says what happens and what is typed, ends claude without asking again, and opens the chat', async () => {
  hub({ refusal: null, draft: { text: 'half a sentence', truncated: false, fingerprint: 'f' } },
    answer(409, { error: 'running', code: 'terminal_running', running: 'token', processes: [] }), answer(201, SESSION));
  const given = props();
  render(<MoveToChatDialog {...given} />, { wrapper: HotkeyProvider });
  await act(async () => {});
  expect(screen.getByText('half a sentence')).toBeTruthy();
  expect(posts).toEqual([]);

  await press('move.confirm');

  expect(posts).toEqual([
    { projectId: 1, permissionMode: 'bypassPermissions', draft: 'f' },
    { projectId: 1, permissionMode: 'bypassPermissions', draft: 'f', end: true, endSeen: 'token' },
  ]);
  expect(confirm).not.toHaveBeenCalled();
  expect(given.onMoved).toHaveBeenCalled();
  expect(openChat).toHaveBeenCalledWith(1, 3, 'mine');
});

it('gives the reason and lets the window only be shown as a chat', async () => {
  hub({ refusal: { error: 'x', code: 'busy' }, draft: null });
  const given = props();
  render(<MoveToChatDialog {...given} />, { wrapper: HotkeyProvider });
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toContain('move.refusals.busy');

  await press('move.lookOnly');

  expect(given.onLookOnly).toHaveBeenCalled();
  expect(posts).toEqual([]);
});

it('opens the chat that a refusal left or that has the conversation', async () => {
  hub({ refusal: { error: 'x', code: 'conversation_taken', sessionId: 9 }, draft: null });
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});

  await press('move.openChat');

  expect(openChat).toHaveBeenCalledWith(1, 9, null);
});

it('does not ask again once told so', async () => {
  localStorage.setItem('azito.moveToChat.skipConfirm', 'true');
  localStorage.setItem('azito.moveToChat.permissionMode', 'default');
  hub({ refusal: null, draft: null, conversation: null }, answer(201, SESSION));
  const given = props();
  render(<MoveToChatDialog {...given} />, { wrapper: HotkeyProvider });
  await act(async () => {});

  expect(posts).toEqual([{ projectId: 1, permissionMode: 'default' }]);
  expect(given.onMoved).toHaveBeenCalled();
});

it('asks which conversation the chat goes on with when the CLI may have moved on', async () => {
  hub({ refusal: null, draft: null }, answer(409, { error: 'x', code: 'conversation_unknown', seen: 's' }), answer(201, SESSION));
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});

  await press('move.confirm');
  await press('cli.keepChat');

  expect(posts.at(-1)).toMatchObject({ conversation: 'chat', seen: 's' });
});

it('asks all the same where something is typed, and says which conversation it is', async () => {
  localStorage.setItem('azito.moveToChat.skipConfirm', 'true');
  hub({ refusal: null, draft: { text: 'half a sentence', truncated: false, fingerprint: 'f' }, conversation: { title: null, lastMessage: 'fix the test' } });
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});

  expect(screen.getByText('half a sentence')).toBeTruthy();
  expect(screen.getByText('fix the test')).toBeTruthy();
  expect(posts).toEqual([]);
});

it('shows what is typed again when it changed, and keeps showing it after a choice is put off', async () => {
  let text = 'one';
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return answer(200, { refusal: null, draft: { text, truncated: false, fingerprint: text }, conversation: null });
    if (text === 'one') { text = 'two'; return answer(409, { error: 'x', code: 'draft_changed' }); }
    return answer(409, { error: 'x', code: 'conversation_unknown', seen: 's' });
  }));
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});

  await press('move.confirm');
  expect(screen.getByText('two')).toBeTruthy();
  await press('move.confirm');
  await press('actions.cancel');

  expect(screen.getByText('two')).toBeTruthy();
});

const written = { path: '/home/u/.azito/attachments/g2-w5/1_abcdef01_a.txt', name: 'a.txt', size: 1, mediaType: 'text/plain' };
/** Something written and attached in the window's chat, and in the chat it will be moved into. */
function writeDrafts(): void {
  forgetDrafts();
  localStorage.setItem('azito.transcript.draft.window-5', 'from the window');
  localStorage.setItem('azito.transcript.attachments.window-5', JSON.stringify([written]));
  localStorage.setItem('azito.transcript.sentAttachments.window-5', JSON.stringify(['/sent']));
  localStorage.setItem('azito.transcript.draft.session-3', 'already there');
}

it.each([
  ['after asking', false],
  ['without asking', true],
])('takes what is written and attached in the window into the chat, %s', async (_name, skip) => {
  writeDrafts();
  if (skip) localStorage.setItem('azito.moveToChat.skipConfirm', 'true');
  hub({ refusal: null, draft: null, conversation: null }, answer(201, SESSION));
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});
  if (!skip) await press('move.confirm');

  expect(getDraft('session-3').text).toBe('already there\n\nfrom the window');
  expect(getDraft('session-3').attachments).toMatchObject([{ status: 'stored', path: written.path }]);
  expect(loadSentPaths('session-3')).toEqual(['/sent']);
  expect(getDraft('window-5')).toMatchObject({ text: '', attachments: [] });
  expect(localStorage.getItem('azito.transcript.draft.window-5')).toBeNull();
  expect(localStorage.getItem('azito.transcript.attachments.window-5')).toBeNull();
});

it('leaves what is written in the window when the move is refused', async () => {
  writeDrafts();
  hub({ refusal: null, draft: null, conversation: null }, answer(502, { error: 'x', code: 'terminal_failed', sessionId: 3 }));
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});
  await press('move.confirm');

  expect(getDraft('window-5').text).toBe('from the window');
  expect(getDraft('session-3').text).toBe('already there');
});

it.each([
  ['draft_uploading', () => addUploads('window-5', [{ id: 'u', status: 'uploading', name: 'a', size: 1, mediaType: 'text/plain', previewUrl: null, progress: 0, controller: new AbortController() }])],
  ['draft_sending', () => { writeDraft('window-5', 'hi'); beginSend('window-5'); }],
  ['draft_unknown', () => { writeDraft('window-5', 'hi'); beginSend('window-5')!.settle('no answer', true); }],
])('does not move while something of the window\'s chat is on its way: %s', async (code, start) => {
  forgetDrafts();
  start();
  hub({ refusal: null, draft: null, conversation: null });
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});

  expect(screen.getByRole('alert').textContent).toContain(`errors.${code}`);
  expect(posts).toEqual([]);
});

it('stops the window\'s chat while it asks and moves, and lets it go when refused', async () => {
  forgetDrafts();
  writeDraft('window-5', 'hi');
  hub({ refusal: null, draft: null, conversation: null }, answer(409, { error: 'x', code: 'busy' }));
  render(<MoveToChatDialog {...props()} />, { wrapper: HotkeyProvider });
  await act(async () => {});
  expect(getDraft('window-5').handingOver).toBe(true);
  expect(beginSend('window-5')).toBeNull();

  await press('move.confirm');

  expect(getDraft('window-5')).toMatchObject({ handingOver: false, text: 'hi' });
});
