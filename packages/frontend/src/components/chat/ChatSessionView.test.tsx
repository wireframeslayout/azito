// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { forgetDrafts, getDraft, writeDraft } from '../transcript/composerDraftStore';
import ChatSessionView from './ChatSessionView';

const seen = vi.hoisted(() => ({
  handoff: undefined as unknown,
  type: 'local',
  owner: 'chat',
  onOpenCli: undefined as unknown,
  onShow: undefined as undefined | ((id: string) => void),
  onArchive: undefined as undefined | (() => void),
  failure: null as string | null,
  feed: {} as Record<string, unknown>,
  log: {} as Record<string, unknown>,
  composer: {} as Record<string, unknown>,
  dialog: null as null | { name: string; onClose: () => void },
  session: { id: 1, number: 7, projectId: 2, serverName: 's', activity: 'idle', title: null as string | null, harnessSessionId: 's1', forkedFrom: null, schedules: [] as unknown[], schedulesUnknown: false, hasTerminal: true },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: { number?: number }) => (key === 'untitled' ? `チャット W-${values?.number}` : key) }),
}));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 's', type: seen.type }] }) }));
const { confirmed, archived } = vi.hoisted(() => ({ confirmed: vi.fn(), archived: vi.fn() }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirmed }));
vi.mock('./useSessions', () => ({
  useSessionDetail: () => ({ data: { session: { ...seen.session, owner: seen.owner }, turns: [], conversations: [], forks: [] }, refresh: vi.fn() }),
}));
vi.mock('./useSessionTranscript', () => ({ useSessionTranscript: () => ({ logRef: { current: null }, feed: { entries: [], ...seen.feed }, failure: seen.failure }) }));
vi.mock('./useSessionStream', () => ({ useSessionStream: () => ({}) }));
vi.mock('./useSessionComposer', () => ({ useSessionComposer: () => ({}) }));
vi.mock('./useSessionControls', () => ({ useSessionControls: () => ({ archive: archived }) }));
vi.mock('./SessionSchedules', () => ({ default: () => null }));
vi.mock('../messages/panel/useMessagingView', () => ({ useMessagingView: () => ({ button: null, menuItem: null, dialog: null }) }));
vi.mock('./useHandoff', () => ({ useHandoff: () => ({ openCli: vi.fn(), refusal: null, choosing: null }) }));
vi.mock('../transcript/TranscriptLog', () => ({
  NO_OLDER_ENTRIES: {},
  default: (props: Record<string, unknown>) => { seen.log = props; return null; },
}));
vi.mock('../transcript/ChatComposer', () => ({ default: (props: Record<string, unknown>) => { seen.composer = props; return null; } }));
vi.mock('./ForkDialog', () => ({ default: (props: { name: string; onClose: () => void }) => { seen.dialog = props; return null; } }));
vi.mock('./SessionStatusLine', () => ({ default: () => null }));
vi.mock('./SessionSettingsDialog', () => ({ default: () => null }));
vi.mock('./SessionHeader', () => ({
  default: ({ onOpenCli, onArchive, onShow, capabilities }: { onOpenCli?: () => void; onArchive: () => void; onShow: (id: string) => void; capabilities: { handoff: unknown } }) => {
    seen.onShow = onShow; seen.onOpenCli = onOpenCli; seen.onArchive = onArchive; seen.handoff = capabilities.handoff; return null;
  },
}));

afterEach(() => {
  cleanup();
  seen.failure = null;
  seen.feed = {};
  seen.dialog = null;
});

it.each(['agent_unreachable', 'agent_outdated', 'agent_bad_response', 'transcript_unreadable', 'unsupported_server'])('says why the text cannot be read (%s)', (reason) => {
  seen.failure = reason;
  seen.feed = { error: reason };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(seen.log.errorDescription).toBe(`transcriptFailure.${reason}`);
  expect(screen.queryByRole('status')).toBeNull();
});

it('keeps the text and says it beside it when only what follows cannot be read', () => {
  seen.failure = 'agent_unreachable';
  seen.feed = { loading: false, error: null, notFound: false };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(screen.getByRole('status').textContent).toContain('transcriptFailure.agent_unreachable');
});

