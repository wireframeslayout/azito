import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function withFires(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, 140);
  opened.exec("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')");
  opened.exec("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'parent')");
  opened.exec(`INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel, enabled)
    VALUES (1, 1, 1, 'a', 'w', 'p', '{}', '{}', 1, 1)`);
  opened.exec("INSERT INTO automation_seen (automation_id, source_key, why) VALUES (1, 'issue:1#1', 'fired'), (1, 'issue:1#2', 'fired'), (1, 'issue:1#3', 'baseline'), (1, 'at:x', 'fired')");
  opened.exec(`INSERT INTO automation_fires (id, automation_id, number, kind, automation_rev, state, source_key, start_request_id) VALUES
    (1, 1, 1, 'due', 1, 'waiting_approval', 'issue:1#1', 'one'), (2, 1, 2, 'due', 1, 'reserved', 'issue:1#2', 'two'),
    (3, 1, 3, 'due', 1, 'reserved', 'at:x', 'three')`);
  db = opened;
  return opened;
}

const states = (opened: Database.Database) => opened.prepare('SELECT state FROM automation_fires ORDER BY id').pluck().all();
const seen = (opened: Database.Database) => opened.prepare('SELECT source_key FROM automation_seen ORDER BY source_key').pluck().all();

describe('migration 139', () => {
  it('cancels the fires of issues with no run when the automation goes off, and gives their issues back', () => {
    const opened = withFires();
    opened.prepare('UPDATE automations SET enabled = 0 WHERE id = ?').run(1);
    expect(states(opened)).toEqual(['cancelled', 'cancelled', 'reserved']);
    expect(seen(opened)).toEqual(['at:x', 'issue:1#3']);
  });

  it('keeps the issue of a fire a person or the issue itself ended', () => {
    const opened = withFires();
    opened.prepare("UPDATE automation_fires SET state = 'skipped', reason = 'declined' WHERE id = ?").run(1);
    opened.prepare("UPDATE automation_fires SET state = 'cancelled', reason = 'issue_closed' WHERE id = ?").run(2);
    expect(seen(opened)).toEqual(['at:x', 'issue:1#1', 'issue:1#2', 'issue:1#3']);
  });

  it('counts a turning off when the thread is put away', () => {
    const opened = withFires();
    opened.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(1);
    expect(opened.prepare('SELECT off_no FROM automations').pluck().get()).toBe(1);
  });

  it('does not keep an earlier number that arrives later from being applied', () => {
    const opened = new Database(':memory:');
    db = opened;
    applyMigrations(opened, {}, 137);
    opened.prepare("INSERT INTO _migrations (version, description) VALUES (?, 'recorded ahead')").run(139);
    applyMigrations(opened, {}, 140);
    expect(opened.prepare('SELECT 1 FROM _migrations WHERE version = ?').get(137)).toBeDefined();
    expect(opened.prepare("SELECT 1 FROM pragma_table_info('automations') WHERE name = 'approval_no'").get()).toBeDefined();
  });
});
