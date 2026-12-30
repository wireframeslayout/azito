// @vitest-environment jsdom
// Forking from the screen: the dialog, what a fork shows of what it took over, `/fork`, and the list.
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ChatComposer from '../transcript/ChatComposer';
import ReplyActions from '../transcript/ReplyActions';
import TranscriptLog, { NO_OLDER_ENTRIES } from '../transcript/TranscriptLog';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import { familyOrder } from './familyOrder';
import ForkDialog from './ForkDialog';
import type { ChatSession, SessionDetail } from './sessionTypes';
import { useForkView } from './useForkView';

const seen = vi.hoisted(() => ({
  folders: [] as { cwd: string; branch: string | null; isProjectFolder: boolean }[],
  refusal: null as { error: string } | null,
  refresh: vi.fn(),
  uncommitted: 2 as number | null,
  mobile: false,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
    i18n: { language: 'ja' },
  }),
}));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => seen.mobile }));
vi.mock('../../api/contractClient', () => ({
  callApiWithStatus: vi.fn(async () => ({ status: 200, body: { uncommitted: seen.uncommitted } })),
}));
vi.mock('./useStartFolders', () => ({
  useStartFolders: () => ({ folders: seen.folders, refusal: seen.refusal, loading: false, foldersLoading: false, error: null, refresh: seen.refresh }),
  folderName: (cwd: string) => cwd,
}));

beforeEach(() => {
  seen.folders = [{ cwd: '/p', branch: 'main', isProjectFolder: true }, { cwd: '/w', branch: 'other', isProjectFolder: false }];
  seen.refusal = null;
  seen.uncommitted = 2;
  seen.mobile = false;
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const session = (over: Partial<ChatSession> = {}) => ({
  id: 1, number: 7, projectId: 2, serverName: 's', title: 'Source', cwd: '/p', updatedAt: '2026-01-01 00:00:00', forkedFrom: null, ...over,
}) as ChatSession;

function dialog(submit = vi.fn(async () => ({ session: session({ id: 2 }) })), name = '') {
  const onForked = vi.fn();
  const onOpenMade = vi.fn();
  render(<HotkeyProvider><ForkDialog session={session()} name={name} sending={false} submit={submit} onForked={onForked} onOpenMade={onOpenMade} onClose={vi.fn()} /></HotkeyProvider>);
  return { submit, onForked, onOpenMade };
}

const choose = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'folder' }), { target: { value } });
const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'fork.submit' })); });