it('offers to look again for a record that is missing', () => {
  const retry = vi.fn();
  seen.failure = 'conversation_missing';
  seen.feed = { loading: false, error: null, notFound: true, retry };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  render(<>{seen.log.notFoundAction as ReactNode}</>);
  fireEvent.click(screen.getByRole('button', { name: 'retry' }));
  expect(retry).toHaveBeenCalled();
});

it('says beside the text that the record is no longer found', () => {
  seen.failure = 'conversation_missing';
  seen.feed = { loading: false, error: null, notFound: false };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(screen.getByRole('status').textContent).toContain('transcriptFailure.conversation_missing');
});

it('says the record is missing on a screen of its own', () => {
  seen.failure = 'conversation_missing';
  seen.feed = { loading: false, error: null, notFound: true };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(seen.log).toMatchObject({ notFoundTitle: 'transcriptMissing.title', notFoundDescription: 'transcriptMissing.description' });
});

it.each(['local', 'agent'])('offers the CLI for a conversation on a %s server', (type) => {
  seen.type = type;
  seen.owner = 'chat';
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(seen.onOpenCli).toBeDefined();
});

it('does not offer the CLI for a harness that has none', () => {
  seen.owner = 'chat';
  seen.session = { ...seen.session, hasTerminal: false };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(seen.handoff).toBeNull();
  seen.session = { ...seen.session, hasTerminal: true };
});

it('does not offer the CLI when the conversation is already shown in the terminal', () => {
  seen.owner = 'cli';
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(seen.onOpenCli).toBeUndefined();
});

it('still offers the CLI when the chat process does not own the conversation', () => {
  seen.owner = 'none';
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(seen.onOpenCli).toBeDefined();
});

it('names an untitled tab with its W-number once the conversation is read', () => {
  seen.session = { ...seen.session, title: null };
  const onTitle = vi.fn();
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={onTitle} />);
  expect(onTitle).toHaveBeenLastCalledWith('チャット W-7');
});

it('names a titled tab after its title', () => {
  seen.session = { ...seen.session, title: '調べもの' };
  const onTitle = vi.fn();
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={onTitle} />);
  expect(onTitle).toHaveBeenLastCalledWith('調べもの');
});

it('puts what was written after `/fork` back into the input when the dialog is cancelled, in front of what was written since', () => {
  forgetDrafts();
  localStorage.clear();
  seen.feed = { entries: [{ uuid: 'a1', type: 'assistant', timestamp: null, blocks: [], turnEnd: true }] };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  const [fork] = seen.composer.actions as { run: (argument: string) => string | null }[];
  act(() => { fork.run('a long\nrequest'); });
  expect(seen.dialog!.name).toBe('a long\nrequest');
  writeDraft('session-1', 'typed since');
  act(() => seen.dialog!.onClose());
  expect(getDraft('session-1').text).toBe('/fork a long\nrequest\n\ntyped since');
});

it('asks before archiving, saying what becomes of the schedules, and passes the agreement on', async () => {
  seen.owner = 'chat';
  seen.session = { ...seen.session, schedules: [{ id: 'a', description: 'look' }] };
  confirmed.mockResolvedValue(true);
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  await act(async () => { seen.onArchive!(); });
  expect(confirmed).toHaveBeenCalledWith(expect.objectContaining({ message: 'archiveMessage\n\nschedules.archiveWarning\nlook' }));
  expect(archived).toHaveBeenCalledWith(true, expect.any(Function));
});

it('says over an earlier record that the current conversation waits, and goes back to it', () => {
  seen.session = { ...seen.session, activity: 'waiting' };
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />);
  expect(screen.queryByText('conversations.waiting')).toBeNull();
  act(() => { seen.onShow!('earlier'); });
  expect(screen.getByRole('status').textContent).toContain('conversations.waiting');
  fireEvent.click(screen.getByRole('button', { name: 'conversations.goToCurrent' }));
  expect(screen.queryByText('conversations.waiting')).toBeNull();
  seen.session = { ...seen.session, activity: 'idle' };
});

