// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addUploads, getDraft } from '../transcript/composerDraftStore';
import { useHandoff } from './useHandoff';
import type { ChatSession } from './sessionTypes';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
const { confirm, openTerminal } = vi.hoisted(() => ({ confirm: vi.fn(), openTerminal: vi.fn() }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTerminal }) }));

let calls: { url: string; body: unknown }[];
let answers: Response[];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  calls = [];
  answers = [];
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body as string) : null });
    return answers.shift()!;
  }));
});
afterEach(() => vi.unstubAllGlobals());

const session = { id: 7, projectId: 3, serverName: 'local', windowId: null } as ChatSession;
const open = () => renderHook(() => useHandoff(session, () => {}));

it('opens the CLI window of the conversation', async () => {
  answers = [json(200, { windowId: 12 })];
  const view = open();
  await act(async () => { await view.result.current.openCli(); });
  expect(calls[0].url).toBe('/api/sessions/7/terminal');
  expect(openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: '', windowId: 12 }, 3);
});

it('says why it cannot, in words with what to do', async () => {
  answers = [json(409, { error: 'x', code: 'busy' })];
  const view = open();
  await act(async () => { await view.result.current.openCli(); });
  expect(view.result.current.refusal).toMatchObject({ text: 'errors.busy_cli', showCli: false });
  expect(openTerminal).not.toHaveBeenCalled();
});

it.each([
  [{ error: 'x', code: 'terminal_failed' }, 'errors.terminal_failed'],
  [{ error: 'x', code: 'terminal_failed', windowId: 12 }, 'errors.terminal_failed_window'],
  [{ error: 'x', code: 'conversation_missing' }, 'errors.conversation_missing'],
])('words a refusal to open the CLI: %o', async (body, text) => {
  answers = [json(body.code === 'terminal_failed' ? 502 : 409, body)];
  const view = open();
  await act(async () => { await view.result.current.openCli(); });
  expect(view.result.current.refusal).toMatchObject({ text });
});

it('goes back after the person agrees to end what runs in the CLI', async () => {
  answers = [json(409, { error: 'x', code: 'terminal_running', windowId: 12, running: 'r' }), json(200, {})];
  confirm.mockResolvedValue(true);
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  expect(calls.map((c) => c.body)).toEqual([{}, { end: true, endSeen: 'r' }]);
});

it('asks which conversation to go on with, and keeps the other answer already given', async () => {
  answers = [json(409, { error: 'x', code: 'terminal_running', processes: ['claude'], running: 'r' }), json(409, { error: 'x', code: 'conversation_changed', harnessSessionId: 'b', seen: 'b@/conf' }), json(200, {})];
  confirm.mockResolvedValue(true);
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  expect(view.result.current.choosing).toEqual({ seen: 'b@/conf', canTakeCli: true, oldHarness: false });
  await act(async () => { await view.result.current.choose('terminal'); });
  expect(calls.at(-1)!.body).toEqual({ conversation: 'terminal', seen: 'b@/conf' });
  expect(view.result.current.choosing).toBeNull();
});

it('offers only the chat’s own where the CLI never said which conversation it is in', async () => {
  answers = [json(409, { error: 'x', code: 'conversation_unknown' }), json(200, {})];
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  expect(view.result.current.choosing).toEqual({ seen: null, canTakeCli: false, oldHarness: false });
  await act(async () => { await view.result.current.choose('chat'); });
  expect(calls.at(-1)!.body).toEqual({ conversation: 'chat', seen: null });
});

it('never offers to end another claude: it says what runs and offers the CLI', async () => {
  answers = [json(409, { error: 'x', code: 'terminal_occupied', processes: ['claude --resume other'] })];
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  expect(confirm).not.toHaveBeenCalled();
  expect(view.result.current.refusal).toEqual({ text: 'errors.terminal_occupied', processes: ['claude --resume other'], showCli: true });
});

it('asks again before ending anything once what it asked about is no longer so', async () => {
  answers = [
    json(409, { error: 'x', code: 'terminal_running', processes: ['claude'], running: 'first' }),
    json(409, { error: 'x', code: 'conversation_changed', harnessSessionId: 'b', seen: 'b@/conf' }),
    json(409, { error: 'x', code: 'terminal_running', processes: ['sleep'], running: 'second' }),
    json(200, {}),
  ];
  confirm.mockResolvedValue(true);
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  await act(async () => { await view.result.current.choose('terminal'); });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(confirm.mock.calls[1][0].message).toContain('sleep');
  expect(calls.map((c) => c.body)).toEqual([
    {},
    { end: true, endSeen: 'first' },
    { conversation: 'terminal', seen: 'b@/conf' },
    { end: true, endSeen: 'second', conversation: 'terminal', seen: 'b@/conf' },
  ]);
});

it('keeps a refusal until it is closed or tried again', async () => {
  vi.useFakeTimers();
  answers = [json(409, { error: 'x', code: 'busy' })];
  const view = open();
  await act(async () => { await view.result.current.openCli(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(view.result.current.refusal).not.toBeNull();
  vi.useRealTimers();
});

it('tells an older harness apart from a CLI that has said nothing yet', async () => {
  answers = [json(409, { error: 'x', code: 'conversation_unknown', harnessSessionId: 'b', seen: 'b@' })];
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  expect(view.result.current.choosing).toMatchObject({ canTakeCli: false, oldHarness: true });
});

it.each([[true, 2], [false, 1]])('asks about the schedules before opening the CLI (agreed: %s)', async (agreed, requests) => {
  answers = [json(409, { error: 'x', code: 'schedules_active', schedules: ['look'] }), json(200, { windowId: 12 })];
  confirm.mockResolvedValue(agreed);
  const view = open();
  await act(async () => { await view.result.current.openCli(); });
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'schedules.cliWarning\nlook' }));
  expect(calls.map((c) => c.body)).toEqual([null, { endSchedules: true }].slice(0, requests));
  expect(view.result.current.refusal).toBeNull();
});

it('takes what is written in the CLI window\'s chat back with it, and leaves it there when the hub refuses', async () => {
  localStorage.setItem('azito.transcript.draft.window-12', 'half a sentence');
  const inCli = { ...session, windowId: 12 } as ChatSession;
  answers = [json(409, { error: 'x', code: 'busy' }), json(200, {})];
  const view = renderHook(() => useHandoff(inCli, () => {}));

  await act(async () => { await view.result.current.backToChat(); });
  expect(getDraft('window-12').text).toBe('half a sentence');

  await act(async () => { await view.result.current.backToChat(); });
  expect(getDraft('session-7').text).toBe('half a sentence');
  expect(getDraft('window-12').text).toBe('');
});

it('leaves an upload begun while going back under the key it ends under', async () => {
  const controller = new AbortController();
  vi.mocked(fetch).mockImplementationOnce(async () => {
    addUploads('window-13', [{ id: 'u', status: 'uploading', name: 'a', size: 1, mediaType: 'text/plain', previewUrl: null, progress: 0, controller }]);
    return json(200, {});
  });
  const view = renderHook(() => useHandoff({ ...session, windowId: 13 } as ChatSession, () => {}));

  await act(async () => { await view.result.current.backToChat(); });

  expect(getDraft('session-7').attachments).toEqual([]);
  expect(getDraft('window-13').attachments).toMatchObject([{ id: 'u', status: 'uploading' }]);
  expect(controller.signal.aborted).toBe(false);
});
