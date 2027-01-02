// The real conversation view: one conversation in two places, and one that is no longer in front.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiWithStatus, callApiWithStatusAt } from '../../api/contractClient';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ChatSessionView from '../chat/ChatSessionView';
import { forgetDrafts } from '../transcript/composerDraftStore';
import ConversationLayers from './ConversationLayers';
import type { ThreadConversation } from './threadTypes';

const composers = vi.hoisted(() => [] as { submit: (text: string) => Promise<unknown>; draftKey: string }[]);
/** The conversations whose live text is being received. */
const receiving = vi.hoisted(() => new Set<string>());

vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn(), callApiWithStatusAt: vi.fn() }));
vi.mock('../../api/wsUrl', () => ({
  openSocket: ({ sessionId }: { sessionId: string }) => {
    receiving.add(sessionId);
    return () => receiving.delete(sessionId);
  },
}));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [] }) }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../messages/panel/useMessagingView', () => ({ useMessagingView: () => ({ button: null, menuItem: null, dialog: null }) }));
vi.mock('../chat/useHandoff', () => ({ useHandoff: () => ({ openCli: vi.fn(), refusal: null, choosing: null }) }));
vi.mock('../chat/HandoffRefusal', () => ({ default: () => null }));
vi.mock('../chat/ConversationChoice', () => ({ ConversationChoice: () => null }));
vi.mock('../messages/panel/useMessagingView', () => ({ useMessagingView: () => ({ button: null, menuItem: null, dialog: null }) }));
vi.mock('../chat/SessionStatusLine', () => ({ default: () => null }));
vi.mock('../transcript/TranscriptLog', () => ({ NO_OLDER_ENTRIES: {}, default: () => null }));
vi.mock('../transcript/ChatComposer', () => ({ default: (props: (typeof composers)[number]) => { composers.push(props); return null; } }));

const session = (id: number) => ({
  id, number: id + 30, projectId: 1, serverName: 'local', activity: 'idle', title: `Talk ${id}`, harnessSessionId: `h${id}`, hasTerminal: true, owner: 'chat',
  forkedFrom: null, schedules: [], schedulesUnknown: false, archivedAt: null, problem: null, model: null, effort: null, permissionMode: 'default', cwd: '/w',
});
/** How often each conversation's text and subagents have been asked for. */
const reads = (id: number) => [
  vi.mocked(callApiWithStatusAt).mock.calls.filter(([, path]) => String(path).startsWith(`/sessions/${id}/transcript?`)).length,
  vi.mocked(callApiWithStatus).mock.calls.filter(([route, args]) => route === 'GET /api/sessions/:id/subagents'
    && (args as unknown as { params: { id: string } }).params.id === String(id)).length,
];
const NO_GUARD = { onPointerDownCapture: () => {}, onPointerCancelCapture: () => {}, onKeyDownCapture: () => {}, onClickCapture: () => {} };
/** Where the conversations' buttons are put. */
const place = document.body.appendChild(document.createElement('span'));
const layers = (selected: number, isVisible = true) => (
  <HotkeyProvider>
    <ConversationLayers
      conversations={[{ id: 1 }, { id: 2 }] as ThreadConversation[]} selected={selected} isVisible={isVisible}
      idPrefix="t" threadTitle="Thread" onOpenSession={() => {}} hasRow headerSlot={{ buttons: place, menu: { current: null }, setMenuItems: null, press: NO_GUARD }}
    />
  </HotkeyProvider>
);
const calls = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route);

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  forgetDrafts();
  composers.length = 0;
  receiving.clear();
  vi.mocked(callApiWithStatusAt).mockReset().mockImplementation((async () => (
    { status: 200, body: { entries: [], nextOffset: 0, startOffset: 0, hasOlder: false } }
  )) as never);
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
  const view = render(layers(1));
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat actions: Talk 1 W-31' })); });
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' })); });
  view.rerender(layers(2));
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  expect(calls('PATCH /api/sessions/:id').map(([, args]) => (args as unknown as { params: { id: string } }).params.id)).toEqual(['1']);
});

it('stops reading and receiving a conversation that is not seen', async () => {
  vi.useFakeTimers();
  const pass = () => act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  const view = render(layers(1));
  await pass();
  view.rerender(layers(2));
  await pass();
  expect([...receiving]).toEqual(['2']);
  const [behind, front] = [reads(1), reads(2)];
  await pass();
  expect(reads(1)).toEqual(behind);
  reads(2).forEach((count, i) => expect(count).toBeGreaterThan(front[i]));

  // The thread's tab goes behind another one: nothing of it is seen.
  view.rerender(layers(2, false));
  await pass();
  const hidden = reads(2);
  await pass();
  expect([...receiving]).toEqual([]);
  expect(reads(2)).toEqual(hidden);

  view.rerender(layers(1));
  await pass();
  expect([...receiving]).toEqual(['1']);
  reads(1).forEach((count, i) => expect(count).toBeGreaterThan(behind[i]));
  vi.useRealTimers();
});