describe('the dialog a fork is made from', () => {
  it('forks into the same folder unless another is chosen, and says what that means', async () => {
    const { submit, onForked } = dialog();
    expect(screen.getByText('fork.sharedFiles')).toBeTruthy();
    await press();
    expect(submit).toHaveBeenCalledWith({ title: 'fork.defaultName {"name":"Source"}', cwd: undefined });
    expect(onForked).toHaveBeenCalled();
    choose('/w');
    expect(screen.getByText('fork.mayDiffer')).toBeTruthy();
    expect(await screen.findByText('fork.uncommitted {"count":2}')).toBeTruthy();
  });

  it('says when the changes could not be counted', async () => {
    seen.uncommitted = null;
    dialog();
    choose('/w');
    expect(await screen.findByText('fork.uncommittedUnknown')).toBeTruthy();
  });

  it('says why there is no worktree to choose, and still forks into the same folder', async () => {
    seen.folders = [seen.folders[0]];
    const { submit } = dialog();
    expect(screen.getByText('fork.noWorktrees')).toBeTruthy();
    await press();
    expect(submit).toHaveBeenCalled();
  });

  it('says why the list could not be read, and offers to read it again', async () => {
    seen.folders = [];
    seen.refusal = { error: 'no git' };
    dialog();
    expect(screen.getByText('fork.foldersFailed {"reason":"no git"}')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    expect(seen.refresh).toHaveBeenCalled();
  });

  it('goes back to the same folder when the chosen worktree is gone', async () => {
    dialog(vi.fn(async () => ({ refusal: { error: 'x', code: 'outside_project' } })) as never);
    choose('/w');
    await press();
    expect(screen.getByRole('alert').textContent).toContain('fork.folderGone');
    expect((screen.getByRole('combobox', { name: 'folder' }) as HTMLSelectElement).value).toBe('/p');
  });
});

describe('a dialog opened with a name, and one whose request was taken before', () => {
  it('proposes the name written after `/fork`', async () => {
    const { submit } = dialog(undefined, 'another\nway ');
    await press();
    expect(submit).toHaveBeenCalledWith({ title: 'another way', cwd: undefined });
  });

  it('cuts a long name, and says so', async () => {
    const { submit } = dialog(undefined, 'x'.repeat(250));
    expect(screen.getByText('fork.nameCut {"max":200}')).toBeTruthy();
    await press();
    expect(submit).toHaveBeenCalledWith({ title: 'x'.repeat(200), cwd: undefined });
  });

  it('leads to the conversation an earlier sending made', async () => {
    const { onOpenMade } = dialog(vi.fn(async () => ({ refusal: { error: 'x', code: 'id_reused', sessionId: 9 } })) as never);
    await press();
    expect(screen.getByRole('alert').textContent).toContain('fork.madeBefore');
    fireEvent.click(screen.getByRole('button', { name: 'fork.openMade' }));
    expect(onOpenMade).toHaveBeenCalledWith(9);
  });
});

describe('`/fork` in the input', () => {
  const run = vi.fn<(argument: string) => string | null>();
  const send = vi.fn(async () => null);
  const composer = () => {
    render(<StrictMode><ChatComposer draftKey="d" send={send} upload={vi.fn()} contextHistory={[]} onSent={() => {}} actions={[{ name: 'fork', description: 'x', run }]} /></StrictMode>);
    return screen.getByRole('combobox', { name: 'promptBar.placeholder' }) as HTMLTextAreaElement;
  };
  const submit = (box: HTMLTextAreaElement) => act(async () => { fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true }); });

  beforeEach(() => vi.clearAllMocks());

  it('runs AZITO\'s own operation and sends nothing to the agent', async () => {
    run.mockReturnValue(null);
    const box = composer();
    fireEvent.change(box, { target: { value: '/fork ' } });
    await submit(box);
    expect(run).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(box.value).toBe('');
  });

  it('takes what follows its name as its own, not as a message', async () => {
    run.mockReturnValue(null);
    const box = composer();
    fireEvent.change(box, { target: { value: '/fork try the other way' } });
    await submit(box);
    expect(run).toHaveBeenCalledWith('try the other way');
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '/forked' } });
    await submit(box);
    expect(send).toHaveBeenCalledWith('/forked');
  });

  it('says why it cannot, and keeps what was written', async () => {
    run.mockReturnValue('no reply');
    const box = composer();
    fireEvent.change(box, { target: { value: '/fork ' } });
    await submit(box);
    expect(screen.getByRole('alert').textContent).toBe('no reply');
    expect(box.value).toBe('/fork ');
  });

  it('runs the operation as it is now, not as it was when the input was first drawn', async () => {
    const later = vi.fn(() => null);
    const element = (action: (argument: string) => string | null) => <ChatComposer draftKey="d" send={send} upload={vi.fn()} contextHistory={[]} onSent={() => {}} actions={[{ name: 'fork', description: 'x', run: action }]} />;
    const view = render(element(run));
    view.rerender(element(later));
    const box = screen.getByRole('combobox', { name: 'promptBar.placeholder' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '/fork ' } });
    await submit(box);
    expect(later).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('is not offered for a part of its name, which would take Enter from a command of the agent', () => {
    const box = composer();
    fireEvent.change(box, { target: { value: '/or', selectionStart: 3 } });
    expect(screen.queryByText('/fork')).toBeNull();
  });

  it('is offered among the candidates under AZITO\'s heading', async () => {
    run.mockReturnValue(null);
    const box = composer();
    fireEvent.change(box, { target: { value: '/fo', selectionStart: 3 } });
    expect(screen.getByText('promptBar.inputSuggest.kinds.azito')).toBeTruthy();
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(run).toHaveBeenCalledTimes(1);
    expect(box.value).toBe('');
  });
});

const entry = (uuid: string, type: TranscriptEntry['type'], text: string, turnEnd?: true): TranscriptEntry => (
  { uuid, type, timestamp: null, blocks: [{ kind: 'text', text }], ...(turnEnd ? { turnEnd } : {}) }
);

