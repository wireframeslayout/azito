import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';
import { ThreadViews } from './ThreadViews';

let db: SqliteDatabase;
let threads: SqliteThreadRepository;
let views: SqliteThreadViewRepository;
let nextHarnessId: number;

beforeEach(() => {
  db = openDatabase(':memory:');
  threads = new SqliteThreadRepository(db);
  views = new SqliteThreadViewRepository(db);
  nextHarnessId = 1;
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one'), (2, 'two', 'two')").run();
});

afterEach(() => db.close());

function addConversation(taskId: number, projectId: number, { updatedAt, archivedAt = null, forStep = false } = {} as {
  updatedAt?: string; archivedAt?: string | null; forStep?: boolean;
}): number {
  const made = db.prepare(`
    INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, for_step, updated_at, archived_at)
    VALUES (?, ?, 'local', 'claude', ?, '/work', 'bypassPermissions', (SELECT COALESCE(MAX(number), 0) + 1 FROM sessions), ?, COALESCE(?, datetime('now')), ?)
  `).run(taskId, projectId, `hidden-${nextHarnessId++}`, forStep ? 1 : 0, updatedAt ?? null, archivedAt);
  return Number(made.lastInsertRowid);
}

describe('SqliteThreadViewRepository', () => {
  it('reads what a batch says of the threads with the list, in as many statements however many there are', () => {
    const prepare = vi.spyOn(db, 'prepare');
    const listed = (): number => {
      prepare.mockClear();
      views.list({ archived: false, limit: 50, offset: 0 });
      return prepare.mock.calls.length;
    };
    threads.create({ title: 'One', projectId: 1 });
    const one = listed();
    for (let n = 0; n < 5; n += 1) threads.create({ title: `More ${n}`, projectId: 1 });
    expect(listed()).toBe(one);
  });

  it('shows ordinary tasks as threads and counts only unarchived subthreads', () => {
    const parent = threads.create({ title: 'Thread parent', projectId: 1 });
    const ordinaryTask = Number(db.prepare("INSERT INTO tasks (project_id, parent_id, title) VALUES (1, ?, 'ordinary task')").run(parent.id).lastInsertRowid);
    const archivedChild = threads.create({ title: 'Archived child', projectId: 1, parentId: parent.id });
    db.prepare("UPDATE tasks SET archived_at = '2025-01-01 00:00:00' WHERE id = ?").run(archivedChild.id);

    expect(views.find(ordinaryTask)).toMatchObject({ id: ordinaryTask, title: 'ordinary task', parentId: parent.id });
    const children = views.children(parent.id).map(({ id }) => id);
    expect(children).toHaveLength(2);
    expect(children).toEqual(expect.arrayContaining([ordinaryTask, archivedChild.id]));
    expect(views.find(parent.id)?.openSubthreads).toBe(1);
    expect(views.list({ archived: false, limit: 10, offset: 0 }).threads.map(({ id }) => id)).toContain(ordinaryTask);
  });

  it('says whether a thread has an automation', () => {
    const plain = threads.create({ title: 'Plain', projectId: 1 });
    const automated = threads.create({ title: 'Automated', projectId: 1 });
    db.prepare(`
      INSERT INTO automations (thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel)
      VALUES (?, 1, 'Nightly', 'w', 'std', '{}', '{}', 1)
    `).run(automated.id);
    const reads = new ThreadViews(views, () => new Map());
    expect([reads.detail(plain.id)!.hasAutomation, reads.detail(automated.id)!.hasAutomation]).toEqual([false, true]);
  });

  it('says how an automation stands', () => {
    const owner = threads.create({ title: 'Automated', projectId: 1 });
    const [done, waiting, plain] = ['done', 'waiting', 'by hand'].map((title) => threads.create({ title, projectId: 1, parentId: owner.id }).id);
    db.prepare(`
      INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel, enabled, next_at)
      VALUES (7, ?, 1, 'Nightly', 'w', 'std', '{"kind":"schedule","timeZone":"Asia/Tokyo"}', '{}', 1, 1, '2027-01-02T00:00:00.000Z')
    `).run(owner.id);
    const fire = db.prepare(`
      INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, outcome, child_thread_id, ended_at)
      VALUES (7, ?, 'due', 1, ?, ?, ?, ?)
    `);
    fire.run(1, 'failed', null, done, '2027-01-01 00:00:00');
    fire.run(2, 'waiting_approval', null, waiting, null);
    fire.run(3, 'skipped', null, null, '2027-01-01 02:00:00');

    expect(views.find(owner.id)).toMatchObject({
      automation: { enabled: true, pausedReason: null, nextRunAt: '2027-01-02T00:00:00.000Z', timeZone: 'Asia/Tokyo', waitingApproval: 1, lastFailure: 'failed' },
    });
    expect([done, waiting, plain].map((id) => views.find(id)!.automation)).toEqual([null, null, null]);

    // A try says nothing of it, nor does a run a person stopped.
    db.prepare("INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, ended_at) VALUES (7, 6, 'trial', 1, 'failed', '2027-01-01 02:30:00')").run();
    db.prepare("INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, outcome, reason, ended_at) VALUES (7, 7, 'due', 1, 'ended', 'stopped', 'stopped_by_user', '2027-01-01 02:40:00')").run();
    expect(views.find(owner.id)!.automation!.lastFailure).toBeNull();

    // The next run that ends well takes the word back; one the hub stopped says so.
    fire.run(4, 'ended', 'completed', null, '2027-01-01 03:00:00');
    expect(views.find(owner.id)!.automation!.lastFailure).toBeNull();
    fire.run(5, 'ended', 'stopped', null, '2027-01-01 04:00:00');
    expect(views.find(owner.id)!.automation!.lastFailure).toBe('stopped');
  });

  it('leaves out the subthreads of fires that are over, unless something in them is for a person', () => {
    const owner = threads.create({ title: 'Automated', projectId: 1 });
    db.prepare(`
      INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel)
      VALUES (7, ?, 1, 'Nightly', 'w', 'std', '{}', '{}', 1)
    `).run(owner.id);
    const made = ['over', 'at work', 'over, talked in', 'over, talk archived', 'by hand'].map((title) => threads.create({ title, projectId: 1, parentId: owner.id }).id);
    const [over, atWork, talked, archivedTalk, byHand] = made;
    const fire = db.prepare("INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, child_thread_id) VALUES (7, ?, 'due', 1, ?, ?)");
    fire.run(1, 'ended', over);
    fire.run(2, 'started', atWork);
    fire.run(3, 'failed', talked);
    fire.run(4, 'ended', archivedTalk);
    addConversation(talked, 1);
    addConversation(archivedTalk, 1, { archivedAt: '2027-01-01 00:00:00' });

    const listed = (withoutDoneFires: boolean) => views.list({ archived: false, limit: 50, offset: 0, withoutDoneFires }).threads.map(({ id }) => id).sort();
    expect(listed(true)).toEqual([owner.id, atWork, talked, byHand].sort());
    expect(views.list({ archived: false, limit: 50, offset: 0, withoutDoneFires: true }).total).toBe(4);
    expect(listed(false)).toEqual([owner.id, ...made].sort());
    const detail = new ThreadViews(views, () => new Map()).detail(owner.id)!;
    expect(detail.subthreads.map(({ id }) => id).sort()).toEqual([atWork, talked, byHand].sort());
    expect(detail.doneFireSubthreads).toBe(2);
  });

  it('keeps a run that is over while something of it is still for a person', () => {
    const owner = threads.create({ title: 'Automated', projectId: 1 });
    db.prepare(`
      INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel)
      VALUES (7, ?, 1, 'Nightly', 'w', 'std', '{}', '{}', 1)
    `).run(owner.id);
    const run = db.prepare("INSERT INTO runs (task_id, number, status, engine) VALUES (?, ?, ?, 'steps')");
    const fire = db.prepare("INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, child_thread_id, run_id) VALUES (7, ?, 'due', 1, 'ended', ?, ?)");
    const made = ['over', 'gone on and waiting', 'gone on and done', 'with a window', 'with a schedule left'].map((title, index) => {
      const id = threads.create({ title, projectId: 1, parentId: owner.id }).id;
      fire.run(index + 1, id, Number(run.run(id, 1, 'review').lastInsertRowid));
      return id;
    });
    const [, waiting, later, window, scheduled] = made;
    run.run(waiting, 2, 'waiting_input');
    run.run(later, 2, 'review');
    db.prepare("INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label) VALUES ('task', ?, 'local', 's:w', 'w')").run(window);
    addConversation(scheduled, 1, { forStep: true });
    db.prepare('UPDATE sessions SET schedules_left = 1 WHERE task_id = ?').run(scheduled);

    const kept = [waiting, later, window, scheduled].sort();
    const listed = views.list({ archived: false, limit: 50, offset: 0, withoutDoneFires: true }).threads.map(({ id }) => id);
    expect(listed.sort()).toEqual([owner.id, ...kept].sort());
    expect(new ThreadViews(views, () => new Map()).detail(owner.id)!.subthreads.map(({ id }) => id).sort()).toEqual(kept);
  });

  // Not by the time taken: by what SQLite was compiled to do for each thread.
  it('goes through no table, and no list, once for each thread', () => {
    const queries: string[] = [];
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { queries.push(sql); return prepare(sql); }) as typeof db.prepare);
    views.list({ archived: false, limit: 500, offset: 0, withoutDoneFires: true });
    views.children(1);
    views.doneFireChildren(1);
    spy.mockRestore();
    expect(queries.length).toBeGreaterThan(3);

    for (const sql of queries) {
      const values = Array<number>((sql.match(/\?/g) ?? []).length).fill(1);
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as { id: number; parent: number; detail: string }[];
      const perRow = (id: number): boolean => {
        const node = plan.find((row) => row.id === id);
        // A list that does not depend on the row is made once, wherever it stands.
        return !!node && !node.detail.startsWith('LIST SUBQUERY') && (node.detail.startsWith('CORRELATED') || perRow(node.parent));
      };
      expect(plan.filter((row) => row.detail.startsWith('SCAN') && perRow(row.parent)).map((row) => row.detail)).toEqual([]);

      // A list looked in and then gone through from its start, with nothing asked in between, is gone through for every row
      // that is not in it. A pair of columns looked for in a list does that.
      const steps = db.prepare(`EXPLAIN ${sql}`).all(...values) as { opcode: string; p1: number }[];
      const through = steps.filter((step, index) => step.opcode === 'Rewind' && steps[index - 1]?.opcode === 'Found' && steps[index - 1].p1 === step.p1);
      expect(through).toEqual([]);
    }
  });

  it('loads conversation rows with one JSON parameter above SQLite bind limits', () => {
    const taskIds = Array.from({ length: 32_768 }, (_, index) => index + 1);
    expect(views.conversations(taskIds)).toEqual([]);
  });

  it('filters project, parent and archive state, and pages by newest thread or conversation activity', () => {
    const first = threads.create({ title: 'First', projectId: 1 });
    const second = threads.create({ title: 'Second', projectId: 2 });
    const child = threads.create({ title: 'Child', projectId: 1, parentId: first.id });
    const archived = threads.create({ title: 'Archived', projectId: 1 });
    const cross = threads.create({ title: 'Cross', projectId: null });
    db.prepare("UPDATE tasks SET updated_at = '2025-01-01 00:00:00' WHERE id = ?").run(first.id);
    db.prepare("UPDATE tasks SET updated_at = '2025-01-02 00:00:00' WHERE id = ?").run(second.id);
    db.prepare("UPDATE tasks SET updated_at = '2025-01-03 00:00:00', archived_at = '2025-01-03 00:00:00' WHERE id = ?").run(archived.id);
    db.prepare("UPDATE tasks SET updated_at = '2024-12-01 00:00:00' WHERE id = ?").run(cross.id);
    addConversation(first.id, 1, { updatedAt: '2025-01-04 00:00:00' });
    addConversation(child.id, 1, { updatedAt: '2025-01-05 00:00:00' });

    const all = views.list({ archived: false, limit: 10, offset: 0 });
    expect(all.threads.map(({ id }) => id)).toEqual([child.id, first.id, second.id, cross.id]);
    expect(all.total).toBe(4);
    expect(views.list({ archived: false, limit: 1, offset: 1 }).threads.map(({ id }) => id)).toEqual([first.id]);
    const page = views.list({ projectId: 1, parentId: null, archived: false, limit: 1, offset: 0 });
    expect(page.total).toBe(1);
    expect(page.threads.map(({ id }) => id)).toEqual([first.id]);
    expect(page.threads[0]?.lastActivityAt).toBe('2025-01-04 00:00:00');
    expect(views.list({ projectId: null, parentId: null, archived: false, limit: 10, offset: 0 }).threads.map(({ id }) => id)).toEqual([cross.id]);
    expect(views.list({ projectId: 1, parentId: first.id, archived: false, limit: 10, offset: 0 }).threads.map(({ id }) => id)).toEqual([child.id]);
    expect(views.list({ projectId: 1, parentId: null, archived: true, limit: 10, offset: 0 }).threads.map(({ id }) => id)).toEqual([archived.id]);
    expect(views.list({ projectId: 2, parentId: null, archived: false, limit: 10, offset: 0 }).threads.map(({ id }) => id)).toEqual([second.id]);
  });

  it('loads each page of conversations in one query and omits workflow steps', () => {
    const ids = Array.from({ length: 12 }, (_, index) => threads.create({ title: `Thread ${index}`, projectId: 1 }).id);
    const expected: number[] = [];
    for (const id of ids) expected.push(addConversation(id, 1));
    addConversation(ids[0]!, 1, { forStep: true });
    const prepare = vi.spyOn(db, 'prepare');

    const result = views.list({ archived: false, limit: 12, offset: 0 });

    expect(result.conversations).toHaveLength(12);
    expect(result.conversations.map(({ id }) => id)).toEqual(expected);
    expect(prepare).toHaveBeenCalledTimes(3);
  });

  it('uses the current run and counts only active non-step conversations', () => {
    const thread = threads.create({ title: 'Run', projectId: 1 });
    const active = addConversation(thread.id, 1);
    addConversation(thread.id, 1, { archivedAt: '2025-01-01 00:00:00' });
    addConversation(thread.id, 1, { forStep: true });
    db.prepare("INSERT INTO runs (task_id, number, status) VALUES (?, 1, 'done'), (?, 2, 'running')").run(thread.id, thread.id);
    db.prepare('UPDATE tasks SET main_session_id = ? WHERE id = ?').run(active, thread.id);

    const row = views.find(thread.id);
    const listed = views.list({ archived: false, limit: 10, offset: 0 });

    expect(row?.run).toEqual({ id: expect.any(Number), status: 'running', engine: 'legacy', stoppedByPerson: false, nothingMerged: false });
    expect(listed.conversations.map(({ id }) => id)).toHaveLength(2);
    expect(new ThreadViews(views, (ids) => new Map(ids.map((id) => [id, 'idle' as const])))
      .list({ archived: false, limit: 10, offset: 0 }).threads[0]?.conversations.open).toBe(1);
  });

  it('returns cross-project roots and children without expanding session internals', () => {
    const root = threads.create({ title: 'Cross', projectId: null });
    const child = threads.create({ title: 'Child', projectId: 2, parentId: root.id });
    const id = addConversation(child.id, 2);
    expect(views.children(root.id).map(({ id }) => id)).toEqual([child.id]);
    expect(views.conversations([child.id])).toEqual([expect.objectContaining({ id, taskId: child.id, projectId: 2 })]);
    expect(JSON.stringify(views.conversations([child.id]))).not.toContain('hidden-1');
  });

  it('keeps both conversations when a cross-project thread has conversations from different projects', () => {
    const cross = threads.create({ title: 'Cross', projectId: null });
    const first = addConversation(cross.id, 1);
    const second = addConversation(cross.id, 2);
    expect(views.conversations([cross.id]).map(({ id, projectId }) => ({ id, projectId }))).toEqual([
      { id: first, projectId: 1 }, { id: second, projectId: 2 },
    ]);
  });

  const addAction = (threadId: number, kind: 'confirm' | 'todo', state = 'open') => db.prepare(`
    INSERT INTO actions (request_id, thread_id, kind, title, detail, options, evidence, irreversible, state)
    VALUES (hex(randomblob(8)), ?, ?, 'x', '', '[]', '[]', 0, ?)
  `).run(threadId, kind, state);

  it('counts the confirmations and to-dos of each thread that nobody has answered', () => {
    const thread = threads.create({ title: 'With actions', projectId: 1 });
    const none = threads.create({ title: 'Without', projectId: 1 });
    addAction(thread.id, 'confirm');
    addAction(thread.id, 'confirm');
    addAction(thread.id, 'todo');
    addAction(thread.id, 'confirm', 'answered');
    addAction(thread.id, 'todo', 'done');
    addAction(thread.id, 'todo', 'withdrawn');

    expect(views.find(thread.id)?.openActions).toEqual({ confirm: 2, todo: 1 });
    expect(views.find(none.id)?.openActions).toEqual({ confirm: 0, todo: 0 });
  });

  it('asks as many queries for a hundred threads as for one', () => {
    const queries = () => {
      const prepare = vi.spyOn(db, 'prepare');
      views.list({ archived: false, limit: 500, offset: 0 });
      const count = prepare.mock.calls.length;
      prepare.mockRestore();
      return count;
    };
    addAction(threads.create({ title: 'first', projectId: 1 }).id, 'todo');
    const one = queries();
    for (let index = 0; index < 99; index++) addAction(threads.create({ title: `t${index}`, projectId: 1 }).id, 'confirm');

    expect(queries()).toBe(one);
  });
});
