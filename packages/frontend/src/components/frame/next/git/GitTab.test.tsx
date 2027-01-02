// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { callApiAt, callApiWithStatusAt } from '../../../../api/contractClient';
import type { NotificationHandlers } from '../../../../hooks/useNotificationChannel';
import { ThreadActivityContext, type ActivityHost } from '../../../threads/activity/threadActivityContext';
import { ThreadContext, type ThreadContextValue } from '../../../threads/threadChatContext';
import { threadTabScope } from '../../../threads/domIds';
import { panelDomId } from '../tabs/domIds';
import { diffTabId, gitTabId } from './gitTabIds';
import type { TabData } from '../tabs/tabTypes';
import DiffTab from './DiffTab';
import GitTab from './GitTab';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  serversError: null as string | null,
  notify: new Set<{ current: unknown }>(),
}));

vi.mock('../../../../api/contractClient', () => ({
  callApiWithStatusAt: vi.fn(),
  callApiWithStatus: vi.fn(),
  callApiAt: vi.fn(),
  contractPathAt: (_key: string, path: string) => path,
}));
vi.mock('../../../diff', () => ({
  DiffViewer: (props: { serverName: string; baseBranch?: string; untracked?: boolean; worktree?: boolean; reloadRequest?: number; onWorktreeProblem?: (code: string) => void }) => (
    <>
      <p>diff of {props.serverName} from {props.baseBranch}</p>
      <p>untracked {String(props.untracked)} worktree {String(props.worktree)} reload {String(props.reloadRequest)}</p>
      <button type="button" onClick={() => props.onWorktreeProblem?.('worktree_gone')}>lose the tree</button>
    </>
  ),
}));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [], useChatSessionsRead: () => true }));
vi.mock('../../../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ entries: new Map(), finishedEntries: [] }) }));
vi.mock('../../../../hooks/useNotificationChannel', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useNotificationChannel: (handlers: unknown) => {
      const ref = useRef(handlers);
      ref.current = handlers;
      useEffect(() => {
        mocks.notify.add(ref);
        return () => { mocks.notify.delete(ref); };
      }, []);
    },
  };
});
vi.mock('../../../../hooks/useServerStatuses', () => {
  const servers = ['local', 'other'].map((name) => ({ name, type: 'local', hostProfile: { platform: 'linux', arch: 'x64' } }));
  return {
    useServerStatuses: () => (mocks.serversError === null
      ? { servers, serversLoaded: true, serversError: null, refresh: () => Promise.resolve() }
      : { servers: [], serversLoaded: false, serversError: mocks.serversError, refresh: () => Promise.resolve() }),
  };
});
vi.mock('../../../../hooks/useWorkspaceCatalog', () => {
  const value = { allProjects: [{ id: 1, name: 'alpha' }], projectsLoaded: true, error: null, refresh: () => Promise.resolve() };
  return { useWorkspaceCatalog: () => value };
});

interface Answer { status: number; body: unknown }

const file = (name: string, over: Record<string, unknown> = {}) =>
  ({ file: name, status: 'M', additions: 2, deletions: 1, hunks: [], isBinary: false, ...over });
