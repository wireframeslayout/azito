// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import i18n from '../../i18n';
import ChatSessionView from './ChatSessionView';

const seen = vi.hoisted(() => ({
  session: { id: 1, number: 7, projectId: 2, serverName: 's', harnessSessionId: 'h', owner: 'chat', activity: 'waiting', title: null, forkedFrom: null, schedules: [], schedulesUnknown: false, hasTerminal: true },
  watched: null as Element | null,
}));
vi.mock('../../lib/watchedChats', () => ({ watchChat: (_id: number, element: Element) => { seen.watched = element; return () => {}; } }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../messages/panel/useMessagingView', () => ({ useMessagingView: () => ({ button: null, menuItem: null, dialog: null }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));
vi.mock('./useSessions', () => ({ useSessionDetail: () => ({ data: { session: seen.session, turns: [], conversations: [], forks: [] }, refresh: vi.fn() }) }));
vi.mock('./useSessionStream', () => ({ useSessionStream: () => ({}) }));
vi.mock('./useSessionComposer', () => ({ useSessionComposer: () => ({}) }));
vi.mock('./useSessionControls', () => ({ useSessionControls: () => ({}) }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTerminal: vi.fn() }) }));
vi.mock('./usePendingMessages', () => ({ usePendingMessages: () => ({ entries: [], queued: [], sending: false }) }));
vi.mock('./SessionActivity', () => ({ default: () => null }));
vi.mock('./SessionStatusLine', () => ({ default: () => null }));
vi.mock('./ConversationChoice', () => ({ ConversationChoice: () => null }));
vi.mock('../transcript/ChatComposer', () => ({ default: ({ readOnlyReason }: { readOnlyReason?: string }) => <p>{readOnlyReason}</p> }));

const t = (key: string, values?: Record<string, unknown>) => i18n.t(`transcript:${key}`, values) as string;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/terminal')) return new Response(JSON.stringify({ error: 'the CLI cannot be opened now' }), { status: 409 });
    return new Response(JSON.stringify(url.endsWith('/subagents')
      ? { sessionId: 'h', subagents: [{ id: 'a1', name: 'worker', description: 'task', agentType: 'Explore', model: null, status: 'unknown', toolUseId: null, startedAtMs: 1 }] }
      : { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false }));
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = () => {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("offers the same list, says when the covered parent waits for an answer, and does not count it as watched", async () => {
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />, { wrapper: HotkeyProvider });
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  fireEvent.click(screen.getByRole('button', { name: t('subagents.button', { count: 1 }) }));
  fireEvent.click(screen.getByRole('button', { name: /worker/ }));
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });

  expect(screen.getByText(t('subagents.readOnly'))).toBeInTheDocument();
  // What is watched is what the cover hides: a question under it is notified.
  expect(seen.watched).toHaveClass('chat-body-main', 'is-covered');
  expect(seen.watched).toHaveAttribute('inert');

  fireEvent.click(screen.getByRole('button', { name: t('subagents.waiting') }));
  expect(screen.queryByText(t('subagents.readOnly'))).toBeNull();
  expect(seen.watched).not.toHaveClass('is-covered');
});

it('shows why opening in the CLI was refused while a subagent is read', async () => {
  render(<ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} />, { wrapper: HotkeyProvider });
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  fireEvent.click(screen.getByRole('button', { name: t('subagents.button', { count: 1 }) }));
  fireEvent.click(screen.getByRole('button', { name: /worker/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('chat:cli.open') as string })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });

  const refusal = screen.getByRole('alert');
  expect(refusal).toHaveTextContent('the CLI cannot be opened now');
  expect(refusal.closest('[inert]')).toBeNull();
  expect(screen.getByText(t('subagents.readOnly'))).toBeInTheDocument();
});
