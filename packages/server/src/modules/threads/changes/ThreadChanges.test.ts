import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandOutputLimitError, CommandSpawnError, CommandTimeoutError, GitNotFoundError } from '../../../shared/exec/commandSpec';
import type { GitStat } from '../../git/GitDiffService';
import type { ServerConfig } from '../../servers/Server';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import type { ConversationPlaceRow, RunPlaceRow } from './SqliteThreadPlaceRepository';
import { ThreadChanges } from './ThreadChanges';

const counted: GitStat = { problem: null, branch: 'b', files: 2, additions: 47, deletions: 9, untracked: 1 };
const conversation = (path: string, serverName = 'local'): ConversationPlaceRow => ({
  threadId: 1, projectId: 1, serverName, path, activeAt: '2026-01-01 00:00:00',
});
const run = (path: string, over: Partial<RunPlaceRow> = {}): RunPlaceRow => ({
  ...conversation(path), branch: 'task/x', baseBranch: 'main', changedFiles: null, ...over,
});
const never = (): Promise<GitStat> => new Promise<GitStat>(() => undefined);

let runs: RunPlaceRow[];
let conversations: ConversationPlaceRow[];
let getStat: ReturnType<typeof vi.fn<(server: ServerConfig, path: string, base: string | null, options: { worktree: boolean }) => Promise<GitStat>>>;
let changes: ThreadChanges;
let platform: 'linux' | 'win32';