const commit = { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', author: 'x', date: '2026-01-01T00:00:00Z', subject: 'first change' };
const pull = { number: 7, title: 'Do it‮', state: 'open', headBranch: 'feat', fromFork: false, htmlUrl: 'https://example.com/pull/7', createdAt: '2026-01-01T00:00:00Z' };

let repo: { files: ReturnType<typeof file>[]; untracked: string[]; truncated: boolean; failure: Answer | null; pulls: Answer; branch: string | null };
let asked: string[];
/** Answers held back, to be let go by the test. */
let gate: ((path: string) => Promise<void> | undefined) | null;

async function answer(path: string): Promise<Answer> {
  asked.push(path);
  await gate?.(path);
  const url = new URL(path, 'http://hub');
  const server = url.pathname.split('/')[2];
  if (url.pathname.endsWith('/runs')) return { status: 200, body: [] };
  if (url.pathname === '/projects/1/servers') {
    return { status: 200, body: ['local', 'other'].map((serverName) => ({ projectId: 1, serverName, workingDirectory: '/work', branch: 'base', distributionRepositoryId: null })) };
  }
  if (url.pathname === '/projects/1') return { status: 200, body: { id: 1, defaultBranch: 'main', repositories: [{ id: 5 }] } };
  if (url.pathname.endsWith('/remote-pulls')) return repo.pulls;
  if (url.pathname.endsWith('/git/worktrees')) return { status: 200, body: { worktrees: [{ path: '/work', branch: repo.branch, head: 'b'.repeat(40) }] } };
  if (url.pathname.endsWith('/git/commits')) return { status: 200, body: [commit] };
  if (repo.failure) return repo.failure;
  const scope = url.searchParams.get('scope');
  const listed = server === 'other' ? [file('other-server.ts')] : repo.files;
  const untracked = scope === 'uncommitted' || url.searchParams.get('untracked') === '1' ? repo.untracked.map((name) => file(name, { status: 'A', group: 'untracked' })) : [];
  return { status: 200, body: { headBranch: repo.branch ?? 'HEAD', baseBranch: 'base', truncated: repo.truncated, files: [...listed, ...untracked] } };
}

const open = vi.fn();
const settled = vi.fn();
const SAVED: TabData['git'] = { threadId: 9, projectId: 1, serverName: 'local', path: '/work' };

const panelOf = (data: TabData['diff']) => {
  const panel = document.createElement('div');
  panel.id = panelDomId(threadTabScope(9), diffTabId(data));
  panel.tabIndex = -1;
  document.body.append(panel);
  return panel;
};

const threadContext = { thread: { id: 9, projectId: 1, mainSessionId: null, conversationList: [], subthreads: [] } } as unknown as ThreadContextValue;

function Harness({ initial, isVisible, run }: { initial: TabData['git']; isVisible: boolean; run: string | null }) {
  const [data, setData] = useState(initial);
  const host = {
    threadId: 9,
    detail: { data: { id: 9, subthreads: [], run: run === null ? null : { id: 1, status: run } } },
  } as unknown as ActivityHost;
  const keep = (next: TabData['git']) => { settled(next); setData(next); };
  return (
    <ThreadContext.Provider value={threadContext}>
      <ThreadActivityContext.Provider value={host}>
        <GitTab
          key={gitTabId(data)}
          data={data} isVisible={isVisible} open={open} setData={keep}
          replace={(_kind, next) => keep(next as TabData['git'])}
          close={() => {}} setTitle={() => {}} setDirty={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}}
        />
      </ThreadActivityContext.Provider>
    </ThreadContext.Provider>
  );
}

const draw = (props: Partial<Parameters<typeof Harness>[0]> = {}) => {
  const given = { initial: SAVED, isVisible: true, run: null, ...props };
  const view = render(<Harness {...given} />);
  return { ...view, again: (next: Partial<typeof given>) => view.rerender(<Harness {...given} {...next} />) };
};
const diffReads = () => asked.filter((path) => path.includes('/git/diff')).length;
const row = (name: string) => screen.getByText(name).closest('button')!;

beforeEach(async () => {
  await i18n.changeLanguage('ja');
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) });
  mocks.readOnly = false;
  mocks.serversError = null;
  mocks.notify.clear();
  repo = { files: [file('src/a.ts')], untracked: ['src/new.ts'], truncated: false, failure: null, pulls: { status: 200, body: { pullRequests: [pull] } }, branch: 'feat' };
  asked = [];
  gate = null;
  open.mockReset();
  settled.mockReset();
  vi.mocked(callApiWithStatusAt).mockImplementation(((_key: string, path: string) => answer(path)) as never);
  vi.mocked(callApiAt).mockImplementation((async (_key: string, path: string) => (await answer(path)).body) as never);
});
afterEach(() => vi.useRealTimers());