describe('the log of a fork', () => {
  it('folds what was taken over above the divider, and offers a fork only under a finished reply', () => {
    const onFork = vi.fn();
    render(
      <TranscriptLog
        entries={[entry('u2', 'user', 'after'), entry('a2', 'assistant', 'unfinished')]}
        loading={false} notFound={false} error={null} older={NO_OLDER_ENTRIES} agentLabel="CLAUDE"
        fork={{ folded: { entries: [entry('u1', 'user', 'before'), entry('a1', 'assistant', 'the reply', true)] }, divider: <div>divider</div> }}
        replyActions={(uuid) => ({ onFork: () => onFork(uuid), forks: [] })}
      />,
    );
    expect(screen.queryByText('before')).toBeNull();
    expect(screen.queryByRole('button', { name: 'fork.fromHere' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'fork.showInherited' }));
    expect(screen.getByText('before')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'fork.fromHere' }));
    expect(onFork).toHaveBeenCalledWith('a1');
  });

  const reply = (uuid: string, text: string, messageId: string): TranscriptEntry => ({ ...entry(uuid, 'assistant', text, true), messageId });
  const log = (entries: TranscriptEntry[], onFork: (uuid: string) => void, fork?: Parameters<typeof TranscriptLog>[0]['fork']) => (
    <TranscriptLog entries={entries} loading={false} notFound={false} error={null} older={NO_OLDER_ENTRIES} agentLabel="CLAUDE" fork={fork} replyActions={(uuid) => ({ onFork: () => onFork(uuid), forks: [] })} />
  );

  it('offers a fork under each of two replies with nothing drawn between them, each from its own', () => {
    const onFork = vi.fn();
    render(log([entry('u1', 'user', 'q'), reply('a1', 'waiting for them', 'm1'), reply('a2', 'the result', 'm2')], onFork));
    const buttons = screen.getAllByRole('button', { name: 'fork.fromHere' });
    expect(buttons).toHaveLength(2);
    buttons.forEach((button) => fireEvent.click(button));
    expect(onFork.mock.calls).toEqual([['a1'], ['a2']]);
  });

  it('offers one fork for a reply written as two lines, from the last of them', () => {
    const onFork = vi.fn();
    render(log([reply('a1', 'first part', 'm1'), reply('a2', 'second part', 'm1')], onFork));
    fireEvent.click(screen.getByRole('button', { name: 'fork.fromHere' }));
    expect(onFork.mock.calls).toEqual([['a2']]);
  });

  it('keeps the line of a fork while the reply it was made from is not read, with nothing to unfold', () => {
    render(log([entry('u9', 'user', 'much later')], vi.fn(), { folded: null, divider: <div>divider</div> }));
    expect(screen.getByText('divider')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'fork.showInherited' })).toBeNull();
  });

  it('asks for what was taken over only when it is unfolded', () => {
    const onOpen = vi.fn();
    render(log([], vi.fn(), { folded: { entries: [], onOpen }, divider: <div>divider</div> }));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'fork.showInherited' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('lists the conversations forked from a reply', () => {
    const onOpen = vi.fn();
    render(<ReplyActions forks={[{ key: 2, label: 'other', onOpen }]}><p>reply</p></ReplyActions>);
    fireEvent.click(screen.getByRole('button', { name: 'fork.fromThisReply {"count":1}' }));
    fireEvent.click(screen.getByRole('button', { name: 'other' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('offers the fork by a long press on a phone', () => {
    seen.mobile = true;
    vi.useFakeTimers();
    const onFork = vi.fn();
    render(<HotkeyProvider><ReplyActions forks={[]} onFork={onFork}><p>reply</p></ReplyActions></HotkeyProvider>);
    fireEvent.touchStart(screen.getByText('reply'), { touches: [{ clientX: 1, clientY: 1 }] });
    act(() => { vi.advanceTimersByTime(600); });
    vi.useRealTimers();
    fireEvent.click(screen.getAllByRole('button', { name: 'fork.fromHere' }).at(-1)!);
    expect(onFork).toHaveBeenCalled();
  });
});

describe('a fork an earlier version started as an empty conversation', () => {
  const view = (carried: boolean | undefined) => {
    const forkedFrom = { sessionId: 1, number: 7, title: 'Source', state: 'open', entryUuid: 'a1', sourceConversationId: 'old', conversationId: 'new', pending: false, carried };
    const { result } = renderHook(() => useForkView({
      detail: { session: { forkedFrom }, forks: [] } as unknown as SessionDetail,
      shown: 'new', entries: [], logRef: { current: null }, allowFork: true, onFork: vi.fn(), onOpen: vi.fn(),
    }));
    render(<>{result.current.fork!.divider}</>);
    return result.current.fork!;
  };

  it('says that nothing was carried over, with nothing to unfold', () => {
    expect(view(false).folded).toBeFalsy();
    expect(screen.getByText('fork.notCarried')).toBeTruthy();
  });

  it('says nothing of it for a hub that does not tell', () => {
    view(undefined);
    expect(screen.queryByText('fork.notCarried')).toBeNull();
  });
});

describe('the list', () => {
  const forked = (id: number, from: number, updatedAt: string) => session({ id, updatedAt, forkedFrom: { sessionId: from } as ChatSession['forkedFrom'] });

  it('puts each fork, and a fork of a fork, one step under the first of them', () => {
    const order = familyOrder([
      session({ id: 1, updatedAt: '2026-01-01' }), session({ id: 2, updatedAt: '2026-01-03' }),
      forked(3, 1, '2026-01-02'), forked(4, 3, '2026-01-04'), forked(5, 99, '2026-01-00'),
    ]);
    expect(order.map(({ session: { id }, under }) => [id, under])).toEqual([[1, false], [4, true], [3, true], [2, false], [5, false]]);
  });
});