beforeEach(() => {
  vi.useFakeTimers();
  runs = [];
  conversations = [];
  platform = 'linux';
  getStat = vi.fn(async (_server: ServerConfig, _path: string, _base: string | null, _options: { worktree: boolean }) => counted);
  changes = new ThreadChanges({
    places: { runs: () => runs, conversations: () => conversations },
    servers: { findByName: (name) => (name === 'removed' ? null : ({ name, type: 'local', hostProfile: { platform, arch: 'x64' } } as ServerConfig)) },
    git: { getStat },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const list = (fresh = false) => changes.list(1, { fresh });
const only = async () => (await list()).places[0];

describe('ThreadChanges', () => {
  it('counts a run\'s worktree against its base and a conversation folder against HEAD', async () => {
    runs = [run('/w/a')];
    conversations = [conversation('/c')];
    const { places, omitted } = await list();
    expect(omitted).toBe(0);
    expect(places).toEqual([
      { threadId: 1, projectId: 1, serverName: 'local', path: '/w/a', branch: 'b', counted: 'base', baseBranch: 'main', files: 2, additions: 47, deletions: 9, untracked: 1, problem: null },
      expect.objectContaining({ path: '/c', counted: 'uncommitted', baseBranch: null }),
    ]);
    expect(getStat.mock.calls.map(([, path, base]) => [path, base])).toEqual([['/w/a', 'main'], ['/c', null]]);
  });

  it('counts a run with no recorded base as uncommitted', async () => {
    runs = [run('/w/a', { baseBranch: null })];
    expect(await only()).toMatchObject({ counted: 'uncommitted', baseBranch: null });
  });

  it('gives what is on record, with no line counts, for a worktree that was cleaned up', async () => {
    getStat.mockResolvedValue({ problem: 'gone' });
    runs = [run('/w/a', { changedFiles: JSON.stringify([{ status: 'M', file: 'a' }, { status: 'A', file: 'b' }]) })];
    conversations = [conversation('/c')];
    const [recorded, folder] = (await list()).places;
    expect(recorded).toMatchObject({ counted: 'recorded', problem: 'gone', files: 2, additions: null, deletions: null, untracked: null, baseBranch: null, branch: 'task/x' });
    expect(folder).toMatchObject({ counted: 'uncommitted', problem: 'gone', files: null });
  });

  it.each([[null], ['not json'], ['{"files":3}']])('does not guess a number from the record %j', async (changedFiles) => {
    getStat.mockResolvedValue({ problem: 'gone' });
    runs = [run('/w/a', { changedFiles })];
    expect(await only()).toMatchObject({ counted: 'recorded', files: null });
  });

  it.each([
    ['unreachable', new AgentUnreachableError('s', 'refused' as never)],
    ['timeout', new AgentUnreachableError('s', 'timeout')],
    ['timeout', new CommandTimeoutError(10_000, '', '')],
    ['git_missing', new GitNotFoundError('no git')],
    ['git_missing', new CommandSpawnError('ENOENT', 'spawn git ENOENT')],
    ['failed', new CommandOutputLimitError(10, 'a', '')],
    ['failed', new Error('boom')],
  ])('answers %s for %o, with no numbers', async (problem, error) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    getStat.mockRejectedValue(error);
    runs = [run('/w/a', { changedFiles: '[]' })];
    expect(await only()).toMatchObject({ problem, counted: 'base', files: null, additions: null, deletions: null, untracked: null });
  });

  it('answers unreachable for a server that is no longer registered', async () => {
    conversations = [conversation('/c', 'removed')];
    expect(await only()).toMatchObject({ problem: 'unreachable', files: null });
    expect(getStat).not.toHaveBeenCalled();
  });

  it('answers within 15 seconds with the others counted when one place does not answer', async () => {
    getStat.mockImplementation((_server, path) => (path === '/stuck' ? never() : Promise.resolve(counted)));
    conversations = [conversation('/stuck'), conversation('/c')];
    const answer = vi.fn();
    void list().then(answer);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0][0].places.map((p: { problem: string | null }) => p.problem)).toEqual(['timeout', null]);
  });

  it('counts at most 4 places of one server at once, without holding up another server', async () => {
    getStat.mockImplementation((server) => (server.name === 'slow' ? never() : Promise.resolve(counted)));
    conversations = [...[1, 2, 3, 4, 5, 6].map((i) => conversation(`/s${i}`, 'slow')), conversation('/c')];
    const answer = list();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(getStat.mock.calls.filter(([server]) => server.name === 'slow')).toHaveLength(4);
    expect((await answer).places.at(-1)).toMatchObject({ path: '/c', problem: null });
  });

  it('runs git once for two requests at the same time, reuses it for 10 seconds, and counts again with fresh', async () => {
    conversations = [conversation('/c')];
    await Promise.all([list(), list()]);
    expect(getStat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_999);
    await list();
    expect(getStat).toHaveBeenCalledTimes(1);
    await list(true);
    expect(getStat).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    await list();
    expect(getStat).toHaveBeenCalledTimes(3);
  });

  it('keeps what finishes after the answer for the next request, and joins a counting under way even with fresh', async () => {
    let finish!: (stat: GitStat) => void;
    getStat.mockImplementation(() => new Promise<GitStat>((resolve) => { finish = resolve; }));
    conversations = [conversation('/c')];
    const first = list();
    await vi.advanceTimersByTimeAsync(14_000);
    expect((await first).places[0].problem).toBe('timeout');
    const second = list(true);
    finish(counted);
    expect((await second).places[0].problem).toBeNull();
    expect(getStat).toHaveBeenCalledTimes(1);
  });

  it('counts the 20 most recently active places and says how many were left out', async () => {
    conversations = Array.from({ length: 21 }, (_, i) => ({ ...conversation(`/c${i}`), activeAt: `2026-01-01 00:00:${String(i).padStart(2, '0')}` }));
    const { places, omitted } = await list();
    expect(places).toHaveLength(20);
    expect(omitted).toBe(1);
    expect(places.map((p) => p.path)).not.toContain('/c0');
  });

  it('tells a run\'s worktree from a conversation folder, and does not share a count between the two', async () => {
    conversations = [conversation('/w/a')];
    await list();
    conversations = [];
    runs = [run('/w/a', { baseBranch: null })];
    await list();
    expect(getStat.mock.calls.map(([, , , options]) => options)).toEqual([{ worktree: false }, { worktree: true }]);
  });

  it.each([
    ['win32' as const, 'C:\\Work\\App', 'c:/work/app/'],
    ['linux' as const, '/work/app', '/work/app/'],
  ])('reuses a count for another spelling of the same %s folder', async (os, first, second) => {
    platform = os;
    conversations = [conversation(first)];
    await list();
    conversations = [conversation(second)];
    await list();
    expect(getStat).toHaveBeenCalledTimes(1);
  });

  it('takes the turn back from a counting that does not return, and lets it be counted again', async () => {
    getStat.mockImplementation((_server, path) => (path.startsWith('/stuck') ? never() : Promise.resolve(counted)));
    conversations = [1, 2, 3, 4].map((i) => conversation(`/stuck${i}`));
    void list();
    await vi.advanceTimersByTimeAsync(30_000);

    conversations = [conversation('/c')];
    const next = list();
    await vi.advanceTimersByTimeAsync(0);
    expect((await next).places[0].problem).toBeNull();

    conversations = [conversation('/stuck1')];
    void list(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(getStat.mock.calls.filter(([, path]) => path === '/stuck1')).toHaveLength(2);
  });
});
