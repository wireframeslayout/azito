// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatSessionView from './ChatSessionView';

const seen = vi.hoisted(() => ({ type: 'local', onOpenCli: undefined as unknown }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 's', type: seen.type }] }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));
vi.mock('./useSessions', () => ({
  useSessionDetail: () => ({ data: { session: { id: 1, projectId: 2, serverName: 's', owner: 'chat', activity: 'idle' }, turns: [], conversations: [] }, refresh: vi.fn() }),
}));
vi.mock('./useSessionTranscript', () => ({ useSessionTranscript: () => ({ logRef: { current: null }, feed: { entries: [] } }) }));
vi.mock('./useSessionStream', () => ({ useSessionStream: () => ({}) }));
vi.mock('./useSessionComposer', () => ({ useSessionComposer: () => ({}) }));
vi.mock('./useSessionControls', () => ({ useSessionControls: () => ({}) }));
vi.mock('./useHandoff', () => ({ useHandoff: () => ({ openCli: vi.fn(), refusal: null, choosing: null }) }));
vi.mock('../transcript/useChatCommands', () => ({ useChatCommands: () => [] }));
vi.mock('../transcript/TranscriptLog', () => ({ default: () => null }));
vi.mock('../transcript/ChatComposer', () => ({ default: () => null }));
vi.mock('./SessionStatusLine', () => ({ default: () => null }));
vi.mock('./SessionSettingsDialog', () => ({ default: () => null }));
vi.mock('./SessionHeader', () => ({ default: ({ onOpenCli }: { onOpenCli?: () => void }) => { seen.onOpenCli = onOpenCli; return null; } }));

afterEach(cleanup);

it.each([['local', true], ['agent', false]])('offers the CLI for a conversation on a %s server: %s', (type, offered) => {
  seen.type = type;
  render(<ChatSessionView sessionId={1} onTitle={() => {}} />);
  expect(seen.onOpenCli !== undefined).toBe(offered);
});
