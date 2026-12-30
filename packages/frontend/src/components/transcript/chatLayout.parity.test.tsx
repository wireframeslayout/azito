// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from '../../i18n';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ChatSessionView from '../chat/ChatSessionView';
import ConversationView from './ConversationView';
import WindowChatPanel from './WindowChatPanel';

const state = vi.hoisted(() => ({
  detailMode: 'ready' as 'ready' | 'loading' | 'error',
  detail: {
    session: {
      id: 1, taskId: null, projectId: 2, serverName: 's', harness: 'claude', hasTerminal: true, harnessSessionId: 's1', cwd: '/work', configDir: null,
      model: null, effort: null, permissionMode: 'bypassPermissions', owner: 'chat', generation: 1, windowId: null,
      cliSessionId: null, runnerInstance: 0, title: 'A conversation', problem: null, createdAt: '', updatedAt: '', archivedAt: null,
      activity: 'idle', background: [], schedules: [], schedulesUnknown: false, applied: null, lastTurn: null, lastTurnId: null, lastTurnEndedAt: null, forkedFrom: null,
    },
    turns: [], requests: [], conversations: [], forks: [],
  } as never,
}));

vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => vi.fn().mockResolvedValue(false) }));
vi.mock('../chat/useSessions', () => ({
  useSessionDetail: () => {
    if (state.detailMode === 'loading') return { data: undefined, loading: true, error: null, refresh: vi.fn() };
    if (state.detailMode === 'error') return { data: undefined, loading: false, error: { error: 'boom' }, refresh: vi.fn() };
    return { data: state.detail, loading: false, error: null, refresh: vi.fn() };
  },
}));
vi.mock('../chat/useSessionStream', () => ({
  useSessionStream: () => ({ subscribe: () => () => {}, get: () => ({ text: '', tool: null }) }),
  useStreaming: () => ({ text: '', tool: null }),
}));
vi.mock('../chat/useSessionComposer', () => ({
  useSessionComposer: () => ({ submit: vi.fn(async () => null), upload: vi.fn(), searchFiles: vi.fn(), refusal: null }),
}));
vi.mock('../chat/useSessionControls', () => ({
  useSessionControls: () => ({ archive: vi.fn(), interrupt: vi.fn(), stopBackground: vi.fn(), resolve: vi.fn(), busy: false }),
}));
vi.mock('../chat/useHandoff', () => ({
  useHandoff: () => ({ serverName: 's', busy: false, choosing: null, refusal: null, dismiss: vi.fn(), openCli: vi.fn(), backToChat: vi.fn(), choose: vi.fn(), cancelChoice: vi.fn() }),
}));
vi.mock('../chat/SessionHeader', () => ({ default: () => null }));
vi.mock('../messages/panel/useMessagingView', () => ({ useMessagingView: () => ({ button: null, menuItem: null, dialog: null }) }));
vi.mock('../chat/SessionStatusLine', () => ({ default: () => null }));

const entry = (uuid: string, type: 'user' | 'assistant' | 'tool', timestamp: string, blocks: unknown[], model?: string) =>
  ({ uuid, type, timestamp, blocks, ...(model ? { model } : {}) });
const entries = [
  entry('u1', 'user', '2026-08-10T09:00:00.000Z', [{ kind: 'text', text: 'Please check' }]),
  entry('a1', 'assistant', '2026-08-10T09:00:00.000Z', [
    { kind: 'text', text: 'Checking now' },
    { kind: 'tool_use', name: 'Read', input: '{}', truncated: false },
    { kind: 'tool_use', name: 'Bash', input: '{}', truncated: false },
  ], 'claude-test'),
  entry('t1', 'tool', '2026-08-10T09:00:05.000Z', [
    { kind: 'tool_result', text: 'ok', truncated: false },
    { kind: 'tool_result', text: 'bad', truncated: false, isError: true },
  ]),
];
const page = (list: unknown[]) => ({ entries: list, nextOffset: 300, truncated: false, startOffset: 100, hasOlder: false });

