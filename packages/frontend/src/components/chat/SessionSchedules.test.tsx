// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Pending } from './pendingMessages';
import SessionSchedules from './SessionSchedules';
import type { ChatSession, SessionDetail } from './sessionTypes';
import { useStopSchedules } from './useStopSchedules';

vi.mock('react-i18next', async (importOriginal) => {
  // A text of the dictionaries is its key and the language.
  const t = (key: string, options?: { lng?: string }) => (key === 'schedules.stopMessage' ? `${key}.${options?.lng ?? 'en'}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

type Schedule = ChatSession['schedules'][number];
const schedule = (change: Partial<Schedule>): Schedule => ({
  id: 'a', description: 'check the mail', humanSchedule: 'Every 2 hours', recurring: true,
  nextFireAt: Date.now() + 60_000, expiresAt: Date.now() + 1_000_000, survivesRestart: true, ...change,
});
const STOP = { asked: false, disabled: false, stop: async () => {} };
const show = (schedules: Schedule[], schedulesUnknown = false, stop = STOP) => render(
  <SessionSchedules session={{ schedules, schedulesUnknown } as ChatSession} stop={stop} />,
);
const rows = () => screen.queryAllByRole('listitem').map((row) => row.textContent);

it('lists what is scheduled with its next time, and how often', () => {
  show([schedule({}), schedule({ id: 'b', description: 'see the build', recurring: false, humanSchedule: '' })]);
  expect(rows()).toEqual(['check the mailschedules.next ・ Every 2 hours', 'see the buildschedules.next ・ schedules.once']);
});

it('says only how often where the next time is not known', () => {
  show([schedule({ nextFireAt: null })]);
  expect(rows()).toEqual(['check the mailEvery 2 hours']);
});

it('shows nothing with nothing scheduled', () => {
  const { container } = show([]);
  expect(container).toBeEmptyDOMElement();
});

it('says that the state cannot be checked, and still offers to stop', () => {
  show([], true);
  expect(screen.getByRole('status')).toHaveTextContent('schedules.unknown');
  expect(screen.getByRole('button', { name: 'schedules.stopAll' })).toBeEnabled();
});

it('cannot be pressed again while the request is being worked on, and keeps what is left', () => {
  show([schedule({})], false, { ...STOP, asked: true });
  expect(screen.getByRole('button', { name: 'schedules.asked' })).toBeDisabled();
  expect(rows()).toHaveLength(1);
});

const NOTHING: Pending = { entries: [], sendingEntryId: null, queued: [], sending: false };
const detail = (turns: { state: string; text: string | null }[] = []) => ({ turns }) as unknown as SessionDetail;

it.each([[true, 1], [false, 0]])('sends the request only once confirmed (%s)', async (agreed, sent) => {
  confirm.mockResolvedValue(agreed);
  const send = vi.fn(async () => {});
  const view = renderHook(() => useStopSchedules(detail(), NOTHING, false, send));
  await act(async () => { await view.result.current.stop(); });
  expect(send).toHaveBeenCalledTimes(sent);
  if (sent) expect(send).toHaveBeenCalledWith('schedules.stopMessage.en');
});

it.each([
  ['being answered', detail([{ state: 'running', text: 'schedules.stopMessage.en' }]), NOTHING, true],
  ['waiting its turn', detail(), { ...NOTHING, queued: [{ key: 'k', text: 'schedules.stopMessage.en', state: 'waiting' }] } as Pending, true],
  ['asked in the other language', detail([{ state: 'running', text: 'schedules.stopMessage.ja' }]), NOTHING, true],
  ['answered', detail([{ state: 'completed', text: 'schedules.stopMessage.en' }]), NOTHING, false],
])('is asked for while the message is %s: %#', (_name, value, pending, asked) => {
  const view = renderHook(() => useStopSchedules(value, pending, false, async () => {}));
  expect(view.result.current.asked).toBe(asked);
});

it('has a button that stops', () => {
  const stop = vi.fn(async () => {});
  show([schedule({})], false, { ...STOP, stop });
  fireEvent.click(screen.getByRole('button', { name: 'schedules.stopAll' }));
  expect(stop).toHaveBeenCalled();
});
