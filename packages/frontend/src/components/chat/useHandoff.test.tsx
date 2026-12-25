// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useHandoff } from './useHandoff';
import type { ChatSession } from './sessionTypes';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
const { confirm, showToast, openTerminal } = vi.hoisted(() => ({ confirm: vi.fn(), showToast: vi.fn(), openTerminal: vi.fn() }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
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

const session = { id: 7, projectId: 3, serverName: 'local' } as ChatSession;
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
  expect(showToast).toHaveBeenCalledWith('errors.busy_cli', { error: true });
  expect(openTerminal).not.toHaveBeenCalled();
});

it('goes back after the person agrees to end what runs in the CLI', async () => {
  answers = [json(409, { error: 'x', code: 'terminal_running', windowId: 12 }), json(200, {})];
  confirm.mockResolvedValue(true);
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  expect(calls.map((c) => c.body)).toEqual([{}, { end: true }]);
});

it('asks which conversation to go on with, and keeps the other answer already given', async () => {
  answers = [json(409, { error: 'x', code: 'terminal_running' }), json(409, { error: 'x', code: 'conversation_changed', harnessSessionId: 'b' }), json(200, {})];
  confirm.mockResolvedValue(true);
  const view = open();
  await act(async () => { await view.result.current.backToChat(); });
  expect(view.result.current.choosing).toBe(true);
  await act(async () => { await view.result.current.choose('terminal'); });
  expect(calls.at(-1)!.body).toEqual({ end: true, conversation: 'terminal' });
  expect(view.result.current.choosing).toBe(false);
});
