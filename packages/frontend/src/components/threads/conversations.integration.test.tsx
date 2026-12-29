// The real conversation view: one conversation in two places, and a dialog of a conversation that is no longer in front.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ChatSessionView from '../chat/ChatSessionView';
import { forgetDrafts } from '../transcript/composerDraftStore';
import ConversationLayers from './ConversationLayers';
import type { ThreadConversation } from './threadTypes';

const composers = vi.hoisted(() => [] as { submit: (text: string) => Promise<unknown>; draftKey: string }[]);

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../api/wsUrl', () => ({ openSocket: () => () => {} }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [] }) }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../chat/useHandoff', () => ({ useHandoff: () => ({ openCli: vi.fn(), refusal: null, choosing: null }) }));
vi.mock('../chat/HandoffRefusal', () => ({ default: () => null }));
vi.mock('../chat/ConversationChoice', () => ({ ConversationChoice: () => null }));
vi.mock('../chat/SessionStatusLine', () => ({ default: () => null }));
vi.mock('../transcript/TranscriptLog', () => ({ NO_OLDER_ENTRIES: {}, default: () => null }));
vi.mock('../transcript/ChatComposer', () => ({ default: (props: (typeof composers)[number]) => { composers.push(props); return null; } }));

const session = (id: number) => ({
  id, number: id + 30, projectId: 1, serverName: 'local', activity: 'idle', title: `Talk ${id}`, harnessSessionId: `h${id}`, owner: 'chat',
  forkedFrom: null, schedules: [], schedulesUnknown: false, archivedAt: null, problem: null, model: null, effort: null, permissionMode: 'default', cwd: '/w',
});
const calls = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route);

beforeEach(async () => {
  localStorage.clear();
  forgetDrafts();
  composers.length = 0;
  await i18n.changeLanguage('en');
  vi.mocked(callApiWithStatus).mockReset().mockImplementation((async (route: string, args?: { params?: { id: string } }) => {
    if (route === 'GET /api/sessions/:id') {
      return { status: 200, body: { session: session(Number(args!.params!.id)), turns: [], requests: [], conversations: [], forks: [] } };
    }
    if (route === 'POST /api/sessions/:id/turns') return { status: 202, body: {} };
    return { status: 200, body: {} };
  }) as never);
});
afterEach(cleanup);

it('sends a message once when the conversation is in two places', async () => {
  render(
    <HotkeyProvider>
      <ChatSessionView sessionId={1} onTitle={() => {}} onOpenSession={() => {}} />
      <ChatSessionView sessionId={1} onTitle={() => {}} onOpenSession={() => {}} />
    </HotkeyProvider>,
  );
  await act(async () => {});
  const inputs = composers.filter((composer) => composer.draftKey === 'session-1');
  await act(async () => { await inputs.at(-1)!.submit('once'); });
  expect(calls('POST /api/sessions/:id/turns')).toHaveLength(1);
});

it('keeps a dialog left open acting on its own conversation after another is chosen', async () => {
  const conversations = [{ id: 1 }, { id: 2 }] as ThreadConversation[];
  const layers = (selected: number) => (
    <HotkeyProvider>
      <ConversationLayers conversations={conversations} selected={selected} isVisible idPrefix="t" threadTitle="Thread" onOpenSession={() => {}} />
    </HotkeyProvider>
  );
  const view = render(layers(1));
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat actions' })); });
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' })); });
  view.rerender(layers(2));
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  expect(calls('PATCH /api/sessions/:id').map(([, args]) => (args as unknown as { params: { id: string } }).params.id)).toEqual(['1']);
});
