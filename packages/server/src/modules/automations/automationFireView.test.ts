import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { fireView } from './AutomationFire';
import { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';

let db: SqliteDatabase;
let fires: SqliteAutomationFireRepository;
let threads: SqliteThreadRepository;
let number: number;

beforeEach(() => {
  db = openDatabase(':memory:');
  fires = new SqliteAutomationFireRepository(db);
  threads = new SqliteThreadRepository(db);
  number = 0;
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one')").run();
  const owner = threads.create({ title: 'owner', projectId: 1 });
  db.prepare(`
    INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel)
    VALUES (1, ?, 1, 'Nightly', 'w', 'std', '{}', '{}', 1)
  `).run(owner.id);
});
afterEach(() => db.close());

function add(columns: { kind?: 'due' | 'trial'; dueAt?: string; rerunOf?: number; child?: number; state?: string; sourceKey?: string }): number {
  const { kind = 'due', dueAt = null, rerunOf = null, child = null, state = 'reserved', sourceKey = null } = columns;
  return Number(db.prepare(`
    INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, input_json, due_at, rerun_of, child_thread_id, source_key)
    VALUES (1, ?, ?, 1, ?, '{"title":"t","request":"r","author":null,"fetchedAt":"2027-01-01T00:00:00.000Z"}', ?, ?, ?, ?)
  `).run(++number, kind, state, dueAt, rerunOf, child, sourceKey).lastInsertRowid);
}

const view = (id: number) => fireView(fires.find(id)!);

describe('what a fire says of itself', () => {
  it('tells a scheduled time, a watched issue, a try and a run again apart', () => {
    const ids = [add({ dueAt: '2027-01-01T00:00:00.000Z' }), add({}), add({ kind: 'trial' }), add({ kind: 'trial', rerunOf: 1 })];
    expect(ids.map((id) => view(id).trigger)).toEqual(['schedule', 'issue', 'trial', 'rerun']);
  });

  it('says what became of its subthread', () => {
    const [open, archived] = ['open', 'archived'].map((title) => threads.create({ title, projectId: 1 }).id);
    db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(archived);
    const ids = [add({ child: open }), add({ child: archived }), add({ child: 9999 }), add({})];
    expect(ids.map((id) => view(id).childThread)).toEqual(['open', 'archived', 'gone', null]);
    expect(fires.page(1, 10, null).map((fire) => fire.childThread)).toEqual([null, 'gone', 'archived', 'open']);
  });

  it('gives the fire of an issue that has not ended', () => {
    add({ state: 'ended', sourceKey: 'issue:1#4' });
    expect(fires.openForIssue(1, 'issue:1#4')).toBeNull();
    const waiting = add({ state: 'waiting_approval', sourceKey: 'issue:1#4' });
    expect(fires.openForIssue(1, 'issue:1#4')!.id).toBe(waiting);
  });
});
