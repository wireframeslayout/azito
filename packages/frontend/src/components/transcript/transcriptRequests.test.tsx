// @vitest-environment jsdom
// What the chat of a window sends, to the letter: the URL (with the order of its query), the method and the body.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../../i18n';
import ConversationView from './ConversationView';
import PromptInputBar from './PromptInputBar';
import SubagentChat from './SubagentChat';
import WindowChatPanel from './WindowChatPanel';
import WindowStopButton from './WindowStopButton';

const echoTarget = () => ({
  controller: { echoes: [], begin: vi.fn(() => 'e'), addKnown: vi.fn(), accepted: vi.fn(), refused: vi.fn(), dismiss: vi.fn(), unknown: vi.fn(), reconcile: vi.fn(() => ({ echoes: [], handled: new Set<string>() })), clear: vi.fn() },
  knownKeys: () => null,
});

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

type Sent = [url: string, method: string | undefined, body: string | undefined];
let sent: Sent[];
let answer: (url: string) => unknown;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  answer = () => ({ entries: [], nextOffset: 7, truncated: false, startOffset: 3, hasOlder: false });
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url.includes('/api/transcripts/')) sent.push([url, options?.method, options?.body as string | undefined]);
    return new Response(JSON.stringify(url.includes('chat-commands') ? { commands: [] } : answer(url)), { status: 200 });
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

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("reads a subagent's entries", async () => {
  render(<ConversationView windowId={5} sessionId="s 1" agentType="claude" paneId="%1" agentDetected subagentId="a/1" />);
  await pass(2100);
  await pass(2100);
  expect(sent.slice(0, 2)).toEqual([
    ['/api/transcripts/windows/5/subagents/a%2F1/entries?sessionId=s%201&', undefined, undefined],
    ['/api/transcripts/windows/5/subagents/a%2F1/entries?sessionId=s%201&offset=7', undefined, undefined],
  ]);
});

it('lists the subagents', async () => {
  answer = (url) => (url.includes('/subagents?') ? { sessionId: 's 1', subagents: [] } : { entries: [], nextOffset: 7, truncated: false, startOffset: 3, hasOlder: false });
  render(<SubagentChat windowId={5} sessionId="s 1" agentType="claude" paneId="%1" agentDetected onParentChanged={() => {}} />);
  await pass(50);
  expect(sent).toContainEqual(['/api/transcripts/windows/5/subagents?sessionId=s%201', undefined, undefined]);
});

it('asks which conversation a window is in', async () => {
  answer = () => ({ resolved: false, agentDetected: false, reason: 'no_recent_session' });
  render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
  await pass(50);
  expect(sent).toEqual([['/api/transcripts/resolve-window?windowId=5', undefined, undefined]]);
});

it('types a message into the window', async () => {
  answer = () => ({ ok: true });
  render(<PromptInputBar windowId={5} paneId="%1" draftKey="k" agentDetected contextHistory={[]} onSent={() => {}} windowEcho={echoTarget()} />);
  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'hello' } });
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true }); });
  expect(sent).toEqual([['/api/transcripts/window-input', 'POST', '{"windowId":5,"paneId":"%1","text":"hello"}']]);
});

it('interrupts the agent', async () => {
  answer = () => ({ ok: true });
  render(<WindowStopButton windowId={5} paneId="%1" />);
  await act(async () => { fireEvent.click(screen.getAllByRole('button')[0]); });
  expect(sent).toEqual([['/api/transcripts/window-signal', 'POST', '{"windowId":5,"paneId":"%1","action":"interrupt"}']]);
});