describe('what the Git tab shows', () => {
  it('lists the branch, base, pull request, changes with the untracked ones, and commits', async () => {
    const { container } = draw();
    await screen.findByText('a.ts');
    expect(screen.getByText('feat', { selector: 'code' })).toBeTruthy();
    expect(screen.getByText('base', { selector: 'code' })).toBeTruthy();
    expect(screen.getByText('#7')).toBeTruthy();
    // A direction control in the title is shown as its code.
    expect(screen.getByText('U+202E')).toBeTruthy();
    expect(row('new.ts').textContent).toContain('新規（未登録）');
    expect(screen.getByText('first change')).toBeTruthy();
    const link = container.querySelector('a.git-pull-link')!;
    expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual([pull.htmlUrl, '_blank']);
  });

  it('opens the diff at a file, the uncommitted one for an untracked file, and a commit', async () => {
    draw();
    await screen.findByText('a.ts');
    fireEvent.click(row('a.ts'));
    expect(open).toHaveBeenLastCalledWith('diff', expect.objectContaining({ baseBranch: 'base', threadId: 9, request: { at: expect.any(Number), file: 'src/a.ts' } }));
    fireEvent.click(row('new.ts'));
    expect(open).toHaveBeenLastCalledWith('diff', expect.objectContaining({ baseBranch: undefined, request: { at: expect.any(Number), file: 'src/new.ts', untracked: true } }));
    fireEvent.click(row('first change'));
    expect(open).toHaveBeenLastCalledWith('diff', expect.objectContaining({ commit: commit.hash, request: { at: expect.any(Number) } }));
  });

  it('shows 300 files and counts the rest, and says the diff was cut', async () => {
    repo = { ...repo, files: Array.from({ length: 301 }, (_, i) => file(`f${i}.ts`)), untracked: [], truncated: true };
    draw();
    await screen.findByText('f0.ts');
    expect(screen.queryByText('f300.ts')).toBeNull();
    expect(screen.getByText('ほか 1 件')).toBeTruthy();
    expect(screen.getByText(/途中で切れています/)).toBeTruthy();
  });

  it('says there is no difference from the base', async () => {
    repo = { ...repo, files: [], untracked: [] };
    draw();
    expect(await screen.findByText('base との差分はありません')).toBeTruthy();
  });

  it.each([
    ['outside git', { status: 500, body: { error: 'fatal: not a git repository' } }],
    ['without git', { status: 501, body: { error: 'Git for Windows is not installed', code: 'git_not_found' } }],
  ])('says why %s', async (_name, failure) => {
    repo = { ...repo, failure };
    draw();
    expect((await screen.findByRole('alert')).textContent).toContain((failure.body as { error: string }).error);
    expect(screen.getByRole('button', { name: '場所を選び直す' })).toBeTruthy();
  });

  it.each([
    ['none', { pulls: { status: 200, body: { pullRequests: [] } } }, 'このブランチの PR はありません'],
    ['a failed question', { pulls: { status: 502, body: { error: 'no key' } } }, '確認できません'],
    ['an unknown head', { pulls: { status: 200, body: { pullRequests: [{ ...pull, fromFork: null }] } } }, /head のリポジトリが分かりません/],
  ])('keeps the rest with %s of pull requests', async (_name, over, text) => {
    repo = { ...repo, ...over };
    const { container } = draw();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText('a.ts')).toBeTruthy();
    expect(container.querySelector('a.git-pull-link')).toBeNull();
  });

  it('does not ask for pull requests of a default branch', async () => {
    repo = { ...repo, branch: 'main' };
    draw();
    await screen.findByText('a.ts');
    expect(asked.some((path) => path.includes('remote-pulls'))).toBe(false);
  });

  it('asks nothing for a read device', async () => {
    mocks.readOnly = true;
    draw();
    await act(async () => {});
    expect(asked).toEqual([]);
  });
});

