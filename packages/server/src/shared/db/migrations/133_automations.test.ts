import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function withAutomation(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, 134);
  opened.exec("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')");
  opened.exec("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 't')");
  opened.exec(`INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel,
    enabled, approved_fingerprint, next_at) VALUES (1, 1, 1, 'a', 'w', 'p', '{}', '{}', 1, 1, 'f', '2026-01-01')`);
  opened.exec("INSERT INTO automation_seen (automation_id, source_key, why) VALUES (1, 'k', 'fired')");
  opened.exec("INSERT INTO automation_fires (automation_id, kind, automation_rev, state, child_thread_id, run_id) VALUES (1, 'due', 1, 'ended', 99, 99)");
  db = opened;
  return opened;
}

const count = (opened: Database.Database, table: string): number => opened.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const state = (opened: Database.Database) => opened.prepare('SELECT enabled, approved_fingerprint AS approved, next_at AS nextAt FROM automations').get();

describe('migration 133', () => {
  it('turns an automation off when its thread is put away, and not when the thread is restored', () => {
    const opened = withAutomation();
    opened.exec("UPDATE tasks SET archived_at = datetime('now') WHERE id = 1");
    expect(state(opened)).toEqual({ enabled: 0, approved: null, nextAt: null });
    opened.exec('UPDATE tasks SET archived_at = NULL WHERE id = 1');
    expect(state(opened)).toEqual({ enabled: 0, approved: null, nextAt: null });
  });

  it.each(['DELETE FROM tasks WHERE id = 1', 'DELETE FROM projects WHERE id = 1'])('goes with what it is on: %s', (remove) => {
    const opened = withAutomation();
    opened.exec(remove);
    expect(['automations', 'automation_seen', 'automation_fires'].map((table) => count(opened, table))).toEqual([0, 0, 0]);
  });

  it('allows one automation for a thread and one record of a source', () => {
    const opened = withAutomation();
    expect(() => opened.exec(`INSERT INTO automations (thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel)
      VALUES (1, 1, 'b', 'w', 'p', '{}', '{}', 1)`)).toThrow(/UNIQUE/);
    expect(() => opened.exec("INSERT INTO automation_seen (automation_id, source_key, why) VALUES (1, 'k', 'fired')")).toThrow(/UNIQUE/);
  });
});
