import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PromptInputBar from './PromptInputBar';
import ConversationView from './ConversationView';

const mocks = vi.hoisted(() => ({ api: vi.fn(), apiWithStatus: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api, apiWithStatus: mocks.apiWithStatus, uploadFile: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});
vi.mock('./useChatCommands', () => ({
  useChatCommands: () => [{ name: 'model', description: 'm', agentTypes: ['claude'], type: 'select', options: [{ value: 'opus', label: 'Opus' }], output: '/model ${value}' }],
}));
vi.mock('./useTranscriptFeed', () => ({
  useTranscriptFeed: () => ({ entries: [], loading: false, notFound: false, error: null, pendingInteraction: false, pendingQuestion: null, pendingContentIssue: null, older: { load: vi.fn(), loading: false, hasOlder: false, error: null }, retry: vi.fn(), setPendingQuestion: vi.fn(), recordedEntries: () => [], knownKeys: () => new Set<string>(), readNow: async () => true }),
}));

const echoTarget = () => ({
  controller: { echoes: [], begin: vi.fn(() => 'e'), addKnown: vi.fn(), accepted: vi.fn(), refused: vi.fn(), dismiss: vi.fn(), unknown: vi.fn(), reconcile: vi.fn(() => ({ echoes: [], handled: new Set<string>() })), clear: vi.fn() },
  knownKeys: () => null,
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollTo = () => {};
  mocks.apiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });
});

const bar = (props: Partial<React.ComponentProps<typeof PromptInputBar>> = {}) =>
  render(<PromptInputBar windowId={5} paneId="%1" draftKey="k" agentDetected contextHistory={[]} onSent={vi.fn()} windowEcho={echoTarget()} {...props} />);
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;

describe('chat input', () => {
  it('P0690: エージェントが起動していないかもしれないときは注意を出し、送信はできる', async () => {
    bar({ agentDetected: false });
    expect(screen.getByRole('note')).toHaveTextContent('promptBar.agentNotDetectedWarning');
    fireEvent.change(box(), { target: { value: 'hi' } });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }); });
    expect(mocks.apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it('P0691: コマンドの結果がチャットに出ないエージェントでは「/」始まりの間だけ端末を勧める', () => {
    bar({ slashCommandsVisibleInLog: false });
    expect(screen.queryByText('promptBar.slashCommandHint')).toBeNull();
    fireEvent.change(box(), { target: { value: '/zzz' } });
    expect(screen.getByText('promptBar.slashCommandHint')).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: 'zzz' } });
    expect(screen.queryByText('promptBar.slashCommandHint')).toBeNull();
  });

  it('P0696: 選択式のコマンドは2段目で値を選ぶとそのまま送り、Esc で1段戻る', async () => {
    bar({ agentType: 'claude' });
    fireEvent.change(box(), { target: { value: '/mo' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(screen.getByText('Opus')).toBeInTheDocument();
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByText('Opus')).toBeNull();
    expect(screen.getByText('/model')).toBeInTheDocument();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(mocks.apiWithStatus).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByText('Opus')); });
    expect(mocks.apiWithStatus).toHaveBeenCalledWith('/transcripts/window-input', { method: 'POST', body: JSON.stringify({ windowId: 5, paneId: '%1', text: '/model opus' }) });
  });

  it('P0697: サブエージェントの会話は入力欄を押せなくして理由を出す', async () => {
    render(<ConversationView windowId={5} sessionId="s" agentType="claude" paneId="%1" agentDetected subagentId="a" />);
    await act(async () => {});
    expect(box()).toBeDisabled();
    expect(document.body.textContent + box().placeholder).toContain('subagents.readOnly');
  });

  it('P0698: 入力欄の端末／チャット切り替えを押せる（表示スタイル切替は無い）', () => {
    const change = vi.fn();
    bar({ viewMode: 'chat', onChangeViewMode: change });
    fireEvent.click(screen.getByRole('tab', { name: 'terminal.viewMode.terminal' }));
    expect(change).toHaveBeenCalledWith('terminal');
    expect(screen.queryByRole('button', { name: /style|スタイル/i })).toBeNull();
  });
});