describe('what must not be missed or mistaken', () => {
  it('asks for the whole diff again, with no file, by "show diff"', async () => {
    draw();
    await screen.findByText('a.ts');
    fireEvent.click(screen.getByRole('button', { name: '差分を表示' }));
    expect(open).toHaveBeenLastCalledWith('diff', expect.objectContaining({ request: { at: expect.any(Number) } }));
  });

  it('keeps both rows of a path that was removed and made again', async () => {
    repo = { ...repo, files: [file('src/a.ts', { status: 'D' })], untracked: ['src/a.ts'] };
    draw();
    await waitFor(() => expect(screen.getAllByText('a.ts')).toHaveLength(2));
    fireEvent.click(screen.getAllByText('a.ts')[1].closest('button')!);
    expect(open).toHaveBeenLastCalledWith('diff', expect.objectContaining({ baseBranch: undefined }));
  });

  it('does not say there is no difference when the diff was cut', async () => {
    repo = { ...repo, files: [], untracked: [], truncated: true };
    draw();
    expect(await screen.findByText(/途中で切れています/)).toBeTruthy();
    expect(screen.queryByText('base との差分はありません')).toBeNull();
  });

  it('says a working tree was removed instead of showing what is around it', async () => {
    repo = { ...repo, failure: { status: 409, body: { error: 'The working tree was removed', code: 'worktree_gone' } } };
    draw({ initial: { ...SAVED, path: '/work/.worktrees/w1' } });
    expect(await screen.findByText('作業ツリーが片付けられました')).toBeTruthy();
    expect(screen.getByRole('button', { name: '場所を選び直す' })).toBeTruthy();
    expect(asked.filter((path) => /git\/(diff|commits)/.test(path)).every((path) => path.includes('worktree=1'))).toBe(true);
  });

  it('does not claim a removal of a folder that holds nothing tracked', async () => {
    repo = { ...repo, failure: { status: 409, body: { error: 'Nothing git tracks is in this folder', code: 'worktree_unverified' } } };
    draw({ initial: { ...SAVED, path: '/work/fresh' } });
    expect(await screen.findByText(/Git に登録したファイルがありません/)).toBeTruthy();
    expect(screen.queryByText('作業ツリーが片付けられました')).toBeNull();
    expect(screen.getByRole('button', { name: '場所を選び直す' })).toBeTruthy();
  });

  it('shows the branch of the place without waiting for the counts or the changes', async () => {
    gate = (path) => (path.includes('/git/diff') ? new Promise<void>(() => {}) : undefined);
    draw();
    expect(await screen.findByText('feat', { selector: '.git-facts code' })).toBeTruthy();
    expect(asked.filter((path) => path.includes('/git/worktrees') && path.includes('counts=0'))).toHaveLength(1);
    expect(screen.queryByText('a.ts')).toBeNull();
  });

  it('reads the working folder of the project as a folder of its repository', async () => {
    draw();
    await screen.findByText('a.ts');
    expect(asked.some((path) => path.includes('worktree=1'))).toBe(false);
  });

  it('moves the keyboard to the diff it opens', async () => {
    const panel = panelOf({ serverName: 'local', path: '/work', baseBranch: 'base' });
    draw();
    await screen.findByText('a.ts');
    row('a.ts').focus();
    fireEvent.click(row('a.ts'));
    await waitFor(() => expect(document.activeElement).toBe(panel));
    panel.remove();
  });

  it('reads once when a place was found while it was not seen', async () => {
    const view = draw({ isVisible: false });
    await act(async () => {});
    for (const handlers of mocks.notify) (handlers.current as NotificationHandlers).onConnected?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked.filter((path) => path.includes('/git/diff') || path.endsWith('/runs'))).toEqual([]);
    view.again({ isVisible: true });
    await screen.findByText('a.ts');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(diffReads()).toBe(1);
  });
});

