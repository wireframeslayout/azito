import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { SqliteThreadRepository } from '../SqliteThreadRepository';
import { SqliteThreadPlaceRepository, type ConversationPlaceRow, type RunPlaceRow } from './SqliteThreadPlaceRepository';
import { collectThreadPlaces } from './threadPlaces';

const run = (over: Partial<RunPlaceRow> = {}): RunPlaceRow => ({
  threadId: 1, projectId: 1, serverName: 'local', path: '/w/a', branch: 'b', baseBranch: 'main', changedFiles: null,
  activeAt: '2026-01-01 00:00:00', ...over,
});
const conversation = (over: Partial<ConversationPlaceRow> = {}): ConversationPlaceRow => ({
  threadId: 1, projectId: 1, serverName: 'local', path: '/w/a', activeAt: '2026-01-01 00:00:00', ...over,
});
const linux = () => 'linux' as const;

describe('collectThreadPlaces', () => {
  it('makes one place of three runs in one worktree, taking the newest run', () => {
    const places = collectThreadPlaces([
      run({ baseBranch: 'old', changedFiles: '[]' }),
      run({ baseBranch: 'older' }),
      run({ baseBranch: 'release', changedFiles: '[1]', path: '/w/a/' }),
    ], [], linux);
    expect(places).toHaveLength(1);
    expect(places[0].run).toEqual({ branch: 'b', baseBranch: 'release', changedFiles: '[1]' });
  });

  it('counts a conversation in a run\'s worktree with the run, at the time of the latest of the two', () => {
    const places = collectThreadPlaces([run()], [conversation({ threadId: 2, activeAt: '2026-02-01 00:00:00' })], linux);
    expect(places).toEqual([expect.objectContaining({ threadId: 1, activeAt: '2026-02-01 00:00:00', run: expect.anything() })]);
  });

  it('keeps servers apart, names a conversation folder after its latest conversation and orders by activity', () => {
    const places = collectThreadPlaces([], [
      conversation({ threadId: 1 }),
      conversation({ threadId: 2, activeAt: '2026-03-01 00:00:00' }),
      conversation({ serverName: 'other', activeAt: '2026-02-01 00:00:00' }),
    ], linux);
    expect(places.map((p) => [p.serverName, p.threadId])).toEqual([['local', 2], ['other', 1]]);
  });

  it('compares paths by the rules of the server\'s OS', () => {
    const rows = [conversation({ path: 'C:\\Work\\App' }), conversation({ path: 'c:/work/app' })];
    expect(collectThreadPlaces([], rows, () => 'win32')).toHaveLength(1);
    expect(collectThreadPlaces([], [conversation({ path: '/W/a' }), conversation()], linux)).toHaveLength(2);
  });
});

describe('SqliteThreadPlaceRepository', () => {
  let db: SqliteDatabase;
  let threads: SqliteThreadRepository;
  let repo: SqliteThreadPlaceRepository;
  let number = 0;

  beforeEach(() => {
    db = openDatabase(':memory:');
    threads = new SqliteThreadRepository(db);
    repo = new SqliteThreadPlaceRepository(db);
    db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one')").run();
  });
  afterEach(() => db.close());

  const addRun = (taskId: number, path: string | null, { started = true, endReason = null as string | null } = {}): void => {
    db.prepare(`INSERT INTO runs (task_id, number, server_name, worktree_path, started_at, end_reason)
      VALUES (?, ?, 'local', ?, ?, ?)`).run(taskId, ++number, path, started ? '2026-01-01 00:00:00' : null, endReason);
  };
  const addConversation = (taskId: number, cwd: string, forStep = false): void => {
    number++;
    db.prepare(`INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, for_step)
      VALUES (?, 1, 'local', 'claude', ?, ?, 'bypassPermissions', ?, ?)`).run(taskId, `h${number}`, cwd, number, forStep ? 1 : 0);
  };

  it('reads the thread and its subthreads, without runs that never started or were withdrawn, and without step conversations', () => {
    const parent = threads.create({ title: 'p', projectId: 1 }).id;
    const child = threads.create({ title: 'c', projectId: 1, parentId: parent }).id;
    const stranger = threads.create({ title: 's', projectId: 1 }).id;
    addRun(parent, '/w/parent');
    addRun(child, '/w/child');
    addRun(child, '/w/waiting', { started: false });
    addRun(child, '/w/withdrawn', { endReason: 'withdrawn' });
    addRun(child, null);
    addRun(stranger, '/w/stranger');
    addConversation(child, '/c/child');
    addConversation(parent, '/c/step', true);
    addConversation(stranger, '/c/stranger');

    expect(repo.runs(parent).map((row) => row.path)).toEqual(['/w/parent', '/w/child']);
    expect(repo.conversations(parent).map((row) => [row.threadId, row.path])).toEqual([[child, '/c/child']]);
  });
});