let resolveAnswer: (url: string) => { status: number; body: unknown };

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage('ja');
  state.detailMode = 'ready';
  resolveAnswer = () => ({ status: 200, body: { resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url.includes('input-candidates')) return new Response(JSON.stringify({ candidates: [], state: 'ready' }), { status: 200 });
    if (url.includes('resolve-window')) {
      const { status, body } = resolveAnswer(url);
      return new Response(JSON.stringify(body), { status });
    }
    if (url.includes('/api/transcripts/') || url.includes('/transcript?')) return new Response(JSON.stringify(page(entries)), { status: 200 });
    return new Response(JSON.stringify(options?.method ? { ok: true } : {}), { status: 200 });
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const terminal = () => render(<ConversationView windowId={5} serverName="srv" sessionId="s1" agentType="claude" paneId="%1" agentDetected />);
const headless = () => render(<HotkeyProvider><ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} /></HotkeyProvider>);
const logGroups = (log: HTMLElement) => Array.from(log.querySelectorAll('.thread-group')).map((group) => group.outerHTML);

describe('the same conversation drawn by both entry points', () => {
  it('has the same bubbles, answers and tool rows, with time and model once at the end of the group', async () => {
    const first = terminal();
    const terminalLog = await screen.findByRole('region', { name: '会話ログ' });
    await waitFor(() => expect(terminalLog.textContent).toContain('Checking now'));
    const fromTerminal = logGroups(terminalLog);
    const terminalParts = {
      userBubble: terminalLog.querySelector('.thread-group.is-user .thread-bubble') !== null,
      answer: terminalLog.querySelector('.thread-group .thread-answer') !== null,
      toolRow: terminalLog.querySelector('.tool-run summary')?.textContent ?? '',
      failures: terminalLog.querySelector('.tool-run-errors')?.textContent ?? '',
      metas: Array.from(terminalLog.querySelectorAll('.thread-meta')).map((meta) => meta.textContent ?? ''),
    };
    first.unmount();

    const second = headless();
    const headlessLog = await screen.findByRole('region', { name: '会話ログ' });
    await waitFor(() => expect(headlessLog.textContent).toContain('Checking now'));
    const fromHeadless = logGroups(headlessLog);
    const headlessParts = {
      userBubble: headlessLog.querySelector('.thread-group.is-user .thread-bubble') !== null,
      answer: headlessLog.querySelector('.thread-group .thread-answer') !== null,
      toolRow: headlessLog.querySelector('.tool-run summary')?.textContent ?? '',
      failures: headlessLog.querySelector('.tool-run-errors')?.textContent ?? '',
      metas: Array.from(headlessLog.querySelectorAll('.thread-meta')).map((meta) => meta.textContent ?? ''),
    };
    second.unmount();

    expect(fromHeadless).toEqual(fromTerminal);
    expect(terminalParts).toEqual(headlessParts);
    expect(terminalParts.userBubble).toBe(true);
    expect(terminalParts.answer).toBe(true);
    expect(terminalParts.toolRow).toContain('2 件の操作　読み取り 1、実行 1');
    expect(terminalParts.failures).toBe('失敗 1 件');
    expect(terminalParts.metas.filter((meta) => meta.includes('claude-test'))).toHaveLength(1);
  });

  it('draws the loading state in the same frame in both entry points', async () => {
    resolveAnswer = () => ({ status: 200, body: new Promise(() => {}) as never });
    const panel = render(<WindowChatPanel subagentSlot={null} windowId={5} serverName="srv" onOpenTerminal={() => {}} />);
    const terminalColumn = panel.container.querySelector('.transcript-thread > .transcript-column');
    expect(terminalColumn).not.toBeNull();
    expect(panel.container.querySelector('.transcript-bubble.transcript-thread')).not.toBeNull();
    const terminalLoadingStyle = (terminalColumn!.querySelector('div[style]') as HTMLElement | null)?.getAttribute('style');
    panel.unmount();

    state.detailMode = 'loading';
    const session = render(<HotkeyProvider><ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} /></HotkeyProvider>);
    const headlessColumn = session.container.querySelector('.transcript-thread > .transcript-column');
    expect(headlessColumn).not.toBeNull();
    expect(session.container.querySelector('.transcript-bubble.transcript-thread')).not.toBeNull();
    const headlessLoadingStyle = (headlessColumn!.querySelector('div[style]') as HTMLElement | null)?.getAttribute('style');
    expect(headlessLoadingStyle).toBe(terminalLoadingStyle);
  });

  it('draws an empty conversation with the same empty-state structure in both entry points', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('resolve-window')
      ? { resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true }
      : url.includes('input-candidates') ? { candidates: [], state: 'ready' } : page([])), { status: 200 })));
    const panel = render(<WindowChatPanel subagentSlot={null} windowId={5} serverName="srv" onOpenTerminal={() => {}} />);
    await waitFor(() => expect(panel.container.querySelector('.transcript-column h3')).not.toBeNull());
    const terminalHeadingStyle = panel.container.querySelector('.transcript-column h3')!.getAttribute('style');
    expect(panel.container.querySelector('.transcript-column > div[style*="text-align: center"]')).not.toBeNull();
    panel.unmount();

    const session = headless();
    await waitFor(() => expect(session.container.querySelector('.transcript-column h3')).not.toBeNull());
    expect(session.container.querySelector('.transcript-column h3')!.getAttribute('style')).toBe(terminalHeadingStyle);
    expect(session.container.querySelector('.transcript-column > div[style*="text-align: center"]')).not.toBeNull();
  });

  it('draws an unreadable conversation with the same error-state structure in both entry points', async () => {
    resolveAnswer = () => ({ status: 500, body: { error: 'boom' } });
    const panel = render(<WindowChatPanel subagentSlot={null} windowId={5} serverName="srv" onOpenTerminal={() => {}} />);
    await waitFor(() => expect(panel.container.querySelector('.transcript-column .chat-state-actions button')).not.toBeNull());
    expect(panel.container.querySelector('.transcript-column h3')!.getAttribute('style')).toBeTruthy();
    panel.unmount();

    state.detailMode = 'error';
    const session = render(<HotkeyProvider><ChatSessionView onOpenSession={() => {}} sessionId={1} onTitle={() => {}} /></HotkeyProvider>);
    expect(session.container.querySelector('.transcript-column .chat-state-actions button')).not.toBeNull();
    expect(session.container.querySelector('.transcript-column h3')!.getAttribute('style')).toBeTruthy();
  });
});
