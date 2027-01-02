// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SessionActivity from './SessionActivity';
import { headlessCapabilities } from '../transcript/chatCapabilities';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }),
}));

const SNAPSHOT = { text: '', tool: null };
const STOP = { asked: false, disabled: false, stop: async () => {} };
const STREAM = { subscribe: () => () => {}, get: () => SNAPSHOT };

afterEach(cleanup);

const detail = (notice: unknown) => ({
  session: { id: 1, activity: 'idle', owner: 'chat', problem: null, archivedAt: null, background: [], schedules: [], schedulesUnknown: false },
  turns: [{ id: 1, state: 'completed', reason: null, resolution: null, notices: [notice], text: null }],
  requests: [], conversations: [],
}) as never;

it.each(['hub_address_local', 'hub_unreachable', 'agent_outdated', 'failed'])('says that the chat was started without the wiki, and why (%s)', (reason) => {
  render(<SessionActivity onScreen detail={detail({ kind: 'tools_unavailable', reason })} entries={[]} pending={{ entries: [], sendingEntryId: null, queued: [], sending: false }} stream={STREAM as never} controls={{} as never} onSettled={() => {}} stopSchedules={STOP} capabilities={headlessCapabilities('chat', true)} />);
  expect(screen.getByText(`notices.toolsUnavailable.${reason}`)).toBeInTheDocument();
});

const show = (value: never) => render(<SessionActivity onScreen detail={value} entries={[]} pending={{ entries: [], sendingEntryId: null, queued: [], sending: false }} stream={STREAM as never} controls={{} as never} onSettled={() => {}} stopSchedules={STOP} capabilities={headlessCapabilities('chat', true)} />);

it.each([
  [{ kind: 'schedules_lost', descriptions: ['look'] }, 'notices.schedulesLost'],
  [{ kind: 'schedules_unreadable' }, 'notices.schedulesUnreadable'],
  [{ kind: 'request_refused', reason: 'no_hub' }, 'notices.requestRefused'],
  [{ kind: 'schedules_unsaved' }, 'notices.schedulesUnsaved'],
  [{ kind: 'schedules_uncounted' }, 'notices.schedulesUncounted'],
  [{ kind: 'schedules_copied' }, 'notices.schedulesCopied'],
  [{ kind: 'schedules_stopped' }, 'notices.schedulesStopped'],
])('says what became of schedules and requests (%o)', (notice, key) => {
  show(detail(notice));
  expect(screen.getByText(key)).toBeInTheDocument();
});

it('leads from the notice of a fork to stopping what is scheduled', () => {
  const value = detail({ kind: 'schedules_copied' }) as unknown as { session: Record<string, unknown> };
  value.session.schedulesUnknown = true;
  const stop = vi.spyOn(STOP, 'stop');
  show(value as never);
  fireEvent.click(screen.getByRole('button', { name: 'schedules.stopAll' }));
  expect(stop).toHaveBeenCalled();
});

it.each([[false, 1], [true, 0]])('says that changed settings wait only for a wakeup (survives a restart: %s)', (survivesRestart, count) => {
  const settings = { model: null, effort: null, permissionMode: 'default' };
  const value = detail({ kind: 'schedules_unreadable' }) as unknown as { session: Record<string, unknown> };
  Object.assign(value.session, settings, { model: 'sonnet', applied: settings, schedules: [{ id: 'wakeup', survivesRestart }] });
  show(value as never);
  expect(screen.queryAllByText('notices.settingsAfterSchedule')).toHaveLength(count);
});

it('says that the earlier permission is still what runs', () => {
  const settings = { model: null, effort: null, permissionMode: 'default' };
  const value = detail({ kind: 'schedules_unreadable' }) as unknown as { session: Record<string, unknown> };
  Object.assign(value.session, settings, { applied: { ...settings, permissionMode: 'bypassPermissions' }, schedules: [] });
  show(value as never);
  expect(screen.getByText('notices.permissionPending')).toBeInTheDocument();
});

it('shows every message of a fork that was cut off before it could take them, in the order they were sent', () => {
  const turn = (id: number, text: string | null) => ({ id, state: 'failed', reason: 'fork_incomplete', resolution: null, notices: [], text });
  const cut = {
    session: { id: 1, activity: 'idle', owner: 'chat', problem: 'fork_incomplete', archivedAt: null, background: [], schedules: [], schedulesUnknown: false },
    turns: [turn(1, 'first message'), turn(2, null), turn(3, 'second message')], requests: [], conversations: [],
  } as never;
  render(<SessionActivity onScreen detail={cut} entries={[]} pending={{ entries: [], sendingEntryId: null, queued: [], sending: false }} stream={STREAM as never} controls={{} as never} onSettled={() => {}} stopSchedules={STOP} capabilities={headlessCapabilities('chat', true)} />);
  expect([...document.querySelectorAll('.fork-unsent')].map((line) => line.textContent)).toEqual(['first message', 'second message']);
});

it('says that a looser permission the running agent did not take applies from the next start', () => {
  const settings = { model: null, effort: null, permissionMode: 'bypassPermissions' };
  const value = detail({ kind: 'schedules_unreadable' }) as unknown as { session: Record<string, unknown> };
  Object.assign(value.session, settings, { applied: { ...settings, permissionMode: 'default' }, schedules: [] });
  show(value as never);
  expect(screen.getByText('notices.permissionNextStart')).toBeInTheDocument();
  expect(screen.queryByText('notices.permissionPending')).not.toBeInTheDocument();
});
