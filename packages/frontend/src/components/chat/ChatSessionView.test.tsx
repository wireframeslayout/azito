// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatSessionView from './ChatSessionView';

const seen = vi.hoisted(() => ({
  type: 'local',
  owner: 'chat',
  onOpenCli: undefined as unknown,
  failure: null as string | null,
  feed: {} as Record<string, unknown>,
  log: {} as Record<string, unknown>,
  session: { id: 1, number: 7, projectId: 2, serverName: 's', activity: 'idle', title: null as string | null, harnessSessionId: 's1', forkedFrom: null },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: { number?: number }) => (key === 'untitled' ? `チャット W-${values?.number}` : key) }),
}));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 's', type: seen.type }] }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));
vi.mock('./useSessions', () => ({
  useSessionDetail: () => ({ data: { session: { ...seen.session, owner: seen.owner }, turns: [], conversations: [], forks: [] }, refresh: vi.fn() }),
}));
vi.mock('./useSessionTranscript', () => ({ useSessionTranscript: () => ({ logRef: { current: null }, feed: { entries: [], ...seen.feed }, failure: seen.failure }) }));
vi.mock('./useSessionStream', () => ({ useSessionStream: () => ({}) }));
vi.mock('./useSessionComposer', () => ({ useSessionComposer: () => ({}) }));
vi.mock('./useSessionControls', () => ({ useSessionControls: () => ({}) }));
vi.mock('./useHandoff', () => ({ useHandoff: () => ({ openCli: vi.fn(), refusal: null, choosing: null }) }));
vi.mock('../transcript/TranscriptLog', () => ({
  NO_OLDER_ENTRIES: {},
  default: (props: Record<string, unknown>) => { seen.log = props; return null; },
}));
vi.mock('../transcript/ChatComposer', () => ({ default: () => null }));
vi.mock('./SessionStatusLine', () => ({ default: () => null }));
vi.mock('./SessionSettingsDialog', () => ({ default: () => null }));
vi.mock('./SessionHeader', () => ({ default: ({ onOpenCli }: { onOpenCli?: () => void }) => { seen.onOpenCli = onOpenCli; return null; } }));

afterEach(() => {
  cleanup();
  seen.failure = null;
  seen.feed = {};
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