describe('when it reads again', () => {
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('reads once more after work that ends in a row, one read at a time', async () => {
    vi.useFakeTimers();
    let release: () => void = () => {};
    const view = draw({ run: 'running' });
    await tick(0);
    expect(diffReads()).toBe(1);
    gate = (path) => (path.endsWith('/runs') ? new Promise<void>((resolve) => { release = resolve; }) : undefined);
    await tick(2000);
    for (const run of ['review', 'running', 'review', 'running', 'review']) {
      view.again({ run });
      await tick(10);
    }
    expect(asked.filter((path) => path.endsWith('/runs'))).toHaveLength(2);
    gate = null;
    await act(async () => release());
    await tick(3000);
    expect(asked.filter((path) => path.endsWith('/runs'))).toHaveLength(3);
  });

  it('asks nothing while it is not seen, and once when it is seen again', async () => {
    vi.useFakeTimers();
    const view = draw({ run: 'running' });
    await tick(2000);
    const before = asked.length;
    view.again({ isVisible: false, run: 'running' });
    view.again({ isVisible: false, run: 'review' });
    for (const handlers of mocks.notify) (handlers.current as NotificationHandlers).onConnected?.();
    await tick(5000);
    expect(asked.length).toBe(before);
    view.again({ isVisible: true, run: 'review' });
    await tick(3000);
    expect(diffReads()).toBe(2);
  });

  it('keeps what was read and says why when a later read fails', async () => {
    draw();
    await screen.findByText('a.ts');
    repo = { ...repo, failure: { status: 500, body: { error: 'disk gone' } } };
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }));
    expect((await screen.findByRole('alert')).textContent).toContain('disk gone');
    expect(screen.getByText('a.ts')).toBeTruthy();
    await waitFor(() => expect(asked.some((path) => path.includes('fresh=1'))).toBe(false));
  });

  it('asks the provider anew only when asked by hand', async () => {
    draw();
    await screen.findByText('a.ts');
    expect(asked.some((path) => path.includes('fresh=1'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }));
    await waitFor(() => expect(asked.some((path) => path.includes('fresh=1'))).toBe(true));
  });
});

describe('another place', () => {
  const chooseServer = (name: string) => fireEvent.change(screen.getByRole('combobox', { name: i18n.t('workspace:place.server') }), { target: { value: name } });

  it('never shows the files of the place that was left, also when its answer comes late', async () => {
    let release: () => void = () => {};
    draw();
    await screen.findByText('a.ts');
    gate = (path) => (path.startsWith('/servers/local/git/diff') ? new Promise<void>((resolve) => { release = resolve; }) : undefined);
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }));
    await waitFor(() => expect(asked.filter((path) => path.startsWith('/servers/local/git/diff')).length).toBeGreaterThan(1));
    // The same path on another server.
    chooseServer('other');
    expect(screen.queryByText('a.ts')).toBeNull();
    await screen.findByText('other-server.ts');
    expect(settled).toHaveBeenLastCalledWith(expect.objectContaining({ serverName: 'other', path: '/work' }));
    await act(async () => release());
    expect(screen.queryByText('a.ts')).toBeNull();
    expect(screen.getByText('other-server.ts')).toBeTruthy();
  });

  it('opens the row that was pressed when a row comes in under the finger', async () => {
    repo = { ...repo, files: [file('b.ts'), file('c.ts')], untracked: [] };
    draw();
    await screen.findByText('b.ts');
    const pressed = row('c.ts');
    // jsdom has no `PointerEvent`: a `MouseEvent` carries where the press was.
    fireEvent(pressed, Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 1, isPrimary: true }));
    repo = { ...repo, files: [file('a.ts'), file('b.ts'), file('c.ts')] };
    for (const handlers of mocks.notify) (handlers.current as NotificationHandlers).onConnected?.();
    await screen.findByText('a.ts', {}, { timeout: 3000 });
    // The click lands on what now stands where the finger is.
    await act(async () => { fireEvent.click(row('b.ts')); });
    expect(pressed.isConnected).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenLastCalledWith('diff', expect.objectContaining({ request: { at: expect.any(Number), file: 'c.ts' } }));
  });
});

