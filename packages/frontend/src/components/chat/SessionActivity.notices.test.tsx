// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SessionActivity from './SessionActivity';
import { headlessCapabilities } from '../transcript/chatCapabilities';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }),
}));

const SNAPSHOT = { text: '', tool: null };
const STREAM = { subscribe: () => () => {}, get: () => SNAPSHOT };

afterEach(cleanup);

const detail = (notice: unknown) => ({
  session: { id: 1, activity: 'idle', owner: 'chat', problem: null, archivedAt: null, background: [] },
  turns: [{ id: 1, state: 'completed', reason: null, resolution: null, notices: [notice], text: null }],
  requests: [], conversations: [],
}) as never;

it.each(['hub_address_local', 'hub_unreachable', 'agent_outdated', 'failed'])('says that the chat was started without the wiki, and why (%s)', (reason) => {
  render(<SessionActivity detail={detail({ kind: 'tools_unavailable', reason })} entries={[]} pending={{ entries: [], sendingEntryId: null, queued: [], sending: false }} stream={STREAM as never} controls={{} as never} onSettled={() => {}} capabilities={headlessCapabilities('chat')} />);
  expect(screen.getByText(`notices.toolsUnavailable.${reason}`)).toBeInTheDocument();
});

it('shows every message of a fork that was cut off before it could take them, in the order they were sent', () => {
  const turn = (id: number, text: string | null) => ({ id, state: 'failed', reason: 'fork_incomplete', resolution: null, notices: [], text });
  const cut = {
    session: { id: 1, activity: 'idle', owner: 'chat', problem: 'fork_incomplete', archivedAt: null, background: [] },
    turns: [turn(1, 'first message'), turn(2, null), turn(3, 'second message')], requests: [], conversations: [],
  } as never;
  render(<SessionActivity detail={cut} entries={[]} pending={{ entries: [], sendingEntryId: null, queued: [], sending: false }} stream={STREAM as never} controls={{} as never} onSettled={() => {}} capabilities={headlessCapabilities('chat')} />);
  expect([...document.querySelectorAll('.fork-unsent')].map((line) => line.textContent)).toEqual(['first message', 'second message']);
});
