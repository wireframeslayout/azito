// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatSessionView from './ChatSessionView';

const seen = vi.hoisted(() => ({
  type: 'local',
  owner: 'chat',
  onOpenCli: undefined as unknown,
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
vi.mock('./useSessionTranscript', () => ({ useSessionTranscript: () => ({ logRef: { current: null }, feed: { entries: [] } }) }));
vi.mock('./useSessionStream', () => ({ useSessionStream: () => ({}) }));
vi.mock('./useSessionComposer', () => ({ useSessionComposer: () => ({}) }));
vi.mock('./useSessionControls', () => ({ useSessionControls: () => ({}) }));
vi.mock('./useHandoff', () => ({ useHandoff: () => ({ openCli: vi.fn(), refusal: null, choosing: null }) }));
vi.mock('../transcript/TranscriptLog', () => ({ default: () => null }));
vi.mock('../transcript/ChatComposer', () => ({ default: () => null }));
vi.mock('./SessionStatusLine', () => ({ default: () => null }));
vi.mock('./SessionSettingsDialog', () => ({ default: () => null }));
vi.mock('./SessionHeader', () => ({ default: ({ onOpenCli }: { onOpenCli?: () => void }) => { seen.onOpenCli = onOpenCli; return null; } }));

afterEach(cleanup);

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