describe('the diff tab of a thread', () => {
  const replaced = vi.fn();
  /** Asks the drawn tab again, as `openTab` does. */
  let ask: (request: NonNullable<TabData['diff']['request']>) => void;

  function DiffHarness({ initial }: { initial: TabData['diff'] }) {
    const [data, setData] = useState(initial);
    ask = (request) => setData((current) => ({ ...current, request }));
    return (
      <ThreadContext.Provider value={threadContext}>
        <DiffTab
          data={data} isVisible open={open} setData={setData}
          replace={(_kind, next) => { replaced(next); setData(next as TabData['diff']); }}
          close={() => {}} setTitle={() => {}} setDirty={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}}
        />
      </ThreadContext.Provider>
    );
  }

  beforeEach(() => replaced.mockReset());

  it('shows the untracked files too, reads again by hand, and says a removed working tree', async () => {
    render(<DiffHarness initial={{ threadId: 9, projectId: 1, serverName: 'local', path: '/work/.worktrees/w1' }} />);
    expect(await screen.findByText('untracked true worktree true reload 0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }));
    expect(screen.getByText('untracked true worktree true reload 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'lose the tree' }));
    expect(screen.getByText('作業ツリーが片付けられました')).toBeTruthy();
    expect(screen.queryByText(/diff of/)).toBeNull();
    expect(screen.getByRole('button', { name: '場所を選び直す' })).toBeTruthy();
  });

  it('reads again a tree that was made again, when it is asked anew', async () => {
    render(<DiffHarness initial={{ threadId: 9, projectId: 1, serverName: 'local', path: '/work/.worktrees/w1', request: { at: 1 } }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'lose the tree' }));
    expect(screen.getByText('作業ツリーが片付けられました')).toBeTruthy();
    act(() => ask({ at: 2 }));
    expect(screen.getByText(/diff of local/)).toBeTruthy();
    expect(screen.queryByText('作業ツリーが片付けられました')).toBeNull();
  });

  it.each([
    ['saved inside a thread', { threadId: 9, projectId: 1, serverName: 'local', path: '/work' }],
    ['saved before', { serverName: 'local', path: '/work' }],
  ])('asks nothing for a read device (%s)', async (_name, initial) => {
    mocks.readOnly = true;
    render(<DiffHarness initial={initial} />);
    await act(async () => {});
    expect(asked).toEqual([]);
    expect(screen.queryByText(/diff of|\/work/)).toBeNull();
  });

  it('finds its place and base when opened from "+"', async () => {
    render(<DiffHarness initial={{ threadId: 9 }} />);
    expect(await screen.findByText('diff of local from base')).toBeTruthy();
    expect(replaced).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'local', path: '/work', baseBranch: 'base', threadId: 9 }));
  });

  it('shows nothing of the folder that was left while the base of the chosen one is read', async () => {
    let release: () => void = () => {};
    render(<DiffHarness initial={{ threadId: 9, projectId: 1, serverName: 'local', path: '/work', baseBranch: 'base', commit: 'abc1234' }} />);
    await screen.findByText('diff of local from base');
    gate = (path) => (path.endsWith('/runs') ? new Promise<void>((resolve) => { release = resolve; }) : undefined);
    fireEvent.change(screen.getByRole('combobox', { name: i18n.t('workspace:place.server') }), { target: { value: 'other' } });
    expect(screen.queryByText(/diff of/)).toBeNull();
    await act(async () => release());
    expect(await screen.findByText('diff of other from base')).toBeTruthy();
    expect(replaced).toHaveBeenLastCalledWith(expect.objectContaining({ serverName: 'other', commit: undefined }));
  });

  it('says why it waits when the list of servers cannot be read', async () => {
    mocks.serversError = 'hub away';
    render(<DiffHarness initial={{ threadId: 9 }} />);
    expect(await screen.findByText(/hub away/)).toBeTruthy();
    expect(screen.queryByText(/diff of/)).toBeNull();
  });

  it('says why the base could not be read, and reads it again when asked', async () => {
    let fails = true;
    vi.mocked(callApiWithStatusAt).mockImplementation(((_key: string, path: string) =>
      (fails && path.endsWith('/runs') ? Promise.resolve({ status: 500, body: { error: 'no runs' } }) : answer(path))) as never);
    render(<DiffHarness initial={{ threadId: 9 }} />);
    expect((await screen.findByRole('alert')).textContent).toContain('no runs');
    fails = false;
    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    expect(await screen.findByText('diff of local from base')).toBeTruthy();
  });
});

describe('a diff opened as a tab of the screen', () => {
  it('says why its working tree cannot be read, and reads it again', async () => {
    const data: TabData['diff'] = { serverName: 'local', path: '/work', projectId: 1, worktree: true, untracked: true };
    render(<DiffTab data={data} isVisible open={open} setData={() => {}} replace={() => {}} close={() => {}} setTitle={() => {}} setDirty={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'lose the tree' }));
    expect(screen.getByRole('alert')).toHaveTextContent('作業ツリーが片付けられました');
    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('untracked true worktree true reload 1')).toBeTruthy();
  });
});
